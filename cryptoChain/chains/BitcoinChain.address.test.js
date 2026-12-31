/**
 * A Bitcoin recipient is a Bitcoin address. The address library also reads
 * prefixed Bitcoin Cash addresses and would pay the same key hash on Bitcoin;
 * those are refused.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/BitcoinChain.address.test.js
 */
import ECPairFactory from 'ecpair';
import ecc from '@bitcoinerlab/secp256k1';
import {bech32, bech32m} from 'bech32';
import * as bitcoin from 'bitcoinjs-lib';
import {
  BitcoinChain,
  isPlainBitcoinAddress,
  OLD_BITCOIN_KEY_MESSAGE,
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

  // A SegWit address of a version, with the length and check of its choice.
  const segwitAddress = (version, size, {prefix = 'bc', code} = {}) =>
    (code ?? (version ? bech32m : bech32)).encode(prefix, [
      version,
      // eslint-disable-next-line no-undef
      ...bech32.toWords(Buffer.alloc(size, 7)),
    ]);

  it('accepts the two SegWit versions in use, in both cases', () => {
    for (const address of [
      segwitAddress(0, 20),
      segwitAddress(0, 32),
      segwitAddress(1, 32),
    ]) {
      expect(isValid(address)).toBe(true);
      expect(isValid(address.toUpperCase())).toBe(true);
    }
  });

  it('refuses a SegWit version that is not in use yet', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    for (let version = 2; version <= 16; version++) {
      for (const size of [2, 20, 32, 40]) {
        const address = segwitAddress(version, size);
        // The library takes it.
        expect(() =>
          bitcoin.address.toOutputScript(address, network),
        ).not.toThrow();
        expect(isValid(address)).toBe(false);
        expect(isValid(address.toUpperCase())).toBe(false);
        expect(isPlainBitcoinAddress(address)).toBe(false);
      }
    }
    warn.mockRestore();
  });

  it('refuses a wrong length, check or network', () => {
    for (const address of [
      segwitAddress(0, 21),
      segwitAddress(1, 2),
      segwitAddress(1, 20),
      segwitAddress(0, 20, {code: bech32m}),
      segwitAddress(1, 32, {code: bech32}),
      segwitAddress(0, 20, {prefix: 'tb'}),
      segwitAddress(0, 20, {prefix: 'ltc'}),
    ]) {
      expect(isValid(address)).toBe(false);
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

// Keys from before 2012 (WIF 5…): their address starts with 1 and is made of
// the long public key. A newer address of such a key cannot be spent.
describe('an old Bitcoin key', () => {
  const old = ECPairFactory(ecc).fromPrivateKey(
    // eslint-disable-next-line no-undef
    Buffer.alloc(32, 7),
    {network, compressed: false},
  );
  const oldKey = old.toWIF();
  const newKey = key.toWIF();
  const chain = BitcoinChain();

  // Its bc1q… and 3… outputs cannot be spent.
  it('is taken as Bitcoin Legacy or Taproot', () => {
    expect(oldKey.startsWith('5')).toBe(true);
    const legacyAnswer = {privateKey: oldKey, chain_name: 'bitcoin_legacy'};
    expect(chain.isValidPrivateKey(legacyAnswer)).toBe(true);
    expect(chain.getPrivateKeyProblem(legacyAnswer)).toBeNull();
    const wallet = chain.createWalletByPrivateKey(legacyAnswer);
    expect(wallet).toEqual({
      address: bitcoin.payments.p2pkh({pubkey: old.publicKey, network}).address,
      privateKey: oldKey,
    });
    expect(wallet.address).not.toBe(legacy);
    const taproot = {privateKey: oldKey, chain_name: 'bitcoin_taproot'};
    expect(chain.isValidPrivateKey(taproot)).toBe(true);
    expect(chain.getPrivateKeyProblem(taproot)).toBeNull();
    expect(chain.createWalletByPrivateKey(taproot).address).toBe(
      chain.createWalletByPrivateKey({...taproot, privateKey: newKey}).address,
    );
    for (const chain_name of ['bitcoin', 'bitcoin_segwit', undefined]) {
      const answer = {privateKey: oldKey, chain_name};
      expect(chain.isValidPrivateKey(answer)).toBe(false);
      expect(chain.getPrivateKeyProblem(answer)).toBe(OLD_BITCOIN_KEY_MESSAGE);
    }
  });

  it('leaves other keys as they were', () => {
    for (const chain_name of ['bitcoin', 'bitcoin_legacy', 'bitcoin_taproot']) {
      const answer = {privateKey: newKey, chain_name};
      expect(chain.isValidPrivateKey(answer)).toBe(true);
      expect(chain.getPrivateKeyProblem(answer)).toBeNull();
      const wrong = {privateKey: 'not-a-key', chain_name};
      expect(chain.isValidPrivateKey(wrong)).toBe(false);
      expect(chain.getPrivateKeyProblem(wrong)).toBeNull();
    }
  });

  // BIP-137: the first byte says which form of the public key to recover.
  it('signs a message that gives back its own address', () => {
    for (const [privateKey, pair, first] of [
      [oldKey, old, 27],
      [newKey, key, 31],
    ]) {
      const {address, signature} = chain.signMessage({
        signTypeData: {message: 'hello'},
        privateKey,
        chain_name: 'bitcoin_legacy',
      });
      expect(address).toBe(
        bitcoin.payments.p2pkh({pubkey: pair.publicKey, network}).address,
      );
      // eslint-disable-next-line no-undef
      const bytes = Buffer.from(signature, 'hex');
      expect(bytes[0] - first).toBeGreaterThanOrEqual(0);
      expect(bytes[0] - first).toBeLessThan(4);
      const hash = bitcoin.crypto.hash256(
        // eslint-disable-next-line no-undef
        Buffer.from('\x18Bitcoin Signed Message:\n\x05hello', 'latin1'),
      );
      const recovered = ecc.recover(
        hash,
        bytes.subarray(1),
        bytes[0] - first,
        pair.compressed,
      );
      // eslint-disable-next-line no-undef
      expect(Buffer.from(recovered).equals(Buffer.from(pair.publicKey))).toBe(
        true,
      );
    }
  });
});
