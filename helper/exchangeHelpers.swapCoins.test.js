import {
  buildExchangePairKey,
  buildSwapCoinOptions,
  getSwapCoinDetails,
} from 'dok-wallet-blockchain-networks/helper/exchangeHelpers';

const REAL = '0xdAC17F958D2ee523a2206206994597C13D831ec7';
const FAKE = '0x9999999999999999999999999999999999999999';
const coin = extra => ({
  _id: 'eth',
  name: 'Ethereum',
  symbol: 'ETH',
  chain_name: 'ethereum',
  chain_display_name: 'Ethereum',
  type: 'coin',
  address: '0x1111111111111111111111111111111111111111',
  isInWallet: true,
  ...extra,
});
const token = extra =>
  coin({
    _id: 'real',
    name: 'Tether USD',
    symbol: 'USDT',
    type: 'token',
    contractAddress: REAL,
    ...extra,
  });
const fake = token({_id: 'fake', name: 'Tether', contractAddress: FAKE});
const wallet = (clientId, coins) => ({
  clientId,
  walletName: `Wallet ${clientId}`,
  coins,
});
const pick = (option, allWallets, currentWalletClientId = 'a') =>
  getSwapCoinDetails({option, allWallets, currentWalletClientId});

describe('swap coin picker', () => {
  it('lists two tokens with the same symbol, each with its contract', () => {
    const options = buildSwapCoinOptions([
      wallet('a', [coin(), fake, token()]),
    ]);
    expect(options.map(item => item.options.contract_address)).toEqual([
      undefined,
      FAKE,
      REAL,
    ]);
    expect(new Set(options.map(item => item.value)).size).toBe(3);
    expect(options[0].options.contract_label).toBeUndefined();
    expect(options[1].options.contract_label).toContain('0x9999');
    expect(options[2].options.contract_label).toContain('0xdAC1');
  });

  // Both rows read "USDT" on the screen.
  it.each([
    ['a zero-width space', 'USDT\u200b'],
    ['a space at the end', 'usdt '],
    ['a no-break space', '\u00a0USDT'],
    ['wide letters', '\uff35\uff33\uff24\uff34'],
  ])('shows the contracts when a symbol differs only by %s', (_, symbol) => {
    const options = buildSwapCoinOptions([
      wallet('a', [token(), {...fake, symbol}]),
    ]);
    expect(options).toHaveLength(2);
    expect(options[0].options.contract_label).toContain('0xdAC1');
    expect(options[1].options.contract_label).toContain('0x9999');
  });

  it('lists a token of several wallets once, without a contract label', () => {
    const options = buildSwapCoinOptions([
      wallet('a', [token()]),
      wallet('b', [token({contractAddress: REAL.toLowerCase()})]),
    ]);
    expect(options).toHaveLength(1);
    expect(options[0].options.contract_label).toBeUndefined();
  });

  it('leaves out a coin that is switched off', () => {
    expect(
      buildSwapCoinOptions([wallet('a', [token({isInWallet: false})])]),
    ).toEqual([]);
    expect(buildSwapCoinOptions(undefined)).toEqual([]);
  });

  // The order of the coins in the wallet must not decide which token is sold.
  it('selects the picked token, not the first one with its symbol', () => {
    const wallets = [wallet('a', [fake, token()])];
    const [fakeOption, realOption] = buildSwapCoinOptions(wallets);
    expect(pick(realOption, wallets).selectedCoinDetails._id).toBe('real');
    expect(pick(fakeOption, wallets).selectedCoinDetails._id).toBe('fake');
  });

  it('does not take a token for the coin with the same symbol', () => {
    const fakeEth = token({_id: 'fakeEth', symbol: 'ETH'});
    const wallets = [wallet('a', [fakeEth, coin()])];
    const option = buildSwapCoinOptions(wallets).find(
      item => !item.options.contract_address,
    );
    expect(pick(option, wallets).selectedCoinDetails._id).toBe('eth');
  });

  it('skips a wallet where the coin is switched off', () => {
    const wallets = [
      wallet('a', [token({_id: 'off', isInWallet: false})]),
      wallet('b', [token({_id: 'on', address: '0x2'})]),
    ];
    const [option] = buildSwapCoinOptions(wallets);
    const details = pick(option, wallets);
    expect(details.selectedCoinDetails._id).toBe('on');
    expect(details.selectedWalletDetails.clientId).toBe('b');
    expect(details.possibleCoinDetails).toHaveLength(1);
  });

  it('prefers the current wallet and offers the others', () => {
    const wallets = [
      wallet('a', [token({_id: 'inA'})]),
      wallet('b', [token({_id: 'inB', contractAddress: REAL.toLowerCase()})]),
    ];
    const [option] = buildSwapCoinOptions(wallets);
    const details = pick(option, wallets, 'b');
    expect(details.selectedCoinDetails._id).toBe('inB');
    expect(details.possibleCoinDetails.map(item => item.label)).toEqual([
      expect.stringMatching(/^Wallet a: /),
      expect.stringMatching(/^Wallet b: /),
    ]);
  });

  it('selects nothing when no wallet has the coin any more', () => {
    const [option] = buildSwapCoinOptions([wallet('a', [token()])]);
    expect(pick(option, [wallet('a', [fake])])).toEqual({
      possibleCoinDetails: [],
      selectedCoinDetails: {},
      selectedWalletDetails: {},
    });
  });
});

describe('buildExchangePairKey', () => {
  it('differs for two tokens with the same symbol', () => {
    expect(buildExchangePairKey(token(), coin())).not.toBe(
      buildExchangePairKey(fake, coin()),
    );
  });

  it('is null for an incomplete pair', () => {
    expect(buildExchangePairKey({}, coin())).toBeNull();
    expect(buildExchangePairKey(coin(), null)).toBeNull();
  });
});
