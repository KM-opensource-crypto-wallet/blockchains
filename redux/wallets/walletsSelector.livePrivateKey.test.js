import {
  selectLivePrivateKey,
  selectWalletConnectData,
  selectWalletConnectSessionChains,
  selectWalletConnectSignerCoins,
  selectWalletConnectSignerName,
} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSelector';

const HEX = i => `0x${String(i).padStart(2, '0').repeat(32)}`;

const state = {
  wallets: {
    currentWalletClientId: 'w2',
    allWallets: [
      {
        clientId: 'w1',
        coins: [
          {
            chain_name: 'ethereum',
            symbol: 'ETH',
            address: '0xAAA',
            privateKey: HEX(1),
            deriveAddresses: [
              {
                address: '0xAAA',
                derivePath: "m/44'/60'/0'/0/0",
                privateKey: HEX(1),
              },
              {
                address: '0xBBB',
                derivePath: "m/44'/60'/0'/1/0",
                privateKey: HEX(2),
              },
            ],
          },
        ],
        chain_existing_coin: {tron: {address: 'TTT', privateKey: HEX(5)}},
      },
      {
        clientId: 'w2',
        chain_existing_coin: {
          hedera: {address: '0xEVM', accountId: '0.0.777', privateKey: HEX(6)},
        },
        coins: [
          {
            chain_name: 'hedera',
            symbol: 'HBAR',
            address: '0xEVM',
            accountId: '0.0.777',
            privateKey: HEX(6),
          },
          {
            chain_name: 'ethereum',
            symbol: 'ETH',
            address: '0xCCC',
            privateKey: HEX(3),
          },
          // Stripped at rest and not yet hydrated: no key.
          {chain_name: 'bitcoin', symbol: 'BTC', address: 'bc1q'},
        ],
      },
    ],
  },
};

describe('selectLivePrivateKey', () => {
  it('matches the coin address case-insensitively', () => {
    expect(
      selectLivePrivateKey(state, {chain_name: 'Ethereum', address: '0xaaa'}),
    ).toBe(HEX(1));
  });

  it('falls back to derive addresses', () => {
    expect(
      selectLivePrivateKey(state, {chain_name: 'ethereum', address: '0xbbb'}),
    ).toBe(HEX(2));
  });

  it('prefers the current wallet, then searches the others', () => {
    expect(
      selectLivePrivateKey(state, {chain_name: 'ethereum', address: '0xCCC'}),
    ).toBe(HEX(3));
    expect(
      selectLivePrivateKey(state, {
        chain_name: 'ethereum',
        address: '0xAAA',
        clientId: 'w1',
      }),
    ).toBe(HEX(1));
  });

  it('uses chain_existing_coin when no coin carries the address', () => {
    expect(
      selectLivePrivateKey(state, {chain_name: 'tron', address: 'ttt'}),
    ).toBe(HEX(5));
  });

  it('returns undefined when the coin has no key or nothing matches', () => {
    expect(
      selectLivePrivateKey(state, {chain_name: 'bitcoin', address: 'bc1q'}),
    ).toBeUndefined();
    expect(
      selectLivePrivateKey(state, {chain_name: 'solana', address: 'x'}),
    ).toBeUndefined();
    expect(
      selectLivePrivateKey({wallets: {}}, {chain_name: 'x', address: 'y'}),
    ).toBeUndefined();
  });

  it('matches a Hedera session by ledger account id (walletData.address holds 0.0.N)', () => {
    expect(
      selectLivePrivateKey(state, {chain_name: 'hedera', address: '0.0.777'}),
    ).toBe(HEX(6));
    // The EVM-relay form of the same coin still resolves by address.
    expect(
      selectLivePrivateKey(state, {chain_name: 'hedera', address: '0xevm'}),
    ).toBe(HEX(6));
    expect(
      selectLivePrivateKey(state, {chain_name: 'hedera', address: '0.0.778'}),
    ).toBeUndefined();
  });
});

