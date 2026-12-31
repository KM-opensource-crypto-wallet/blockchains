/**
 * The account made of zeros only is a well-formed address on these networks,
 * but nobody has its key: what is sent there is lost. Every form asks
 * isValidAddress. A payment that passes no form (a saved one, a sale) is
 * refused by the wrapper of all chains (refuseZeroReceiver), and EVM payments
 * and batch calls refuse it once more.
 * Solana and Aptos are in SolanaChain.isTokenAccount.test.js and
 * AptosChain.token.test.js: their libraries need the node config.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/zeroAddress.test.js
 */
import {JsonRpcProvider} from 'ethers';
import {EVMChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain';
import {TronChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/TronChain';
import {StellarChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/StellarChain';
import {TonChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/TonChain';
import {refuseZeroReceiver} from 'dok-wallet-blockchain-networks/helper/zeroAddress';

// An ES module the test runner cannot load.
jest.mock('stellar-hd-wallet', () => ({}));
jest.mock('utils/toast', () => ({showToast: jest.fn()}));
jest.mock('dok-wallet-blockchain-networks/service/evmServices', () => ({
  EvmServices: {},
}));
jest.mock('dok-wallet-blockchain-networks/service/stakingProvider', () => ({
  EvmStakingProvider: {},
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getRPCUrl: jest.fn(() => 'https://node.test'),
  getPremiumRPCUrl: jest.fn(() => 'http://127.0.0.1:9'),
  getFreeRPCUrl: jest.fn(() => []),
}));

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

const ZERO = `0x${'0'.repeat(40)}`;
const EVM_ADDRESS = '0xdAC17F958D2ee523a2206206994597C13D831ec7';

describe('an address of zeros only', () => {
  it.each([
    ['EVM', () => EVMChain('ethereum'), ZERO],
    ['EVM without 0x', () => EVMChain('ethereum'), '0'.repeat(40)],
    ['Tron', () => TronChain(), 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb'],
    ['Tron in hex', () => TronChain(), `41${'0'.repeat(40)}`],
    ['Stellar', () => StellarChain(), `G${'A'.repeat(52)}WHF`],
    ['TON', () => TonChain(), `EQ${'A'.repeat(43)}M9c`],
    ['TON raw', () => TonChain(), `0:${'0'.repeat(64)}`],
  ])('is refused as a receiver: %s', async (_, chain, address) => {
    expect(await chain().isValidAddress({address})).toBe(false);
    expect(() => refuseZeroReceiver({chain: chain(), to: address})).toThrow(
      /^The receiver is an address of zeros/,
    );
  });

  it.each([
    ['EVM', () => EVMChain('ethereum'), EVM_ADDRESS],
    ['Tron', () => TronChain(), 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'],
    [
      'Tron in hex',
      () => TronChain(),
      '41a614f803b6fd780986a42c78ec9c7f77e6ded13c',
    ],
    [
      'Stellar',
      () => StellarChain(),
      'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
    ],
    [
      'TON',
      () => TonChain(),
      'EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs',
    ],
  ])('leaves other addresses alone: %s', async (_, chain, address) => {
    expect(await chain().isValidAddress({address})).toBe(true);
    refuseZeroReceiver({chain: chain(), to: address});
  });

  // A name can be set to any address by its owner.
  it('is not found by a name either', async () => {
    const lookup = jest.spyOn(JsonRpcProvider.prototype, 'resolveName');
    const chain = EVMChain('ethereum');
    lookup.mockResolvedValue(ZERO);
    expect(await chain.isValidName({name: 'pay.alice.eth'})).toBe(null);
    lookup.mockResolvedValue(EVM_ADDRESS);
    expect(await chain.isValidName({name: 'pay.alice.eth'})).toBe(EVM_ADDRESS);
  });

  it('still answers "not valid" for what is no address', async () => {
    for (const chain of [
      EVMChain('ethereum'),
      TronChain(),
      StellarChain(),
      TonChain(),
    ]) {
      expect(await chain.isValidAddress({address: 'hello'})).toBe(false);
      expect(await chain.isValidAddress({address: undefined})).toBe(false);
      // Not this check's matter: the chain says itself what is wrong.
      refuseZeroReceiver({chain, to: 'hello'});
      refuseZeroReceiver({chain, to: undefined});
    }
  });
});

describe('an EVM payment to the zero address', () => {
  const REFUSED = /receiving address is missing or not valid/;
  const TOKEN = EVM_ADDRESS;
  const payment = {
    from: '0x1111111111111111111111111111111111111111',
    amount: '1',
    privateKey: `0x${'01'.repeat(32)}`,
    estimateGas: 21000n,
    gasFee: 10n,
    maxPriorityFeePerGas: 1n,
    nonce: 1,
  };
  const chain = () => EVMChain('ethereum');

  it('is not signed, for the coin and for a token', async () => {
    await expect(chain().send({...payment, to: ZERO})).rejects.toThrow(REFUSED);
    await expect(
      chain().sendToken({
        ...payment,
        to: ZERO,
        contractAddress: TOKEN,
        decimal: 6,
      }),
    ).rejects.toThrow(REFUSED);
  });

  it('is not put into a batch', async () => {
    await expect(
      chain().createCall({toAddress: ZERO, amount: '1'}),
    ).rejects.toThrow(REFUSED);
    await expect(
      chain().createTokenCall({
        contractAddress: TOKEN,
        toAddress: ZERO,
        amount: '1',
        decimals: 6,
      }),
    ).rejects.toThrow(REFUSED);
    await expect(
      chain().createCall({toAddress: EVM_ADDRESS, amount: '1'}),
    ).resolves.toEqual([EVM_ADDRESS, String(10n ** 18n), '0x']);
  });
});
