import {
  buildExchangePairKey,
  buildSwapCoinOptions,
  getCoinToSell,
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
    ['a Cyrillic letter', 'USD\u0422'],
    ['a small Cyrillic letter', 'usd\u0442'],
    ['a Greek letter', 'USD\u03a4'],
    ['the letter of the Tether sign', 'USD\u20ae'],
  ])('shows the contracts when a symbol differs only by %s', (_, symbol) => {
    const options = buildSwapCoinOptions([
      wallet('a', [token(), {...fake, symbol}]),
    ]);
    expect(options).toHaveLength(2);
    expect(options[0].options.contract_label).toContain('0xdAC1');
    expect(options[1].options.contract_label).toContain('0x9999');
  });

  // Other letters can look alike too: that row at least shows its contract.
  it('shows the contract of any symbol with unusual letters', () => {
    const [option] = buildSwapCoinOptions([
      wallet('a', [{...fake, symbol: 'USD\u13a2'}]),
    ]);
    expect(option.options.contract_label).toContain('0x9999');
  });

  it('keeps coins of different letters apart', () => {
    const options = buildSwapCoinOptions([
      wallet('a', [token(), token({contractAddress: FAKE, symbol: 'USDC'})]),
    ]);
    expect(options.map(item => item.options.contract_label)).toEqual([
      undefined,
      undefined,
    ]);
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

  // Turning the swap around names the coin by its address only.
  it.each([
    ['the open wallet of two with the same address', '0x2', 'b'],
    ['the wallet that has the address', '0x1', 'a'],
  ])('keeps %s', (_, address, wanted) => {
    const wallets = [
      wallet('a', [token({address: '0x2'})]),
      wallet('b', [token({address: '0x2'})]),
    ];
    if (wanted === 'a') {
      wallets[0].coins[0].address = '0x1';
    }
    const [option] = buildSwapCoinOptions(wallets);
    const details = getSwapCoinDetails({
      option,
      allWallets: wallets,
      currentWalletClientId: 'b',
      chosen: {address},
    });
    expect(details.selectedWalletDetails.clientId).toBe(wanted);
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

describe('getCoinToSell', () => {
  const sold = ({contractAddress, symbol, chain_name}) => ({
    options: {contractAddress, symbol, chain_name},
  });

  it('is the picked token, never another one with its symbol', () => {
    const open = wallet('a', [fake, token(), coin()]);
    expect(getCoinToSell(sold(token()), open)).toEqual(token());
    expect(getCoinToSell(sold(fake), open)).toEqual(fake);
    expect(getCoinToSell(sold(coin()), open)).toEqual(coin());
  });

  it('is nothing when the wallet does not have it switched on', () => {
    const off = wallet('a', [fake, token({isInWallet: false})]);
    expect(getCoinToSell(sold(token()), off)).toBeUndefined();
    expect(getCoinToSell(sold(token()), undefined)).toBeUndefined();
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

// Coming back to the swap screen, or turning the swap around, put the open
// wallet in place of the one the user had picked.
describe('the wallet picked before', () => {
  const [option] = buildSwapCoinOptions([wallet('a', [coin()])]);
  const inB = coin({address: '0x2222222222222222222222222222222222222222'});
  const wallets = [wallet('a', [coin()]), wallet('b', [inB])];
  const pickWith = (chosen, allWallets = wallets) =>
    getSwapCoinDetails({
      option,
      allWallets,
      currentWalletClientId: 'a',
      chosen,
    }).selectedWalletDetails.clientId;

  it('stays picked, by wallet or by address', () => {
    expect(pickWith({walletClientId: 'b'})).toBe('b');
    expect(pickWith({address: inB.address})).toBe('b');
  });

  it.each([
    ['nothing was picked', undefined, wallets],
    ['nothing is known of it', {}, wallets],
    [
      'the coin was switched off there',
      {walletClientId: 'b'},
      [wallets[0], wallet('b', [{...inB, isInWallet: false}])],
    ],
    ['the wallet is gone', {walletClientId: 'b'}, [wallets[0]]],
  ])('is the open wallet when %s', (_, chosen, allWallets) => {
    expect(pickWith(chosen, allWallets)).toBe('a');
  });
});
