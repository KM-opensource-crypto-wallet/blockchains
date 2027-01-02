/**
 *   npx jest dok-wallet-blockchain-networks/helper/foreignAddress.test.js
 */
import {HDNodeWallet, Wallet} from 'ethers';
import {findForeignAddressRepairs} from './foreignAddress';

const PHRASE_A =
  'legal winner thank year wave sausage worth useful legal winner thank yellow';
const PHRASE_B =
  'letter advice cage absurd amount doctor acoustic avoid letter advice cage above';
const PATH = "m/44'/60'/0'/0/0";
const SECOND_PATH = "m/44'/60'/0'/1/0";

const accountAt = (phrase, derivePath) => {
  const {address, privateKey} = HDNodeWallet.fromPhrase(phrase, '', derivePath);
  return {address, privateKey, derivePath};
};
const A = accountAt(PHRASE_A, PATH);
const A2 = accountAt(PHRASE_A, SECOND_PATH);
const B = accountAt(PHRASE_B, PATH);
const B2 = accountAt(PHRASE_B, SECOND_PATH);

const coinOf = (
  _id,
  account,
  chain_name = 'ethereum',
  entries = [account],
) => ({
  _id,
  chain_name,
  address: account.address,
  privateKey: account.privateKey,
  deriveAddresses: entries,
});
const walletOf = (clientId, phrase, coins, extra) => ({
  clientId,
  phrase,
  coins,
  ...extra,
});
const keyWalletOf = (clientId, account, coins) => ({
  clientId,
  privateKey: account.privateKey,
  coins,
});

const deriveCoin = jest.fn(async (phrase, _coin, {privateKey}) => {
  if (phrase) {
    const account = accountAt(phrase, PATH);
    return {...account, deriveAddresses: [account]};
  }
  return {address: new Wallet(privateKey).address, privateKey};
});
const derivePath = jest.fn(async (_chain, phrase, path) => ({
  account: accountAt(phrase, path),
}));
const repair = wallets =>
  findForeignAddressRepairs(wallets, {deriveCoin, derivePath});

beforeEach(() => jest.clearAllMocks());

it('gives a coin with the address of another wallet its own one', async () => {
  const [found, ...others] = await repair([
    walletOf('a', PHRASE_A, [coinOf('eth', B), coinOf('usdt', A)]),
    walletOf('b', PHRASE_B, [coinOf('eth', B)]),
  ]);
  expect(others).toEqual([]);
  expect(found.clientId).toBe('a');
  expect(found.accounts.find(item => item._id === 'eth')).toMatchObject({
    replaces: B.address,
    address: A.address,
    privateKey: A.privateKey,
    deriveAddresses: [A],
  });
});

it('puts the own key back beside the own address of the other coins', async () => {
  const mixed = {...A, privateKey: B.privateKey};
  const [{accounts}] = await repair([
    walletOf('a', PHRASE_A, [
      coinOf('eth', B),
      coinOf('bnb', mixed, 'binance_smart_chain', [mixed, A2]),
    ]),
    walletOf('b', PHRASE_B, [coinOf('eth', B)]),
  ]);
  accounts.forEach(account => {
    expect(account).toMatchObject({
      address: A.address,
      privateKey: A.privateKey,
      deriveAddresses: [A, A2],
    });
  });
});

it('finds an extra address of another wallet, too', async () => {
  const [found] = await repair([
    walletOf('a', PHRASE_A, [coinOf('eth', B2, 'ethereum', [B, B2])]),
    walletOf('b', PHRASE_B, [coinOf('eth', B2, 'ethereum', [B, B2])]),
  ]);
  expect(found.clientId).toBe('a');
  expect(found.accounts[0]).toMatchObject({
    replaces: B2.address,
    address: A.address,
  });
});

it.each([
  [
    'two wallets of the same phrase',
    [
      walletOf('a', PHRASE_A, [coinOf('eth', A)]),
      walletOf('again', PHRASE_A, [coinOf('eth', A)]),
    ],
  ],
  [
    'a key of this wallet imported as a wallet of its own',
    [
      walletOf('a', PHRASE_A, [coinOf('eth', A2, 'ethereum', [A, A2])]),
      keyWalletOf('key', A2, [coinOf('eth', A2)]),
    ],
  ],
])('leaves alone: %s', async (_name, wallets) => {
  expect(await repair(wallets)).toEqual([]);
});

