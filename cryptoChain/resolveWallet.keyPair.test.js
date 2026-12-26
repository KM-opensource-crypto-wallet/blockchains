import {ethers} from 'ethers';
import {logger} from 'services/logger';
import {createWalletForChain} from 'dok-wallet-blockchain-networks/cryptoChain';
import {createWallet} from 'myWallet/wallet.service';
import {APP_VERSION} from 'utils/common';

// The EVM chain implementation is irrelevant here: only the wallet resolved
// from the coin is under test.
jest.mock('dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain', () => ({
  EVMChain: () => ({}),
}));
jest.mock('myWallet/wallet.service', () => ({createWallet: jest.fn()}));
jest.mock('services/logger', () => ({
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

const KEY_A = `0x${'11'.repeat(32)}`;
const KEY_B = `0x${'22'.repeat(32)}`;
const ADDRESS_A = ethers.computeAddress(KEY_A);
const ADDRESS_B = ethers.computeAddress(KEY_B);

const arbitrumCoin = overrides => ({
  _id: 'arb-eth',
  chain_name: 'arbitrum',
  symbol: 'ETH',
  type: 'coin',
  deriveAddresses: [
    {address: ADDRESS_A, privateKey: KEY_A, derivePath: "m/44'/60'/0'/0/0"},
    {address: ADDRESS_B, privateKey: KEY_B, derivePath: "m/44'/60'/0'/0/1"},
  ],
  ...overrides,
});

describe('resolveWallet key/address pairing', () => {
  beforeEach(() => {
    logger.warn.mockClear();
  });

  it('signs with the key of the selected address when the stored key is for another one', async () => {
    const {wallet} = await createWalletForChain(
      null,
      arbitrumCoin({address: ADDRESS_B, privateKey: KEY_A}),
      {},
    );
    expect(wallet.address).toBe(ADDRESS_B);
    expect(wallet.privateKey).toBe(KEY_B);
    expect(new ethers.Wallet(wallet.privateKey).address).toBe(wallet.address);
  });

  it('reports a repaired coin once per session, without addresses', async () => {
    const coin = arbitrumCoin({
      symbol: 'USDC',
      type: 'token',
      address: ADDRESS_B,
      privateKey: KEY_A,
    });
    await createWalletForChain(null, coin, {});
    await createWalletForChain(null, coin, {});
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith('coin.key_pair_repaired', {
      chain: 'arbitrum',
      symbol: 'USDC',
      is_token: true,
    });
  });

  it('leaves a consistent coin alone and logs nothing', async () => {
    const {wallet} = await createWalletForChain(
      null,
      arbitrumCoin({symbol: 'DAI', address: ADDRESS_A, privateKey: KEY_A}),
      {},
    );
    expect(wallet.privateKey).toBe(KEY_A);
    expect(logger.warn).not.toHaveBeenCalled();
  });
});

// A Bitcoin wallet is made again after every app update (a newer version can
// find more addresses). That must not change the address the user has chosen.
describe('a Bitcoin wallet after an app update', () => {
  const account = (name, index, extra) => ({
    address: `bc1q${name}`,
    privateKey: `key of ${name}`,
    derivePath: `m/84'/0'/0'/0/${index}`,
    ...extra,
  });
  const FIRST = account('first', 0);
  const THIRD = account('third', 2);
  const bitcoinCoin = overrides => ({
    _id: 'btc',
    type: 'coin',
    chain_name: 'bitcoin',
    symbol: 'BTC',
    ...THIRD,
    deriveAddresses: [FIRST, THIRD],
    appVersion: '0.0.1',
    ...overrides,
  });
  const resolve = async coin =>
    (await createWalletForChain('phrase', coin, {phrase: 'phrase'})).wallet;

  beforeEach(() => {
    createWallet.mockReset();
    createWallet.mockResolvedValue({
      address: FIRST.address,
      privateKey: FIRST.privateKey,
      deriveAddresses: [FIRST, account('second', 1), THIRD],
    });
  });

  it('keeps the chosen address with its key', async () => {
    const wallet = await resolve(bitcoinCoin());
    expect(createWallet).toHaveBeenCalledTimes(1);
    expect(wallet).toMatchObject({
      address: 'bc1qthird',
      privateKey: 'key of third',
      isNew: true,
    });
    expect(wallet.deriveAddresses).toHaveLength(3);
  });

  it('keeps an address the user added, which is only in the old list', async () => {
    const own = account('own', 0, {
      derivePath: "m/84'/0'/7'/0/0",
      isCustom: true,
    });
    const wallet = await resolve(
      bitcoinCoin({
        address: own.address,
        privateKey: own.privateKey,
        deriveAddresses: [FIRST, own],
      }),
    );
    expect(wallet).toMatchObject({
      address: 'bc1qown',
      privateKey: 'key of own',
    });
  });

  it.each([
    ['is in no list', {address: 'bc1qother', deriveAddresses: [FIRST]}],
    [
      'has no key',
      {
        address: 'bc1qwatch',
        deriveAddresses: [FIRST, {address: 'bc1qwatch'}],
      },
    ],
    [
      'is of another kind',
      {address: '3old', deriveAddresses: [FIRST, {...THIRD, address: '3old'}]},
    ],
    ['is missing', {address: undefined}],
  ])('takes the first one when the old one %s', async (_name, coin) => {
    const wallet = await resolve(bitcoinCoin(coin));
    expect(wallet).toMatchObject({
      address: 'bc1qfirst',
      privateKey: 'key of first',
    });
  });

  it('uses the stored one as it is within one version', async () => {
    const wallet = await resolve(bitcoinCoin({appVersion: APP_VERSION}));
    expect(createWallet).not.toHaveBeenCalled();
    expect(wallet.address).toBe('bc1qthird');
  });
});
