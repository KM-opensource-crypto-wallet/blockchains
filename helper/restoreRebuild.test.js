/**
 * A wallet restored from a backup without a backup password gets every
 * address and key worked out again from its own phrase or private key.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/restoreRebuild.test.js
 */
import {CHAIN_CONFIG} from 'dok-wallet-blockchain-networks/config/config';
import {
  readBackupWallets,
  rebuildWalletFromSecret,
} from 'dok-wallet-blockchain-networks/helper/restoreRebuild';

const PHRASE = 'test test test test test test test test test test test junk';
const OTHER = '0x9999999999999999999999999999999999999999';

// Derives a predictable address per chain, like the chain code would.
const deriveCoin = jest.fn(async (phrase, coin, walletData) => {
  if (coin.chain_name === 'broken') {
    throw new Error('no such chain');
  }
  if (coin.chain_name === 'empty') {
    return {address: ''};
  }
  const source = phrase ? 'phrase' : `key:${walletData.privateKey}`;
  return {
    address: `${coin.chain_name}-${source}`,
    privateKey: `pk-${coin.chain_name}-${source}`,
    publicKey: `pub-${coin.chain_name}`,
    deriveAddresses:
      coin.chain_name === 'bitcoin'
        ? [{address: 'bc1-0', derivePath: "m/84'/0'/0'/0/0", extra: () => 1}]
        : undefined,
    getBalance: async () => 0,
    chain: {},
  };
});

const tampered = {
  clientId: 'w1',
  walletName: 'Main',
  phrase: PHRASE,
  hideSettings: {isHidden: true, secretCodeHash: 'h', secretCodeSalt: 's'},
  isImported: false,
  isBackedup: true,
  isHiddenPlaceholder: true,
  notOurs: 'value of the file',
  chain_existing_coin: {ethereum: {address: OTHER, privateKey: 'pk-other'}},
  // Connected sites: which site gets which address.
  session: {topic1: {name: 'Site'}},
  walletData: {topic1: {address: OTHER, chain_name: 'ethereum'}},
  coins: [
    {
      _id: 'eth',
      symbol: 'ETH',
      chain_name: 'ethereum',
      type: 'coin',
      isInWallet: true,
      address: OTHER,
      privateKey: 'pk-other',
    },
    {
      _id: 'btc',
      symbol: 'BTC',
      chain_name: 'bitcoin',
      type: 'coin',
      address: 'bc1-attacker',
      deriveAddresses: [{address: 'bc1-attacker', privateKey: 'pk-other'}],
    },
  ],
};

