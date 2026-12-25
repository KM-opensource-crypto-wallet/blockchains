import {getCoinsOptions} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSelector';

const coin = (symbol, extra) => ({
  _id: symbol,
  name: symbol,
  symbol,
  chain_name: 'ethereum',
  type: 'token',
  isInWallet: true,
  ...extra,
});
const stateWith = hideSettings => ({
  wallets: {
    currentWalletClientId: 'a',
    allWallets: [
      {clientId: 'a', walletName: 'Main', coins: [coin('ETH')]},
      {
        clientId: 'b',
        walletName: 'Savings',
        coins: [coin('ETH'), coin('XYZ')],
        hideSettings,
      },
    ],
  },
});
const symbolsOf = state =>
  getCoinsOptions(state).map(item => item.options.symbol);

describe('getCoinsOptions', () => {
  it('lists the coins of every wallet the user can see', () => {
    expect(symbolsOf(stateWith(undefined))).toEqual(['ETH', 'XYZ']);
  });

  it('does not list a coin that only a hidden wallet has', () => {
    expect(symbolsOf(stateWith({isHidden: true}))).toEqual(['ETH']);
  });
});
