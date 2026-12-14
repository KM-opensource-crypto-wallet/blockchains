/**
 * A Bitcoin recipient is a Bitcoin address. The address library also reads
 * prefixed Bitcoin Cash addresses and would pay the same key hash on Bitcoin;
 * those are refused.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/BitcoinChain.address.test.js
 */
import ECPairFactory from 'ecpair';
import ecc from '@bitcoinerlab/secp256k1';
import * as bitcoin from 'bitcoinjs-lib';
import {
  BitcoinChain,
  isPlainBitcoinAddress,
} from 'dok-wallet-blockchain-networks/cryptoChain/chains/BitcoinChain';

jest.mock('dok-wallet-blockchain-networks/config/config', () => ({
  IS_SANDBOX: false,
  config: {
    get BITCOIN_NETWORK_STRING() {
      return require('bitcoinjs-lib').networks.bitcoin;
    },
  },
}));
jest.mock('dok-wallet-blockchain-networks/helper', () => ({
  convertToSmallAmount: jest.fn(),
  getExplorerTxUrl: jest.fn(),
  mergeUniqueAccounts: jest.fn((a, b) => [...(a || []), ...(b || [])]),
  parseBalance: jest.fn(value => value),
  validateNumber: jest.fn(),
}));
jest.mock('dok-wallet-blockchain-networks/service/bitcoinDataSource', () => ({
  isAddressUsageScanAvailable: jest.fn(() => true),
  fetchBitcoinAddressUsage: jest.fn(),
  fetchBitcoinBalances: jest.fn(),
  fetchBitcoinTransactionDetails: jest.fn(),
  fetchBitcoinUTXO: jest.fn(),
  fetchBitcoinTransactions: jest.fn(),
  fetchBitcoinTransaction: jest.fn(),
  broadcastBitcoinTransaction: jest.fn(),
  fetchBitcoinFeeRate: jest.fn(),
}));

const network = bitcoin.networks.bitcoin;
bitcoin.initEccLib(ecc);
// eslint-disable-next-line no-undef
const key = ECPairFactory(ecc).fromPrivateKey(Buffer.alloc(32, 7), {network});
const pubkey = key.publicKey;
const legacy = bitcoin.payments.p2pkh({pubkey, network}).address;
const segwit = bitcoin.payments.p2wpkh({pubkey, network}).address;
const nested = bitcoin.payments.p2sh({
  redeem: bitcoin.payments.p2wpkh({pubkey, network}),
  network,
}).address;
const taproot = bitcoin.payments.p2tr({
  internalPubkey: pubkey.subarray(1, 33),
  network,
}).address;
// A real Bitcoin Cash address (the cashaddr spec's first test vector).
const CASH = 'bitcoincash:qpm2qsznhks23z7629mms6s4cwef74vcwvy22gdx6a';

describe('Bitcoin recipient addresses', () => {
  const isValid = address => BitcoinChain().isValidAddress({address});

  it('accepts every Bitcoin address type', () => {
    for (const address of [legacy, segwit, nested, taproot]) {
      expect(isValid(address)).toBe(true);
    }
  });

  it('refuses a Bitcoin Cash address, with any of its prefixes', () => {
    // The library itself builds a Bitcoin output from it; that is the reason
    // for the check.
    expect(() => bitcoin.address.toOutputScript(CASH, network)).not.toThrow();
    expect(isValid(CASH)).toBe(false);
    expect(isValid(CASH.toUpperCase())).toBe(false);
    for (const prefix of ['bchtest', 'bchreg', 'anything']) {
      expect(isValid(`${prefix}:${CASH.split(':')[1]}`)).toBe(false);
    }
  });

  it('refuses other values', () => {
    for (const address of ['', 'hello', `bitcoin:${segwit}`, undefined, 7]) {
      expect(isValid(address)).toBe(false);
    }
    expect(isPlainBitcoinAddress(segwit)).toBe(true);
    expect(isPlainBitcoinAddress(CASH)).toBe(false);
    expect(isPlainBitcoinAddress('')).toBe(false);
  });
});