describe('rebuildWalletFromSecret', () => {
  beforeEach(() => deriveCoin.mockClear());

  it("replaces every address and key with the ones from the wallet's phrase", async () => {
    const {wallet, rebuiltCoins, skippedCoins} = await rebuildWalletFromSecret(
      tampered,
      deriveCoin,
    );
    expect(rebuiltCoins).toBe(2);
    expect(skippedCoins).toBe(0);
    const [eth, btc] = wallet.coins;
    expect(eth).toMatchObject({
      _id: 'eth',
      isInWallet: true,
      address: 'ethereum-phrase',
      privateKey: 'pk-ethereum-phrase',
    });
    expect(btc.address).toBe('bitcoin-phrase');
    expect(btc.deriveAddresses).toEqual([
      {address: 'bc1-0', derivePath: "m/84'/0'/0'/0/0"},
    ]);
    expect(JSON.stringify(wallet)).not.toContain(OTHER);
    expect(JSON.stringify(wallet)).not.toContain('pk-other');
    expect(JSON.stringify(wallet)).not.toContain('attacker');
  });

  // Its hide settings would hide the wallet behind a code of the file's author.
  it('takes only the name, the id and the phrase from the file', async () => {
    const {wallet} = await rebuildWalletFromSecret(tampered, deriveCoin);
    const {coins, ...fields} = wallet;
    expect(coins).toHaveLength(2);
    expect(fields).toEqual({
      clientId: 'w1',
      walletName: 'Main',
      phrase: PHRASE,
      isBackedup: true,
      isImported: true,
    });
  });

  it('derives without the backup address material', async () => {
    await rebuildWalletFromSecret(tampered, deriveCoin);
    for (const [phrase, coin, walletData] of deriveCoin.mock.calls) {
      expect(phrase).toBe(PHRASE);
      expect(coin.address).toBeUndefined();
      expect(coin.privateKey).toBeUndefined();
      expect(coin.deriveAddresses).toBeUndefined();
      expect(walletData.chain_existing_coin).toBeUndefined();
      expect(walletData.coins).toEqual([]);
    }
  });

  it('works out a private-key wallet again from its key', async () => {
    const {wallet} = await rebuildWalletFromSecret(
      {
        clientId: 'w2',
        privateKey: 'k1',
        address: OTHER,
        chain_name: 'ethereum',
        coins: [
          {
            _id: 'usdt',
            chain_name: 'ethereum',
            type: 'token',
            contractAddress: '0xdAC17F958D2ee523a2206206994597C13D831ec7',
            address: OTHER,
          },
          {
            _id: 'eth',
            symbol: 'ETH',
            chain_name: 'ethereum',
            type: 'coin',
            address: OTHER,
          },
        ],
      },
      deriveCoin,
    );
    // The wallet address is the one of its own coin, worked out again.
    expect(wallet.address).toBe('ethereum-key:k1');
    expect(wallet.coins[1].address).toBe('ethereum-key:k1');
    expect(deriveCoin.mock.calls[0][2].address).toBeUndefined();
    expect(deriveCoin.mock.calls[0][0]).toBeNull();
  });

  it('leaves out coins that cannot be derived and counts them', async () => {
    const {wallet, rebuiltCoins, skippedCoins} = await rebuildWalletFromSecret(
      {
        phrase: PHRASE,
        coins: [
          {_id: 'a', chain_name: 'broken', address: OTHER},
          {_id: 'b', chain_name: 'empty', address: OTHER},
          {_id: 'c', symbol: 'ETH', chain_name: 'ethereum', address: OTHER},
        ],
      },
      deriveCoin,
    );
    expect(wallet.coins.map(coin => coin._id)).toEqual(['c']);
    expect(rebuiltCoins).toBe(1);
    expect(skippedCoins).toBe(2);
  });

  // Without the coin list the network says what a coin is: an old ticker
  // (MATIC) must not cost the user the coin, a wrong one is not shown.
  it('knows the ticker of the own coin of every network', async () => {
    const coins = Object.keys(CHAIN_CONFIG).map(chain_name => ({
      _id: chain_name,
      symbol: 'WRONG',
      name: 'Wrong coin',
      icon: 'https://wrong.test/icon.png',
      type: 'coin',
      chain_name,
    }));
    const {wallet, skippedCoins} = await rebuildWalletFromSecret(
      {phrase: PHRASE, coins},
      deriveCoin,
    );
    expect(wallet.coins).toHaveLength(coins.length);
    expect(skippedCoins).toBe(0);
    expect(JSON.stringify(wallet.coins)).not.toMatch(/wrong/i);
    wallet.coins.forEach(({symbol}) => expect(symbol).toMatch(/^[A-Z]{3,5}$/));
    expect(
      wallet.coins.find(({chain_name}) => chain_name === 'polygon').symbol,
    ).toBe('POL');
  });

  // The decimals too: they turn the balance into the number on the screen.
  it('knows the decimals of the own coin of every network', async () => {
    const coins = Object.keys(CHAIN_CONFIG).map(chain_name => ({
      _id: chain_name,
      symbol: 'WRONG',
      type: 'coin',
      chain_name,
      decimal: 3,
    }));
    const {wallet} = await rebuildWalletFromSecret(
      {phrase: PHRASE, coins},
      deriveCoin,
    );
    const others = {
      tron: 6,
      solana: 9,
      bitcoin: 8,
      bitcoin_legacy: 8,
      bitcoin_segwit: 8,
      bitcoin_taproot: 8,
      bitcoin_lightning: 8,
      litecoin: 8,
      dogecoin: 8,
      bitcoin_cash: 8,
      cosmos: 6,
      polkadot: 10,
      tezos: 6,
      thorchain: 8,
      stellar: 7,
      ripple: 6,
      ton: 9,
      aptos: 8,
      hedera: 8,
      cardano: 6,
      filecoin: 18,
      zcash: 8,
    };
    expect(
      Object.fromEntries(
        wallet.coins.map(({chain_name, decimal}) => [chain_name, decimal]),
      ),
    ).toEqual(
      Object.fromEntries(
        Object.entries(CHAIN_CONFIG).map(([chain_name, {is_evm}]) => [
          chain_name,
          is_evm ? 18 : others[chain_name],
        ]),
      ),
    );
  });

  // Nobody but the user knows the decimals of a token that is not listed.
  it('keeps the decimals of a token of the user', async () => {
    const {wallet} = await rebuildWalletFromSecret(
      {
        phrase: PHRASE,
        coins: [
          {
            _id: 't',
            symbol: 'MINE',
            type: 'token',
            chain_name: 'ethereum',
            contractAddress: '0xdAC17F958D2ee523a2206206994597C13D831ec7',
            decimal: 6,
          },
        ],
      },
      deriveCoin,
    );
    expect(wallet.coins[0].decimal).toBe(6);
  });

  it('lists a token once, however its contract is written', async () => {
    const tokens = [
      ['ethereum', '0xDAC17F958D2ee523a2206206994597C13D831ec7'],
      ['ethereum', '0xdac17f958d2ee523a2206206994597c13d831ec7'],
      ['ton', 'EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs'],
      ['ton', 'UQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_p0p'],
      // Another network: letter case counts there.
      ['tron', 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'],
      ['tron', 'tr7nhqjekqxgtci8q8zy4pl8otszgjlj6t'],
    ].map(([chain_name, contractAddress], index) => ({
      _id: `t${index}`,
      symbol: 'USDT',
      type: 'token',
      chain_name,
      contractAddress,
    }));
    const own = {_id: 'e', symbol: 'ETH', type: 'coin', chain_name: 'ethereum'};
    const {wallet, skippedCoins} = await rebuildWalletFromSecret(
      {phrase: PHRASE, coins: [own, ...tokens, {...own, _id: 'e2'}]},
      deriveCoin,
    );
    expect(wallet.coins.map(({_id}) => _id)).toEqual([
      'e',
      't0',
      't2',
      't4',
      't5',
    ]);
    expect(skippedCoins).toBe(0);
  });

  it('gives no wallet for an entry without a phrase or a key', async () => {
    await expect(
      rebuildWalletFromSecret({clientId: 'w3', coins: [{}, {}]}, deriveCoin),
    ).resolves.toEqual({wallet: null, rebuiltCoins: 0, skippedCoins: 2});
    expect(deriveCoin).not.toHaveBeenCalled();
  });
});

// The restore page goes by id, so every wallet it lists needs its own.
describe('readBackupWallets', () => {
  const A = {clientId: 'x', walletName: 'A', phrase: 'a'};
  const B = {clientId: 'x', walletName: 'B', phrase: 'b'};
  const read = (wallets, existing) => {
    let count = 0;
    return readBackupWallets(wallets, existing, () => `new${++count}`);
  };
  const idsOf = (wallets, existing) =>
    read(wallets, existing).map(
      ({walletName, clientId}) => `${walletName}:${clientId}`,
    );
  const C = {clientId: 'c', walletName: 'C', phrase: 'c'};

  it('leaves wallets with their own ids as they are', () => {
    expect(read([A, C], [{...C, phrase: undefined}])).toEqual([A, C]);
    expect(read([], [])).toEqual([]);
    expect(read(undefined, undefined)).toEqual([]);
  });

  it.each([
    ['none of them is here', [], ['A:x', 'B:new1']],
    ['the first is here', [A], ['A:x', 'B:new1']],
    ['the second is here, with the id', [B], ['A:new1', 'B:x']],
    ['both are here', [A, {...B, clientId: 'y'}], ['A:x', 'B:y']],
    ['the first was deleted', [{...B, clientId: 'y'}], ['A:x', 'B:y']],
    // Its phrase is not in memory: offered again, never held back.
    [
      'the one with the id is hidden',
      [{clientId: 'x', hideSettings: {isHidden: true}}],
      ['A:new1', 'B:new2'],
    ],
  ])('two with one id, when %s', (_name, existing, expected) => {
    expect(idsOf([A, B], existing)).toEqual(expected);
  });

  // The page tells by the id which wallets are already here.
  it('gives the id of a wallet that is here to no other one', () => {
    const own = {...C, clientId: 'x', walletName: 'A', phrase: 'a'};
    const known = [{...B, clientId: 'x'}];
    expect(idsOf([own], known)).toEqual(['A:new1']);
    expect(
      idsOf([own, {...B, clientId: 's'}, {...C, clientId: 's'}], known),
    ).toEqual(['A:new1', 'B:x', 'C:s']);
    // Which wallet a hidden one is cannot be told: the id counts.
    expect(idsOf([own], [{clientId: 'x'}])).toEqual(['A:x']);
  });

  it('gives one without an id its own, or the one it has here', () => {
    const wallets = ['a', 'b'].map(phrase => ({walletName: phrase, phrase}));
    expect(idsOf(wallets, [{...B, clientId: 'y'}])).toEqual(['a:new1', 'b:y']);
  });

  it('knows a wallet with a private key by key and network', () => {
    const key = {clientId: 'x', privateKey: 'k', chain_name: 'ethereum'};
    const wallets = [{...key, walletName: 'E'}, {...A}];
    expect(idsOf(wallets, [{...key, clientId: 'y'}])).toEqual(['E:y', 'A:x']);
    expect(
      idsOf(wallets, [{...key, clientId: 'y', chain_name: 'tron'}]),
    ).toEqual(['E:x', 'A:new1']);
  });

  it('a backup made after such a restore lists the wallet once', () => {
    // The file keeps the old entry, and gets the wallet under its new id.
    const eth = {chain_name: 'ethereum', type: 'coin'};
    const btc = {chain_name: 'bitcoin', type: 'coin'};
    const [, second, ...rest] = read([
      A,
      {...B, coins: [eth]},
      {...B, clientId: 'y', coins: [btc]},
    ]);
    expect(second).toEqual({...B, clientId: 'y', coins: [eth, btc]});
    expect(rest).toEqual([]);
  });

  // A file that somebody changed, or an old one: the rest still comes back.
  it('joins copies with empty entries in their lists', () => {
    const copy = (...deriveAddresses) => ({
      ...A,
      coins: [null, {chain_name: 'ethereum', type: 'coin', deriveAddresses}],
    });
    const [joined, ...rest] = read([
      copy(null, {address: 'a'}),
      copy(null, {address: 'b'}, 'c'),
    ]);
    expect(rest).toEqual([]);
    expect(joined.coins[1].deriveAddresses).toEqual([
      {address: 'a'},
      {address: 'b'},
    ]);
  });
});
