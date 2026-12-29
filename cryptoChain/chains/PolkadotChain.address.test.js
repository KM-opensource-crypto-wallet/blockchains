/**
 * A Polkadot recipient is an SS58 address of a 32-byte account. Raw hex,
 * which the address library passes through as bytes of any length, is not.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/PolkadotChain.address.test.js
 */
import {encodeAddress} from '@polkadot/util-crypto';
import {
  isPolkadotAccountAddress,
  PolkadotChain,
} from 'dok-wallet-blockchain-networks/cryptoChain/chains/PolkadotChain';

jest.mock('@polkadot/api', () => ({
  ApiPromise: {create: jest.fn()},
  WsProvider: jest.fn(),
}));
jest.mock(
  'dok-wallet-blockchain-networks/rpcUrls/polkadotHttpProvider',
  () => ({PolkadotHttpProvider: jest.fn()}),
);
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getPremiumRPCUrl: jest.fn(() => 'https://api.test/rpc/polkadot'),
  getFreeRPCUrl: jest.fn(() => []),
}));
jest.mock('dok-wallet-blockchain-networks/helper', () => ({
  convertToSmallAmount: jest.fn(),
  getExplorerTxUrl: jest.fn(),
  parseBalance: jest.fn(),
}));

const ACCOUNT = new Uint8Array(32).fill(7);
const POLKADOT = encodeAddress(ACCOUNT, 0);
const KUSAMA = encodeAddress(ACCOUNT, 2);
const GENERIC = encodeAddress(ACCOUNT, 42);

describe('Polkadot recipient addresses', () => {
  it('accepts a Polkadot address of a 32-byte account', () => {
    expect(isPolkadotAccountAddress(POLKADOT)).toBe(true);
    expect(PolkadotChain().isValidAddress({address: POLKADOT})).toBe(true);
  });

  // An exchange would not credit DOT that is sent to its Kusama address.
  it('refuses the address the same key has on another network', () => {
    for (const address of [KUSAMA, GENERIC]) {
      expect(isPolkadotAccountAddress(address)).toBe(false);
      expect(PolkadotChain().isValidAddress({address})).toBe(false);
    }
  });

  it('refuses raw hex of any length', () => {
    for (const address of [
      `0x${'07'.repeat(32)}`,
      `0X${'07'.repeat(32)}`,
      `0x${'07'.repeat(20)}`,
      '0x07',
      '0x',
    ]) {
      expect(isPolkadotAccountAddress(address)).toBe(false);
      expect(PolkadotChain().isValidAddress({address})).toBe(false);
    }
  });

  it('refuses a mistyped address, an address of another length and other values', () => {
    const mistyped = `${POLKADOT.slice(0, -1)}${
      POLKADOT.endsWith('1') ? '2' : '1'
    }`;
    const shortAccount = encodeAddress(new Uint8Array(2).fill(7), 0);
    for (const address of [mistyped, shortAccount, '', 'hello', undefined, 7]) {
      expect(isPolkadotAccountAddress(address)).toBe(false);
    }
  });
});