// A WalletConnect request is signed by the wallet its session belongs to,
// whichever wallet is open; the request screen names that wallet.
describe('selectWalletConnectSignerName', () => {
  const sessions = {
    wallets: {
      currentWalletClientId: 'w2',
      allWallets: [
        {
          clientId: 'w1',
          walletName: 'Savings',
          walletData: {'pairing-1': [{key: 'eip155:1'}]},
        },
        {clientId: 'w2', walletName: 'Main Wallet', walletData: {}},
        {clientId: 'w3', walletName: 'No sessions'},
      ],
    },
  };

  it('names the wallet that holds the session, not the open wallet', () => {
    expect(selectWalletConnectSignerName('pairing-1')(sessions)).toBe(
      'Savings',
    );
  });

  it('returns null for a session no wallet holds, or no session id', () => {
    expect(selectWalletConnectSignerName('other')(sessions)).toBeNull();
    expect(selectWalletConnectSignerName('')(sessions)).toBeNull();
    expect(selectWalletConnectSignerName('toString')(sessions)).toBeNull();
    expect(selectWalletConnectSignerName('pairing-1')({})).toBeNull();
  });
});

// The request screen reads token names, decimals and balances from the
// coins of the wallet that signs, not the wallet open on screen.
describe('selectWalletConnectSignerCoins', () => {
  const savingsCoins = [{chain_name: 'ethereum', symbol: 'USDT'}];
  const sessions = {
    wallets: {
      currentWalletClientId: 'w2',
      allWallets: [
        {
          clientId: 'w1',
          coins: savingsCoins,
          walletData: {'pairing-1': [{key: 'eip155:1'}]},
        },
        {clientId: 'w2', coins: [{symbol: 'ETH'}], walletData: {}},
        {clientId: 'w3', walletData: {'pairing-3': []}},
      ],
    },
  };

  it('returns the coins of the wallet that holds the session, unchanged', () => {
    expect(selectWalletConnectSignerCoins('pairing-1')(sessions)).toBe(
      savingsCoins,
    );
  });

  it('returns the same empty list when there is nothing to show', () => {
    const empty = selectWalletConnectSignerCoins('other')(sessions);
    expect(empty).toEqual([]);
    expect(selectWalletConnectSignerCoins('pairing-3')(sessions)).toBe(empty);
    expect(selectWalletConnectSignerCoins('')(sessions)).toBe(empty);
    expect(selectWalletConnectSignerCoins('toString')(sessions)).toBe(empty);
    expect(selectWalletConnectSignerCoins('pairing-1')({})).toBe(empty);
  });
});

// Installs from before one session per pairing: two wallets can hold the same
// pairing. The screen's name, coins and chain data, and the key that signs,
// all come from one wallet: the last holder, whose data the merged
// selectWalletConnectData keeps.
describe('a pairing held by two wallets', () => {
  const firstChains = [{key: 'eip155:1', address: '0xA'}];
  const lastChains = [{key: 'eip155:1', address: '0xB'}];
  const twoHolders = {
    wallets: {
      currentWalletClientId: 'a',
      allWallets: [
        {
          clientId: 'a',
          walletName: 'First',
          coins: [{symbol: 'A'}],
          walletData: {'pairing-1': firstChains},
        },
        {
          clientId: 'b',
          walletName: 'Last',
          coins: [{symbol: 'B'}],
          walletData: {'pairing-1': lastChains},
        },
      ],
    },
  };

  it('names and lists the wallet whose chain data is used', () => {
    expect(selectWalletConnectData(twoHolders)['pairing-1']).toBe(lastChains);
    expect(selectWalletConnectSessionChains('pairing-1')(twoHolders)).toBe(
      lastChains,
    );
    expect(selectWalletConnectSignerName('pairing-1')(twoHolders)).toBe('Last');
    expect(selectWalletConnectSignerCoins('pairing-1')(twoHolders)).toBe(
      twoHolders.wallets.allWallets[1].coins,
    );
  });

  it('has no chain data for a session no wallet holds', () => {
    expect(
      selectWalletConnectSessionChains('other')(twoHolders),
    ).toBeUndefined();
    expect(selectWalletConnectSessionChains('')(twoHolders)).toBeUndefined();
  });
});