it('repairs the address of a key wallet when the own one is on record', async () => {
  const [found] = await repair([
    walletOf('a', PHRASE_A, [coinOf('eth', B)], {
      chain_existing_coin: {ethereum: {address: A.address}},
    }),
    keyWalletOf('key', B, [coinOf('eth', B)]),
  ]);
  expect(found.clientId).toBe('a');
  expect(found.accounts[0].privateKey).toBe(A.privateKey);
});

it('changes nothing when an address cannot be worked out', async () => {
  const wallets = [
    walletOf('a', PHRASE_A, [coinOf('eth', B2)]),
    walletOf('b', PHRASE_B, [coinOf('eth', B2)]),
  ];
  const noAnswer = jest.fn().mockRejectedValue(new Error('no answer'));
  expect(
    await findForeignAddressRepairs(wallets, {
      deriveCoin,
      derivePath: noAnswer,
    }),
  ).toEqual([]);
  expect(
    await findForeignAddressRepairs(wallets, {
      deriveCoin: noAnswer,
      derivePath,
    }),
  ).toEqual([]);
  expect(noAnswer).toHaveBeenCalled();
});

it('keeps the address of a key wallet in the list when nothing proves whose it is', async () => {
  const [{clientId, accounts}, ...others] = await repair([
    walletOf('a', PHRASE_A, [coinOf('eth', B)], {
      chain_existing_coin: {ethereum: {address: B.address}},
    }),
    keyWalletOf('key', B, [coinOf('eth', B)]),
  ]);
  expect(others).toEqual([]);
  expect(clientId).toBe('a');
  expect(accounts[0]).toMatchObject({
    address: A.address,
    deriveAddresses: [A, {address: B.address, privateKey: B.privateKey}],
  });
});

it('finds the key of another wallet beside an own address', async () => {
  // The list was saved after a repair, the vault was not.
  const halfSaved = {...A, privateKey: B.privateKey};
  const [found, ...others] = await repair([
    walletOf('a', PHRASE_A, [coinOf('eth', halfSaved)]),
    walletOf('b', PHRASE_B, [coinOf('eth', B)]),
  ]);
  expect(others).toEqual([]);
  expect(found.accounts).toEqual([
    expect.objectContaining({
      replaces: A.address,
      address: A.address,
      privateKey: A.privateKey,
      deriveAddresses: [A],
    }),
  ]);
});

it('repairs the address on record for new coins of the chain', async () => {
  const [{records}] = await repair([
    walletOf('a', PHRASE_A, [coinOf('eth', A)], {
      chain_existing_coin: {
        ethereum: {address: B.address, privateKey: B.privateKey},
      },
    }),
    walletOf('b', PHRASE_B, [coinOf('eth', B)]),
  ]);
  expect(records).toEqual({
    ethereum: {address: A.address, privateKey: A.privateKey},
  });
});

it('keeps the extra addresses the user added to the coin', async () => {
  const [{accounts}] = await repair([
    walletOf('a', PHRASE_A, [coinOf('eth', B, 'ethereum', [B, A2])]),
    walletOf('b', PHRASE_B, [coinOf('eth', B)]),
  ]);
  expect(accounts[0].deriveAddresses).toEqual([A, A2]);
});

it('knows an own extra address from another coin of the wallet', async () => {
  expect(
    await repair([
      walletOf('a', PHRASE_A, [
        coinOf('eth', A, 'ethereum', [A, A2]),
        coinOf('usdt', A2, 'ethereum', undefined),
      ]),
      keyWalletOf('key', A2, [coinOf('eth', A2)]),
    ]),
  ).toEqual([]);
});

it('asks for the kind of address a key wallet already has', async () => {
  await repair([
    walletOf('a', PHRASE_A, [coinOf('eth', A)]),
    keyWalletOf('key', A, [coinOf('eth', A)]),
  ]);
  expect(deriveCoin).toHaveBeenCalledWith(undefined, expect.anything(), {
    privateKey: A.privateKey,
    knownAddress: A.address,
  });
});

it('skips empty coins', async () => {
  expect(
    await repair([
      walletOf('a', PHRASE_A, [null, {}]),
      walletOf('b', PHRASE_B, [null]),
      walletOf('c', PHRASE_B),
    ]),
  ).toEqual([]);
});

it('drops the address of another wallet from the list of a coin', async () => {
  const wallets = [
    walletOf('a', PHRASE_A, [coinOf('eth', A2, 'ethereum', [B, A2])]),
    walletOf('b', PHRASE_B, [coinOf('eth', B)]),
  ];
  const [{accounts}] = await repair(wallets);
  expect(accounts).toEqual([
    expect.objectContaining({
      address: A2.address,
      privateKey: A2.privateKey,
      deriveAddresses: [A, A2],
    }),
  ]);
});

