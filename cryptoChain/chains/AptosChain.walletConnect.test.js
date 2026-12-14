/**
 * AptosChain WalletConnect transactions: a function id the review screen
 * could not read, or one that hands the account to another key, is refused
 * before anything is built or signed.
 *
 * Runner: node-env jest config (image moduleNameMapper).
 */
import {AptosChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/AptosChain';

jest.mock('dok-wallet-blockchain-networks/helper', () => ({
  convertToSmallAmount: jest.fn(),
  fetchRequest: jest.fn(),
  getExplorerTxUrl: jest.fn(),
  parseBalance: jest.fn(v => v),
  validateNumber: jest.fn(),
}));
jest.mock('dok-wallet-blockchain-networks/config/config', () => ({
  IS_SANDBOX: false,
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getRPCUrl: jest.fn(() => 'http://localhost'),
}));

const privateKey = '0x' + '07'.repeat(32);
const NEW_KEY = '0x' + 'cd'.repeat(32);
const takeover = {
  function: '0x1::account::rotate_authentication_key_call',
  type_arguments: [],
  arguments: [NEW_KEY],
};

describe('AptosChain WalletConnect transactions', () => {
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    console.error.mockRestore();
  });

  it('refuses to sign a key rotation (aptos_signTransaction)', async () => {
    await expect(
      AptosChain().signRawTransaction({
        payload: {transactionData: takeover},
        privateKey,
      }),
    ).rejects.toThrow(/changes who controls your Aptos account/);
  });

  it('refuses to send a key rotation, in either payload shape', async () => {
    for (const signTypeData of [takeover, {transaction: takeover}]) {
      await expect(
        AptosChain().sendRawTransaction({signTypeData, privateKey}),
      ).rejects.toThrow(/changes who controls your Aptos account/);
    }
  });

  it('refuses the same function written with a long address', async () => {
    await expect(
      AptosChain().signRawTransaction({
        payload: {
          transactionData: {
            ...takeover,
            function: `0x${'0'.repeat(
              63,
            )}1::account::rotate_authentication_key_call`,
          },
        },
        privateKey,
      }),
    ).rejects.toThrow(/changes who controls your Aptos account/);
  });

  it('refuses a function id that is not in the plain form', async () => {
    for (const fn of [
      '1::account::rotate_authentication_key_call',
      ' 0x1::aptos_account::transfer',
      undefined,
    ]) {
      await expect(
        AptosChain().signRawTransaction({
          payload: {transactionData: {function: fn, arguments: []}},
          privateKey,
        }),
      ).rejects.toThrow(/could not be read/);
    }
  });
});
