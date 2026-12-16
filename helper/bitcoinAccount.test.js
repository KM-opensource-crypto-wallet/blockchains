import {
  getBitcoinAccount,
  getBitcoinAccountAddresses,
  isSameBitcoinAddress,
  withBitcoinBalance,
} from 'dok-wallet-blockchain-networks/helper/bitcoinAccount';

const entry = (address, balance, extra) => ({
  address,
  derivePath: `m/84'/0'/0'/0/${address}`,
  balance,
  privateKey: `key-${address}`,
  ...extra,
});
const coin = extra => ({
  type: 'coin',
  chain_name: 'bitcoin',
  address: 'a0',
  privateKey: 'key-a0',
  extendedPrivateKey: 'zprv',
  deriveAddresses: [
    entry('a0', 0),
    entry('a1', 500),
    entry('a2', 0),
    entry('c0', '700'),
  ],
  ...extra,
});
const addressesOf = account => account.addresses.map(item => item.address);

describe('getBitcoinAccount', () => {
  it('lists the connected address first, then the wallet’s other addresses', () => {
    const account = getBitcoinAccount({
      coins: [coin()],
      chain_name: 'bitcoin',
      address: 'a1',
    });
    expect(addressesOf(account)).toEqual(['a1', 'a0', 'a2', 'c0']);
    expect(account.addresses[0].privateKey).toBe('key-a1');
    expect(account.extendedPrivateKey).toBe('zprv');
  });

  it('uses the coin of the connected address type only', () => {
    const taproot = coin({
      chain_name: 'bitcoin_taproot',
      address: 't0',
      deriveAddresses: [entry('t0', 100)],
    });
    const account = getBitcoinAccount({
      coins: [taproot, coin()],
      chain_name: 'bitcoin',
      address: 'a0',
    });
    expect(addressesOf(account)).toEqual(['a0', 'a1', 'a2', 'c0']);
  });

  it('reads a coin with one key and no address list', () => {
    const account = getBitcoinAccount({
      coins: [
        coin({deriveAddresses: undefined, extendedPrivateKey: undefined}),
      ],
      chain_name: 'bitcoin',
      address: 'a0',
    });
    expect(account.addresses).toEqual([{address: 'a0', privateKey: 'key-a0'}]);
  });

  it('leaves out addresses the wallet has no key for', () => {
    const account = getBitcoinAccount({
      coins: [
        coin({
          extendedPrivateKey: undefined,
          deriveAddresses: [
            entry('a0', 1),
            entry('a1', 500, {privateKey: undefined}),
          ],
        }),
      ],
      chain_name: 'bitcoin',
      address: 'a0',
    });
    expect(addressesOf(account)).toEqual(['a0']);
  });

  it('keeps an address whose key comes from the account key, but not a custom one', () => {
    const account = getBitcoinAccount({
      coins: [
        coin({
          deriveAddresses: [
            entry('a0', 1),
            entry('a1', 500, {privateKey: undefined}),
            entry('x', 500, {privateKey: undefined, isCustom: true}),
          ],
        }),
      ],
      chain_name: 'bitcoin',
      address: 'a0',
    });
    expect(addressesOf(account)).toEqual(['a0', 'a1']);
  });

  it('answers null when no coin of the wallet has the connected address', () => {
    expect(
      getBitcoinAccount({
        coins: [coin()],
        chain_name: 'bitcoin',
        address: 'stranger',
      }),
    ).toBeNull();
    expect(
      getBitcoinAccount({coins: undefined, chain_name: 'bitcoin'}),
    ).toBeNull();
  });
});

describe('getBitcoinAccountAddresses', () => {
  it('gives the screen the same addresses without any key', () => {
    const addresses = getBitcoinAccountAddresses({
      coins: [coin()],
      chain_name: 'bitcoin',
      address: 'a0',
    });
    expect(addresses.map(item => item.address)).toEqual([
      'a0',
      'a1',
      'a2',
      'c0',
    ]);
    expect(JSON.stringify(addresses)).not.toMatch(/key|zprv/i);
  });

  it('falls back to the connected address alone', () => {
    expect(
      getBitcoinAccountAddresses({
        coins: [],
        chain_name: 'bitcoin',
        address: 'a0',
      }),
    ).toEqual([{address: 'a0'}]);
  });

  it('is empty on other chains', () => {
    expect(
      getBitcoinAccountAddresses({
        coins: [coin()],
        chain_name: 'solana',
        address: 'a0',
      }),
    ).toEqual([]);
  });
});

describe('withBitcoinBalance', () => {
  it('keeps the connected address and those that hold a balance', () => {
    const {addresses} = getBitcoinAccount({
      coins: [coin()],
      chain_name: 'bitcoin',
      address: 'a0',
    });
    expect(withBitcoinBalance(addresses).map(item => item.address)).toEqual([
      'a0',
      'a1',
      'c0',
    ]);
  });
});

describe('isSameBitcoinAddress', () => {
  it('ignores case for bech32 addresses only', () => {
    expect(isSameBitcoinAddress('bc1qabc', 'BC1QABC')).toBe(true);
    expect(isSameBitcoinAddress('1AbC', '1AbC')).toBe(true);
    expect(isSameBitcoinAddress('1AbC', '1abc')).toBe(false);
    expect(isSameBitcoinAddress(undefined, undefined)).toBe(false);
  });
});