it('keeps an unknown address in the list when nobody here owns it', async () => {
  const unknown = {address: '0xOld', privateKey: 'old', derivePath: 'old path'};
  expect(
    await repair([
      walletOf('a', PHRASE_A, [coinOf('eth', A, 'ethereum', [A, unknown])]),
      keyWalletOf('key', A, [coinOf('eth', A)]),
    ]),
  ).toEqual([]);
});

it('repairs Zcash, which has no paths of the user to work out', async () => {
  const [{clientId, accounts}] = await repair([
    walletOf('a', PHRASE_A, [coinOf('zec', B, 'zcash')]),
    walletOf('b', PHRASE_B, [coinOf('zec', B, 'zcash')]),
  ]);
  expect(clientId).toBe('a');
  expect(accounts[0]).toMatchObject({
    address: A.address,
    deriveAddresses: [A],
  });
});

it('knows the owner of an address from the record of a coin it removed', async () => {
  const [{clientId, accounts}, ...others] = await repair([
    walletOf('a', PHRASE_A, [coinOf('eth', B)]),
    walletOf('b', PHRASE_B, [], {
      chain_existing_coin: {
        ethereum: {address: B.address, privateKey: B.privateKey},
      },
    }),
  ]);
  expect(others).toEqual([]);
  expect(clientId).toBe('a');
  expect(accounts[0]).toMatchObject({
    address: A.address,
    deriveAddresses: [A],
  });
});

it('puts the own account key back beside the own address', async () => {
  const deriveAccount = async phrase => {
    const account = accountAt(phrase, PATH);
    return {
      ...account,
      extendedPrivateKey: `account of ${phrase}`,
      extendedPublicKey: `public account of ${phrase}`,
      deriveAddresses: [account],
    };
  };
  const withAccountOf = (phrase, account) => ({
    ...coinOf('btc', account, 'bitcoin'),
    extendedPrivateKey: `account of ${phrase}`,
    extendedPublicKey: `public account of ${phrase}`,
  });
  const mixed = {...withAccountOf(PHRASE_B, A), privateKey: B.privateKey};
  const wallets = [
    walletOf('a', PHRASE_A, [mixed]),
    walletOf('b', PHRASE_B, [withAccountOf(PHRASE_B, B)]),
  ];
  const [{accounts}] = await findForeignAddressRepairs(wallets, {
    deriveCoin: deriveAccount,
    derivePath,
  });
  expect(accounts[0]).toMatchObject({
    address: A.address,
    privateKey: A.privateKey,
    extendedPrivateKey: `account of ${PHRASE_A}`,
    extendedPublicKey: `public account of ${PHRASE_A}`,
  });
});

it('works out only the addresses whose key is in two wallets', async () => {
  await repair([
    walletOf('a', PHRASE_A, [coinOf('eth', A, 'ethereum', [A, A2])]),
    keyWalletOf('key', A, [coinOf('eth', A)]),
  ]);
  expect(derivePath).not.toHaveBeenCalled();
});

it('asks the phone only for networks with addresses of an own path', async () => {
  const wallets = chain_name => [
    walletOf('a', PHRASE_A, [coinOf('c', B2, chain_name)]),
    walletOf('b', PHRASE_B, [coinOf('c', B2, chain_name)]),
  ];
  expect((await repair(wallets('polygon'))).length).toBe(1);
  expect(derivePath).toHaveBeenCalledWith(
    'ethereum',
    expect.anything(),
    SECOND_PATH,
  );
  derivePath.mockClear();
  expect(await repair(wallets('hedera'))).toEqual([]);
  expect(derivePath).not.toHaveBeenCalled();
});

