/**
 *   npx jest dok-wallet-blockchain-networks/helper/copyablePrivateKey.test.js
 */
import {BIP32Factory} from 'bip32';
import ecc from '@bitcoinerlab/secp256k1';
import * as bip39 from 'bip39';
import {getCopyablePrivateKey} from 'dok-wallet-blockchain-networks/helper/copyablePrivateKey';
import {
  BITCOIN_ADDRESS_TYPES,
  deriveAddressRange,
  extendByGapLimit,
  getAccountBasePath,
  getNetworkByChainName,
  isListedByWallet,
} from 'dok-wallet-blockchain-networks/service/bitcoinHdAddress';

// A phrase everybody knows, for tests only.
const SEED = bip39.mnemonicToSeedSync(
  'test test test test test test test test test test test junk',
);
// As a wallet has it: 20 addresses with keys, and those a refresh added after
// a used one, made from the public key.
const makeCoin = (chain_name, account = 0) => {
  const node = BIP32Factory(ecc)
    .fromSeed(SEED, getNetworkByChainName(chain_name))
    .derivePath(getAccountBasePath(chain_name).replace(/0'$/, `${account}'`));
  const range = {chain_name, accountKey: node.toBase58(), chainIndex: 0};
  const first = deriveAddressRange({...range, start: 0, count: 20});
  const extendedPublicKey = node.neutered().toBase58();
  return {
    chain_name,
    ...first[0],
    extendedPrivateKey: range.accountKey,
    extendedPublicKey,
    deriveAddresses: extendByGapLimit({
      chain_name,
      deriveAddresses: first,
      accountKey: extendedPublicKey,
      usedAddresses: new Set([first[15].address]),
    }),
    allKeys: deriveAddressRange({...range, start: 0, count: 36}),
  };
};

describe.each(Object.keys(BITCOIN_ADDRESS_TYPES))('%s', chain_name => {
  const coin = makeCoin(chain_name);
  const added = coin.deriveAddresses[25];

  it('gives every address its own key, also one the refresh added', () => {
    expect(added.privateKey).toBeUndefined();
    expect(coin.deriveAddresses).toHaveLength(36);
    expect(
      coin.deriveAddresses.map(item => getCopyablePrivateKey(coin, item)),
    ).toEqual(coin.allKeys.map(({privateKey}) => privateKey));
  });

  it('never gives the key of another address', () => {
    // The same place in another account of the phrase.
    const other = makeCoin(chain_name, 1).deriveAddresses[25];
    expect(getCopyablePrivateKey(coin, other)).toBeNull();
    expect(
      getCopyablePrivateKey(coin, {
        ...added,
        derivePath: coin.deriveAddresses[26].derivePath,
      }),
    ).toBeNull();
  });

  it('has none while the wallet is locked', () => {
    const locked = {...coin, extendedPrivateKey: undefined};
    expect(getCopyablePrivateKey(locked, added)).toBeNull();
    expect(
      getCopyablePrivateKey({...coin, extendedPrivateKey: 'damaged'}, added),
    ).toBeNull();
  });
});

describe('other coins', () => {
  it('completes a Filecoin key that was saved without its zeros', () => {
    const chain_name = 'filecoin';
    const full = `00${'ab'.repeat(31)}`;
    expect(
      getCopyablePrivateKey({chain_name, privateKey: 'ab'.repeat(31)}),
    ).toBe(full);
    expect(getCopyablePrivateKey({chain_name, privateKey: full})).toBe(full);
    expect(getCopyablePrivateKey({chain_name})).toBeNull();
  });

  it('leaves every other key as it is', () => {
    const coin = {chain_name: 'ethereum', privateKey: '0xab'};
    expect(getCopyablePrivateKey(coin)).toBe('0xab');
    expect(getCopyablePrivateKey(coin, {privateKey: '0xcd'})).toBe('0xcd');
    // An address without a key never gets the one of the coin.
    expect(
      getCopyablePrivateKey(coin, {address: '0x1', derivePath: 'm/0/1'}),
    ).toBeNull();
    expect(getCopyablePrivateKey(undefined)).toBeNull();
    expect(getCopyablePrivateKey(coin, null)).toBeNull();
  });
});

describe('isListedByWallet', () => {
  const coin = makeCoin('bitcoin');
  const at = (tail, rest) => ({
    address: 'bc1q',
    derivePath: `m/84'/0'/0'/${tail}`,
    ...rest,
  });

  it('is true for the rows the wallet makes by itself', () => {
    expect(
      coin.deriveAddresses.every(item => isListedByWallet(coin, item)),
    ).toBe(true);
    expect(isListedByWallet(coin, at('1/0'))).toBe(true);
    expect(isListedByWallet(coin, at('0/499'))).toBe(true);
  });

  it.each([
    ['one the user typed in', at('0/3', {isCustom: true})],
    ['one behind the end of the row', at('0/500')],
    ['one of another account', {derivePath: "m/84'/0'/1'/0/3"}],
    ['one without a path', {address: 'bc1q'}],
    ['nothing', undefined],
  ])('is false for %s', (_name, item) => {
    expect(isListedByWallet(coin, item)).toBe(false);
  });

  // Each refresh lists them again until it could look once whether they were
  // used. After that a deleted one stays away.
  it('is true for the old scheme only before it was checked', () => {
    expect(isListedByWallet(coin, at('7/0'))).toBe(true);
    const checked = {...coin, isLegacyScanDone: true};
    expect(isListedByWallet(checked, at('7/0'))).toBe(false);
    expect(isListedByWallet(checked, at('0/7'))).toBe(true);
    expect(isListedByWallet(coin, at('7/0', {isCustom: true}))).toBe(false);
    const taproot = makeCoin('bitcoin_taproot');
    expect(isListedByWallet(taproot, {derivePath: "m/86'/0'/0'/7/0"})).toBe(
      false,
    );
  });

  it('is false for a coin that adds none', () => {
    const {extendedPublicKey, ...imported} = coin;
    expect(isListedByWallet(imported, at('0/3'))).toBe(false);
    expect(
      isListedByWallet({chain_name: 'ethereum', extendedPublicKey}, at('0/3')),
    ).toBe(false);
    expect(isListedByWallet(undefined, at('0/3'))).toBe(false);
  });
});
