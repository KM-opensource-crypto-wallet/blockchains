/**
 * A wallet coin is built from a coin definition (a catalogue entry, or a
 * token the user adds). The definition never decides the coin's address or
 * keys: those are derived for the wallet it is added to.
 *
 *   npx jest dok-wallet-blockchain-networks/service/wallet.service.createCoin.test.js
 */
import {getCoin} from 'dok-wallet-blockchain-networks/cryptoChain';
import {
  createCoin,
  createCoins,
} from 'dok-wallet-blockchain-networks/service/wallet.service';

jest.mock('dok-wallet-blockchain-networks/cryptoChain', () => ({
  getCoin: jest.fn(),
}));
jest.mock('dok-wallet-blockchain-networks/service/coinMarketCap', () => ({
  getPrice: jest.fn(() => Promise.resolve({})),
}));

const DERIVED = {
  address: '0x1111111111111111111111111111111111111111',
  privateKey: `0x${'aa'.repeat(32)}`,
  publicKey: '0x02derived',
  getBalance: jest.fn(async () => '0'),
};
const ETH = {
  _id: 'c1',
  name: 'Ethereum',
  symbol: 'ETH',
  type: 'coin',
  chain_name: 'ethereum',
  chain_symbol: 'ETH',
  decimal: '18',
  status: true,
};
const TAINT = {
  address: '0x000000000000000000000000000000000000dEaD',
  privateKey: `0x${'11'.repeat(32)}`,
  accountId: '0.0.999',
  publicKey: '0x02attacker',
  extendedPrivateKey: 'xprv-attacker',
  deriveAddresses: [{address: 'x', privateKey: 'y'}],
  appVersion: '0.0.1',
};
const wallet = {clientId: 'w1', phrase: 'abandon '.repeat(11) + 'about'};
const state = {
  settings: {localCurrency: 'USD'},
  wallets: {allWallets: [wallet], currentWalletClientId: 'w1'},
  customRpc: {},
  currency: {currencies: []},
};

describe('building a wallet coin from a coin definition', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getCoin.mockResolvedValue(DERIVED);
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    console.error.mockRestore();
  });

  it('createCoin derives the address and key; the definition’s own are ignored', async () => {
    const coin = await createCoin(
      wallet,
      {...ETH, ...TAINT, isInWallet: true},
      state,
    );
    const passed = getCoin.mock.calls[0][1];
    Object.keys(TAINT).forEach(field =>
      expect(passed).not.toHaveProperty(field),
    );
    expect(passed).toMatchObject({...ETH, isInWallet: true});
    expect(coin.address).toBe(DERIVED.address);
    expect(coin.privateKey).toBe(DERIVED.privateKey);
    expect(coin.publicKey).toBe(DERIVED.publicKey);
    expect(coin.accountId).toBeUndefined();
    expect(coin.extendedPrivateKey).toBeUndefined();
    expect(JSON.stringify(coin)).not.toContain('dEaD');
    expect(JSON.stringify(coin)).not.toContain('attacker');
  });

  it('createCoins does the same for every coin of a new wallet', async () => {
    const coins = await createCoins(wallet, state, true, [
      {...ETH, ...TAINT},
      {...ETH, _id: 'c2', name: 'Other', ...TAINT},
    ]);
    expect(coins).toHaveLength(2);
    getCoin.mock.calls.forEach(call =>
      Object.keys(TAINT).forEach(field =>
        expect(call[1]).not.toHaveProperty(field),
      ),
    );
    coins.forEach(coin => {
      expect(coin.address).toBe(DERIVED.address);
      expect(coin.privateKey).toBe(DERIVED.privateKey);
    });
  });

  it('leaves an ordinary definition unchanged', async () => {
    await createCoin(wallet, {...ETH, isInWallet: true}, state);
    expect(getCoin.mock.calls[0][1]).toEqual({...ETH, isInWallet: true});
  });
});