describe('an address that nobody here owns', () => {
  const STRANGER = new Wallet(`0x${'5'.repeat(64)}`);
  const foreign = {address: STRANGER.address, privateKey: STRANGER.privateKey};
  const kept = {...foreign, isCustom: true};

  it('gives way to the own one and stays in the list of the coin', async () => {
    const [{accounts}, ...others] = await repair([
      walletOf('a', PHRASE_A, [coinOf('eth', foreign, 'ethereum', undefined)]),
    ]);
    expect(others).toEqual([]);
    expect(accounts).toEqual([
      expect.objectContaining({
        replaces: foreign.address,
        address: A.address,
        privateKey: A.privateKey,
        deriveAddresses: [A, kept],
      }),
    ]);
  });

  it('is found behind a derivation path that does not lead to it', async () => {
    const posed = {...foreign, derivePath: SECOND_PATH};
    const [{accounts}] = await repair([
      walletOf('a', PHRASE_A, [coinOf('eth', posed)]),
    ]);
    expect(accounts[0]).toMatchObject({
      address: A.address,
      deriveAddresses: [A, kept],
    });
  });

  it('is corrected in the record new coins are made of', async () => {
    const [{records}] = await repair([
      walletOf('a', PHRASE_A, [coinOf('eth', foreign)], {
        chain_existing_coin: {ethereum: foreign},
      }),
    ]);
    expect(records.ethereum).toMatchObject({
      address: A.address,
      privateKey: A.privateKey,
    });
  });

  it('stays in the record when its key is nowhere else', async () => {
    const wallets = record => [
      walletOf('a', PHRASE_A, [coinOf('eth', A)], {
        chain_existing_coin: {ethereum: record},
      }),
    ];
    expect(await repair(wallets(foreign))).toEqual([]);
    const [{records}] = await repair(wallets({address: foreign.address}));
    expect(records.ethereum.address).toBe(A.address);
  });

  it('stays with the key that leads to it when coins name different ones', async () => {
    const wrong = {...foreign, privateKey: A.privateKey, derivePath: PATH};
    const keyless = {address: foreign.address, derivePath: PATH};
    const own = coinOf('bnb', A, 'binance_smart_chain');
    const states = [
      [
        coinOf('usdt', foreign, 'ethereum', undefined),
        coinOf('eth', wrong, 'ethereum', [wrong]),
      ],
      [coinOf('eth', wrong, 'ethereum', [wrong])],
      [coinOf('eth', foreign, 'ethereum', [keyless])],
    ];
    for (const coins of states) {
      const [{accounts}] = await repair([
        walletOf('a', PHRASE_A, [...coins, own], {
          chain_existing_coin: {ethereum: foreign},
        }),
      ]);
      expect(accounts).toHaveLength(coins.length);
      accounts.forEach(({deriveAddresses}) =>
        expect(deriveAddresses).toEqual([A, kept]),
      );
    }
  });

  it('keeps every other address of the list that nobody here owns', async () => {
    const lists = [
      coinOf('eth', B, 'ethereum', [B, B2]),
      coinOf('eth', foreign, 'ethereum', [A, kept, B2]),
    ];
    for (const coin of lists) {
      const [{accounts}] = await repair([walletOf('a', PHRASE_A, [coin])]);
      const keys = accounts[0].deriveAddresses.map(entry => entry.privateKey);
      expect(keys).toEqual(
        expect.arrayContaining(
          [A, ...coin.deriveAddresses].map(entry => entry.privateKey),
        ),
      );
    }
    const [{accounts}] = await repair([
      walletOf('a', PHRASE_A, [coinOf('eth', B, 'ethereum', [B, kept])]),
      walletOf('b', PHRASE_B, [coinOf('eth', B)]),
    ]);
    expect(accounts[0].deriveAddresses).toEqual([A, kept]);
  });

  it('keeps an own extra address that cannot be worked out now', async () => {
    derivePath.mockRejectedValue(new Error('no answer'));
    const [{accounts}] = await repair([
      walletOf('a', PHRASE_A, [coinOf('eth', foreign, 'ethereum', [A2])]),
    ]);
    derivePath.mockImplementation(async (_chain, phrase, path) => ({
      account: accountAt(phrase, path),
    }));
    expect(accounts[0].deriveAddresses).toContainEqual(A2);
  });

  it('is left alone when it is an own one, cannot be checked, or is of a key wallet', async () => {
    expect(
      await repair([
        walletOf('a', PHRASE_A, [coinOf('eth', A2), coinOf('bnb', A)]),
      ]),
    ).toEqual([]);
    expect(
      await repair([keyWalletOf('k', A, [coinOf('eth', foreign)])]),
    ).toEqual([]);
    deriveCoin.mockRejectedValueOnce(new Error('no answer'));
    expect(
      await repair([walletOf('a', PHRASE_A, [coinOf('eth', foreign)])]),
    ).toEqual([]);
  });

  it('gives way on Tron, too, and not on networks whose path changed', async () => {
    const wallet = chain_name => [
      walletOf('a', PHRASE_A, [coinOf('c', foreign, chain_name)]),
    ];
    const [{accounts}] = await repair(wallet('tron'));
    expect(accounts[0].address).toBe(A.address);
    expect(await repair(wallet('solana'))).toEqual([]);
  });

  it('works the own address out once for all EVM coins', async () => {
    await repair([
      walletOf('a', PHRASE_A, [
        coinOf('eth', A),
        coinOf('usdt', A),
        coinOf('bnb', A, 'binance_smart_chain'),
      ]),
    ]);
    expect(deriveCoin).toHaveBeenCalledTimes(1);
  });
});

