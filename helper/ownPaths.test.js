import {
  getOwnPathsOfCoins,
  getOwnPathsOfVault,
  isSameAccount,
} from 'dok-wallet-blockchain-networks/helper/ownPaths';

const pathsOf = list => list.map(({derivePath}) => derivePath);

describe('getOwnPathsOfVault', () => {
  // The addresses 0 to 19 of an account, as every wallet has them.
  const rowOf = (row, length = 20) =>
    Object.fromEntries(Array.from({length}, (_, i) => [row + i, `k${i}`]));

  it('finds the paths the user typed in, and only those', () => {
    const found = getOwnPathsOfVault({
      evm: {"m/44'/60'/0'/0/7": 'a', '0xdefault': 'b'},
      solana: {"m/44'/501'/3'/0'": 'c'},
      bitcoin: {
        ...rowOf("m/84'/0'/0'/0/"),
        ...rowOf("m/84'/0'/0'/1/"),
        "m/84'/0'/0'/5/0": 'f',
        "m/84'/0'/5'/0/0": 'g',
      },
      bitcoin_taproot: {...rowOf("m/86'/0'/0'/0/"), "m/86'/0'/1'/0/0": 'i'},
      zcash: {...rowOf("m/44'/133'/0'/1/"), "m/44'/133'/2'/0/0": 'k'},
    });
    expect(found).toEqual([
      {chain_name: 'ethereum', derivePath: "m/44'/60'/0'/0/7", privateKey: 'a'},
      {chain_name: 'solana', derivePath: "m/44'/501'/3'/0'", privateKey: 'c'},
      {chain_name: 'bitcoin', derivePath: "m/84'/0'/5'/0/0", privateKey: 'g'},
      {
        chain_name: 'bitcoin_taproot',
        derivePath: "m/86'/0'/1'/0/0",
        privateKey: 'i',
      },
      {chain_name: 'zcash', derivePath: "m/44'/133'/2'/0/0", privateKey: 'k'},
    ]);
  });

  // The switch for extra addresses brings back 0 to 49. Later ones come from
  // the button for 50 more (web) or were typed in (phone).
  it.each([
    ['evm', i => `m/44'/60'/0'/${i}/0`],
    ['tron', i => `m/44'/195'/0'/${i}/0`],
    ['solana', i => `m/44'/501'/${i}'`],
  ])('leaves out the extra addresses of %s', (family, pathOf) => {
    const own = "m/44'/9'/9'/0/0";
    const keys = {[own]: 'own'};
    for (let i = 0; i <= 51; i++) {
      keys[pathOf(i)] = `k${i}`;
    }
    const chain_name = family === 'evm' ? 'ethereum' : family;
    expect(getOwnPathsOfVault({[family]: keys})).toEqual([
      {chain_name, derivePath: own, privateKey: 'own'},
      {chain_name, derivePath: pathOf(50), privateKey: 'k50'},
      {chain_name, derivePath: pathOf(51), privateKey: 'k51'},
      // Named, so that the user can switch them on again.
      {chain_name, isExtra: true},
    ]);
    // One of them alone was typed in.
    expect(pathsOf(getOwnPathsOfVault({[family]: {[pathOf(7)]: 'k'}}))).toEqual(
      [pathOf(7)],
    );
  });

  // The wallet makes its own in a row, so this one it would not make again.
  it.each([
    ['bitcoin', "m/84'/0'/0'/0/", "m/84'/0'/0'/0/1000"],
    ['bitcoin', "m/84'/0'/0'/1/", "m/84'/0'/0'/1/21"],
    ['bitcoin', "m/84'/0'/0'/0/", "m/84'/0'/0'/0/5'"],
    ['bitcoin', "m/84'/0'/0'/0/", "m/84'/0'/0'/0/5/0"],
    ['zcash', "m/44'/133'/0'/0/", "m/44'/133'/0'/0/500"],
  ])(
    'finds one of %s that stands alone after %s0 to 19: %s',
    (chain, row, own) => {
      const keys = {...rowOf(row), [own]: 'own'};
      expect(pathsOf(getOwnPathsOfVault({[chain]: keys}))).toEqual([own]);
    },
  );

  // The wallet makes 20 of them with a key. The later ones that it finds have
  // none, so they are never in the vault.
  it.each([
    ['zcash', "m/44'/133'/0'/0/"],
    ['bitcoin', "m/84'/0'/0'/0/"],
    ['bitcoin_taproot', "m/86'/0'/0'/1/"],
  ])('finds the next one of %s too', (chain, row) => {
    expect(getOwnPathsOfVault({[chain]: rowOf(row, 21)})).toEqual([
      {chain_name: chain, derivePath: `${row}20`, privateKey: 'k20'},
    ]);
  });

  it('finds one of an EVM network behind the extra addresses', () => {
    const keys = {"m/44'/60'/0'/70/0": 'own'};
    for (let i = 0; i < 50; i++) {
      keys[`m/44'/60'/0'/${i}/0`] = `k${i}`;
    }
    expect(getOwnPathsOfVault({evm: keys})).toEqual([
      expect.objectContaining({derivePath: "m/44'/60'/0'/70/0"}),
      {chain_name: 'ethereum', isExtra: true},
    ]);
  });

  it('finds none in an entry without them', () => {
    expect(getOwnPathsOfVault(undefined)).toEqual([]);
    expect(getOwnPathsOfVault({evm: {}})).toEqual([]);
  });
});

