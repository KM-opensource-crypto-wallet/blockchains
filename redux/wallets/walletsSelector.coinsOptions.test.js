import {getLinkContractQuery} from 'dok-wallet-blockchain-networks/helper/paymentLinkFields';
import {
  getCoinsOptions,
  getPaymentLinkCoinsOptions,
} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSelector';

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

// Anyone can make a token with the symbol of another one.
it('lists two tokens with one symbol for a payment link, each with its contract', () => {
  const coins = [
    coin('USDT', {_id: '1', contractAddress: '0x11'}),
    coin('USDT', {_id: '2', contractAddress: '0x22'}),
  ];
  const list = getPaymentLinkCoinsOptions({
    wallets: {
      currentWalletClientId: 'a',
      allWallets: [{clientId: 'a', walletName: 'Main', coins}],
    },
  });
  expect(list.map(({options}) => getLinkContractQuery(options))).toEqual([
    '&contract=0x11',
    '&contract=0x22',
  ]);
  expect(new Set(list.map(({value}) => value)).size).toBe(2);
});
