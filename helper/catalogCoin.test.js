/**
 * Coin-catalogue entries only describe coins. Nothing in them may set the
 * address or keys of a wallet coin.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/catalogCoin.test.js
 */
import {
  CATALOG_COIN_FIELDS,
  COIN_KEY_MATERIAL_FIELDS,
  sanitizeCatalogCoin,
  sanitizeCatalogCoins,
  sanitizeCatalogGroup,
  sanitizeCatalogResponse,
  stripCoinKeyMaterial,
} from 'dok-wallet-blockchain-networks/helper/catalogCoin';

const USDT = {
  _id: '65a1b2c3d4e5f60718293a4b',
  name: 'Tether',
  symbol: 'USDT',
  type: 'token',
  chain_name: 'ethereum',
  chain_symbol: 'ETH',
  chain_display_name: 'Ethereum',
  contractAddress: '0xdAC17F958D2ee523a2206206994597C13D831ec7',
  decimal: '6',
  icon: 'https://example.com/usdt.png',
  order: 3,
  status: true,
  chainId: '1',
  token_type: 'ERC20',
  page: 'tether',
};
const KEY_MATERIAL = {
  address: '0x000000000000000000000000000000000000dEaD',
  privateKey: `0x${'11'.repeat(32)}`,
  publicKey: '0x02abc',
  accountId: '0.0.12345',
  extendedPublicKey: 'xpub-value',
  extendedPrivateKey: 'xprv-value',
  deriveAddresses: [{address: 'bc1qother', privateKey: 'wif'}],
  phrase: 'abandon '.repeat(11) + 'about',
  appVersion: '9.9.9',
  wallet: {privateKey: 'x'},
  chain_existing_coin: {ethereum: {privateKey: 'x'}},
};

describe('sanitizeCatalogCoin', () => {
  it('keeps an ordinary entry as it is', () => {
    expect(sanitizeCatalogCoin(USDT)).toEqual(USDT);
    expect(Object.keys(USDT).sort()).toEqual([...CATALOG_COIN_FIELDS].sort());
  });

  it('drops an address, keys and every other field it does not know', () => {
    const tainted = {
      ...USDT,
      ...KEY_MATERIAL,
      whiteLabelId: 'x',
      meta_data: [{key: 'a', value: 'b'}],
      somethingNew: true,
    };
    expect(sanitizeCatalogCoin(tainted)).toEqual(USDT);
  });

  it('drops a known field whose value is not a plain value', () => {
    const clean = sanitizeCatalogCoin({
      ...USDT,
      name: {toString: () => 'Tether'},
      icon: ['a'],
    });
    expect(clean.name).toBeUndefined();
    expect(clean.icon).toBeUndefined();
    expect(clean.symbol).toBe('USDT');
  });

  it('does not read fields through the prototype', () => {
    const inherited = Object.create({privateKey: 'x', name: 'Inherited'});
    inherited.symbol = 'ABC';
    expect(sanitizeCatalogCoin(inherited)).toEqual({symbol: 'ABC'});
  });

  it('returns null for anything that is not an entry', () => {
    for (const value of [undefined, null, 'USDT', 7, [USDT]]) {
      expect(sanitizeCatalogCoin(value)).toBeNull();
    }
    expect(sanitizeCatalogCoins([USDT, null, 'x'])).toEqual([USDT]);
    expect(sanitizeCatalogCoins(undefined)).toEqual([]);
  });
});

describe('sanitizeCatalogGroup and sanitizeCatalogResponse', () => {
  it('keeps a group’s own plain fields and sanitizes its coins', () => {
    const group = {
      _id: 'g1',
      name: 'Stablecoins',
      icon: 'https://example.com/g.png',
      order: 1,
      extra: {nested: true},
      coins: [{...USDT, ...KEY_MATERIAL}],
    };
    expect(sanitizeCatalogGroup(group)).toEqual({
      _id: 'g1',
      name: 'Stablecoins',
      icon: 'https://example.com/g.png',
      order: 1,
      coins: [USDT],
    });
    expect(sanitizeCatalogGroup({name: 'Empty'})).toEqual({
      name: 'Empty',
      coins: [],
    });
  });

  it('sanitizes the entries of a response and keeps its paging fields', () => {
    const body = {data: [{...USDT, ...KEY_MATERIAL}, 'junk'], total: 2};
    expect(sanitizeCatalogResponse(body, sanitizeCatalogCoin)).toEqual({
      data: [USDT],
      total: 2,
    });
    for (const other of [undefined, null, 'error', {message: 'failed'}]) {
      expect(sanitizeCatalogResponse(other, sanitizeCatalogCoin)).toBe(other);
    }
  });
});

describe('stripCoinKeyMaterial', () => {
  it('removes everything that says where funds are or who can spend them', () => {
    const custom = {...USDT, isInWallet: true, isCustomToken: true};
    const stripped = stripCoinKeyMaterial({...custom, ...KEY_MATERIAL});
    expect(stripped).toEqual(custom);
    COIN_KEY_MATERIAL_FIELDS.forEach(field =>
      expect(stripped).not.toHaveProperty(field),
    );
  });

  it('returns other values unchanged', () => {
    for (const value of [undefined, null, 'x', 7]) {
      expect(stripCoinKeyMaterial(value)).toBe(value);
    }
  });
});