describe('getOwnPathsOfCoins', () => {
  it('finds each path once, also when several networks share it', () => {
    const own = {
      derivePath: "m/44'/60'/2'/0/0",
      address: '0xA',
      privateKey: 'x',
    };
    expect(
      getOwnPathsOfCoins([
        {chain_name: 'ethereum', deriveAddresses: [{address: '0x0'}, own]},
        {chain_name: 'polygon', deriveAddresses: [own]},
        {chain_name: 'litecoin'},
        null,
      ]),
    ).toEqual([
      {chain_name: 'ethereum', derivePath: own.derivePath, address: '0xA'},
    ]);
  });

  it('says once that there were extra addresses', () => {
    const deriveAddresses = Array.from({length: 50}, (_, i) => ({
      derivePath: `m/44'/60'/0'/${i}/0`,
      address: `0x${i}`,
    }));
    expect(
      getOwnPathsOfCoins([
        {chain_name: 'ethereum', deriveAddresses},
        {chain_name: 'polygon', deriveAddresses},
      ]),
    ).toEqual([{chain_name: 'ethereum', isExtra: true}]);
  });

  it('takes one the user added also where the wallet has its own', () => {
    const at = extra => ({
      derivePath: "m/84'/0'/0'/0/0",
      address: 'bc1q',
      ...extra,
    });
    const find = item =>
      getOwnPathsOfCoins([{chain_name: 'bitcoin', deriveAddresses: [item]}]);
    expect(find(at({isCustom: true}))).toHaveLength(1);
    expect(find(at())).toEqual([]);
  });

  it('leaves out the later ones that a Bitcoin wallet found itself', () => {
    const deriveAddresses = Array.from({length: 45}, (_, i) => ({
      derivePath: `m/84'/0'/0'/0/${i}`,
      address: `bc1q${i}`,
      ...(i < 20 && {privateKey: `k${i}`}),
    }));
    const find = items =>
      getOwnPathsOfCoins([{chain_name: 'bitcoin', deriveAddresses: items}]);
    expect(find(deriveAddresses)).toEqual([]);
    // One that stands alone it did not find.
    const alone = {derivePath: "m/84'/0'/0'/0/60", address: 'bc1q60'};
    expect(pathsOf(find([...deriveAddresses, alone]))).toEqual([
      alone.derivePath,
    ]);
  });
});

describe('isSameAccount', () => {
  const key = 'AB'.repeat(32);
  it.each([
    ['the same key, written in another way', {privateKey: key}, true],
    ['another key', {privateKey: `0x${'cd'.repeat(32)}`}, false],
    ['a key in another form', {privateKey: '5KJvsngHeMpm884wtkJNzQ'}, true],
    ['the same address, written in another way', {address: '0xAbC'}, true],
    ['another address', {address: '0xdef'}, false],
    ['no address', {address: undefined}, false],
  ])('%s', (_name, saved, expected) => {
    expect(
      isSameAccount(
        {chain_name: 'ethereum', ...saved},
        {address: '0xabc', privateKey: `0x${key.toLowerCase()}`},
      ),
    ).toBe(expected);
  });

  it('compares the letters of other networks exactly', () => {
    expect(
      isSameAccount(
        {chain_name: 'solana', address: 'So1'},
        {address: 'so1', privateKey: 'k'},
      ),
    ).toBe(false);
  });

  it('is no account without an address or a key', () => {
    const saved = {chain_name: 'ethereum', privateKey: 'k'};
    expect(isSameAccount(saved, undefined)).toBe(false);
    expect(isSameAccount(saved, {address: '0xabc'})).toBe(false);
  });
});
