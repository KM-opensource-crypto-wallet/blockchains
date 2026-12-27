/**
 * CosmosChain.getEstimateFee only measures a payment: it is simulated, and
 * nothing is signed or sent. The price of gas is the node's own minimum.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/CosmosChain.fee.test.js
 */
import {CosmosChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/CosmosChain';
import {fetchRequest as mockFetch} from 'dok-wallet-blockchain-networks/helper';

const FROM = 'cosmos1sender';
const TO = 'cosmos1receiver';
const mockClient = {
  simulate: jest.fn(),
  sendTokens: jest.fn(),
  signAndBroadcast: jest.fn(),
  sign: jest.fn(),
};
jest.mock('@cosmjs/stargate', () => ({
  coins: (amount, denom) => [{amount: String(amount), denom}],
  SigningStargateClient: {connectWithSigner: jest.fn(async () => mockClient)},
  assertIsDeliverTxSuccess: jest.fn(),
}));
jest.mock('@cosmjs/proto-signing', () => ({
  DirectSecp256k1Wallet: {
    fromKey: jest.fn(async () => ({
      getAccounts: async () => [{address: 'cosmos1sender'}],
    })),
  },
}));
jest.mock('@cosmjs/encoding', () => ({fromBech32: jest.fn()}));
jest.mock('dok-wallet-blockchain-networks/service/mintscan', () => ({
  CosmosScan: {},
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getRPCUrl: jest.fn(key => `https://${key}.test`),
}));
jest.mock('dok-wallet-blockchain-networks/helper', () => ({
  convertToSmallAmount: jest.fn((value, decimals) =>
    String(Math.round(Number(value) * 10 ** decimals)),
  ),
  parseBalance: jest.fn((value, decimals) =>
    String(Number(value) / 10 ** decimals),
  ),
  fetchRequest: jest.fn(),
  getExplorerTxUrl: jest.fn(),
  isValidStringWithValue: jest.fn(),
}));

const estimate = () =>
  CosmosChain().getEstimateFee({
    toAddress: TO,
    amount: '12.5',
    privateKey: '11'.repeat(32),
  });

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  mockClient.simulate.mockResolvedValue(80001);
  mockFetch.mockResolvedValue({
    minimum_gas_price: '0.005000000000000000uatom',
  });
});
afterEach(() => jest.restoreAllMocks());

describe('CosmosChain.getEstimateFee', () => {
  it('works out the fee without sending or signing anything', async () => {
    // 80001 × 1.4 = 112001.4 → 112002 gas, × 0.005 = 560.01 → 561 uatom.
    await expect(estimate()).resolves.toEqual({
      fee: '0.000561',
      estimateGas: '112002',
      gasFee: {amount: [{amount: '561', denom: 'uatom'}], gas: '112002'},
    });
    expect(mockClient.simulate).toHaveBeenCalledWith(
      FROM,
      [expect.objectContaining({typeUrl: '/cosmos.bank.v1beta1.MsgSend'})],
      null,
    );
    expect(mockClient.sendTokens).not.toHaveBeenCalled();
    expect(mockClient.signAndBroadcast).not.toHaveBeenCalled();
    expect(mockClient.sign).not.toHaveBeenCalled();
  });

  it("uses the node's price, also when it lists several coins", async () => {
    mockFetch.mockResolvedValue({minimum_gas_price: '1ibc/27,0.01uatom'});
    expect((await estimate()).gasFee.amount[0].amount).toBe('1121');
  });

  it('follows the live price while the network is busy', async () => {
    mockFetch.mockImplementation(async url =>
      url.includes('/feemarket/')
        ? {
            prices: [
              {denom: 'ibc/27', amount: '1'},
              {denom: 'uatom', amount: '0.02'},
            ],
          }
        : {minimum_gas_price: '0.005uatom'},
    );
    // 112002 gas × 0.02 × 1.1 = 2464.044 → 2465 uatom.
    expect((await estimate()).gasFee.amount[0].amount).toBe('2465');
  });

  it.each([
    ['cannot be reached', () => mockFetch.mockRejectedValue(new Error('x'))],
    ['gives no price', () => mockFetch.mockResolvedValue({})],
    [
      'asks for nothing',
      () => mockFetch.mockResolvedValue({minimum_gas_price: '0uatom'}),
    ],
  ])('uses the usual price when the node %s', async (_name, prepare) => {
    prepare();
    expect((await estimate()).gasFee.amount[0].amount).toBe('561');
  });

  it('fails when the payment cannot be simulated', async () => {
    mockClient.simulate.mockRejectedValue(new Error('account not found'));
    await expect(estimate()).rejects.toThrow('account not found');
    expect(mockClient.sendTokens).not.toHaveBeenCalled();
  });
});

// Anybody can send worthless tokens. The list of all balances comes in pages,
// so with many of them ATOM is not on the first one.
describe('the balance', () => {
  it('is asked for ATOM alone', async () => {
    mockFetch.mockImplementation(async url =>
      url ===
      `https://cosmos_rest.test/cosmos/bank/v1beta1/balances/${FROM}/by_denom?denom=uatom`
        ? {balance: {denom: 'uatom', amount: '1500000'}}
        : {balances: [{denom: 'ibc/SPAM', amount: '9'}]},
    );
    await expect(CosmosChain().getBalance({address: FROM})).resolves.toBe(
      '1500000',
    );
  });

  it('is 0 for an account without ATOM, never without an answer', async () => {
    mockFetch.mockResolvedValue({balance: {denom: 'uatom', amount: '0'}});
    await expect(CosmosChain().getBalance({address: FROM})).resolves.toBe('0');
    mockFetch.mockResolvedValue({code: 13, message: 'internal'});
    await expect(CosmosChain().getBalance({address: FROM})).rejects.toThrow();
    mockFetch.mockRejectedValue(new Error('timeout'));
    await expect(CosmosChain().getBalance({address: FROM})).rejects.toThrow(
      'timeout',
    );
  });
});
