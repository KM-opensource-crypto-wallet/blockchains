/**
 * The balances of a batch are read for the account that pays it. Its payments
 * hold no key, so the account is found by its address, never by the wallet's
 * first account.
 *
 *   npx jest dok-wallet-blockchain-networks/service/wallet.service.batchBalances.test.js
 */
import {getChain, getCoin} from 'dok-wallet-blockchain-networks/cryptoChain';
import {createBalanceKey} from 'dok-wallet-blockchain-networks/helper';
import {fetchBatchTransactionBalances} from 'dok-wallet-blockchain-networks/service/wallet.service';

jest.mock('dok-wallet-blockchain-networks/cryptoChain', () => ({
  getChain: jest.fn(),
  getCoin: jest.fn(),
}));
jest.mock('dok-wallet-blockchain-networks/service/coinMarketCap', () => ({
  getPrice: jest.fn(() => Promise.resolve({})),
}));

const ACCOUNT_2 = '0x2222222222222222222222222222222222222222';
const eth = {
  type: 'coin',
  chain_name: 'ethereum',
  symbol: 'ETH',
  address: ACCOUNT_2,
  decimal: 18,
};
const token = contractAddress => ({
  type: 'token',
  chain_name: 'ethereum',
  symbol: 'USDT',
  address: ACCOUNT_2,
  contractAddress,
  decimal: 6,
});
const A = token(`0x${'a'.repeat(40)}`);
const B = token(`0x${'b'.repeat(40)}`);
const transfer = coinInfo => ({
  wallet_id: 'w2',
  coinInfo,
  transferData: {amount: '1'},
});
const state = {
  wallets: {
    allWallets: [{clientId: 'w1', phrase: 'one'}],
    currentWalletClientId: 'w1',
  },
  customRpc: {
    customRpcList: {ethereum_w2: {customRpcUrl: 'https://node-of-w2.test'}},
  },
};

describe('fetchBatchTransactionBalances', () => {
  const chain = {
    getBalance: jest.fn(async () => '1500000000000000000'),
    getTokenBalance: jest.fn(async ({contractAddress}) =>
      contractAddress === A.contractAddress ? '1000000' : '2000000',
    ),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    getChain.mockReturnValue(chain);
    getCoin.mockResolvedValue({getBalance: async () => '7'});
  });

  it('asks for the account of the batch, on the node of its wallet', async () => {
    const balances = await fetchBatchTransactionBalances(
      [transfer(eth), transfer(A)],
      state,
    );

    expect(getCoin).not.toHaveBeenCalled();
    expect(getChain).toHaveBeenCalledWith(
      'ethereum',
      undefined,
      'https://node-of-w2.test',
    );
    expect(chain.getBalance).toHaveBeenCalledWith(
      expect.objectContaining({address: ACCOUNT_2}),
    );
    expect(balances[createBalanceKey(eth)]).toBe('1.5');
    expect(Number(balances[createBalanceKey(A)])).toBe(1);
  });

  // A fake token can carry the symbol of a real one.
  it('keeps two tokens with the same symbol apart', async () => {
    const balances = await fetchBatchTransactionBalances(
      [transfer(A), transfer(B)],
      state,
    );

    expect(Number(balances[createBalanceKey(A)])).toBe(1);
    expect(Number(balances[createBalanceKey(B)])).toBe(2);
  });
});