describe('a list that was switched off', () => {
  it('does not stop the repair', async () => {
    const [{accounts}] = await repair([
      walletOf('a', PHRASE_A, [
        {...coinOf('eth', A), deriveAddresses: null},
        coinOf('usdt', B),
      ]),
      walletOf('b', PHRASE_B, [coinOf('eth', B)]),
    ]);
    expect(accounts).toMatchObject([{_id: 'usdt', address: A.address}]);
  });
});

describe('a key that no other wallet here has', () => {
  const keysOf = ({accounts = []} = {}) =>
    accounts.flatMap(({privateKey, deriveAddresses}) => [
      privateKey,
      ...(deriveAddresses || []).map(entry => entry.privateKey),
    ]);

  it('is not overwritten when only a record has it, too', async () => {
    const {address, privateKey} = new Wallet(`0x${'5'.repeat(64)}`);
    const found = await repair([
      walletOf('a', PHRASE_A, [coinOf('eth', {...A, privateKey})], {
        chain_existing_coin: {ethereum: {address, privateKey}},
      }),
    ]);
    expect(found.flatMap(({accounts}) => accounts)).toEqual([]);
  });

  it('is not overwritten in every place that has it', async () => {
    const withUnknownKey = account => ({...account, privateKey: 'unknown'});
    const first = withUnknownKey(A);
    const second = withUnknownKey(A2);
    const found = await repair([
      walletOf('a', PHRASE_A, [
        coinOf('eth', first, 'ethereum', [first, second]),
      ]),
    ]);
    expect(found.length ? keysOf(found[0]) : ['unknown']).toContain('unknown');
  });

  it('is not overwritten', async () => {
    const half = {...A, privateKey: accountAt(PHRASE_B, PATH).privateKey};
    expect(
      await repair([walletOf('a', PHRASE_A, [coinOf('eth', half)])]),
    ).toEqual([]);
  });

  describe('beside the address of another wallet', () => {
    const odd = {address: B.address, privateKey: 'unknown'};
    const keptOdd = {...odd, isCustom: true};
    const other = walletOf('b', PHRASE_B, [coinOf('eth', B)]);

    it('stays in the list of the coin', async () => {
      const coins = [
        coinOf('eth', odd, 'ethereum', undefined),
        coinOf('eth', A, 'ethereum', [A, odd]),
      ];
      for (const coin of coins) {
        const [{clientId, accounts}, ...others] = await repair([
          walletOf('a', PHRASE_A, [coin]),
          other,
        ]);
        expect(others).toEqual([]);
        expect(clientId).toBe('a');
        expect(accounts).toMatchObject([
          {privateKey: A.privateKey, deriveAddresses: [A, keptOdd]},
        ]);
      }
    });

    it('stays when two wallets have it and neither is the owner', async () => {
      const found = await repair([
        walletOf('a', PHRASE_A, [coinOf('eth', odd)]),
        keyWalletOf('key', A, [coinOf('eth', odd)]),
        other,
      ]);
      expect(found.flatMap(keysOf)).toContain('unknown');
    });

    it('stays in the record', async () => {
      const found = await repair([
        walletOf('a', PHRASE_A, [coinOf('eth', A)], {
          chain_existing_coin: {ethereum: odd},
        }),
        other,
      ]);
      expect(found).toEqual([]);
    });

    // Android writes keys in capitals, iPhones without the 0x.
    it('goes when it is the key of the owner, written in another way', async () => {
      const hex = B.privateKey.slice(2);
      for (const privateKey of [hex, hex.toUpperCase()]) {
        const stored = coinOf('eth', {address: B.address, privateKey});
        const [{accounts, hasStranger}] = await repair([
          walletOf('a', PHRASE_A, [stored]),
          walletOf('b', PHRASE_B, [stored]),
        ]);
        expect(accounts[0].deriveAddresses).toEqual([A]);
        expect(hasStranger).toBe(false);
      }
    });

    it('goes when the wallet itself leads to it', async () => {
      const [{accounts}] = await repair([
        walletOf('a', PHRASE_A, [
          coinOf('eth', {...B, privateKey: A.privateKey}),
        ]),
        other,
      ]);
      expect(accounts[0].deriveAddresses).toEqual([A]);
    });
  });
});
