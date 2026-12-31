/**
 * Which wallet and which account a payment comes from.
 *
 *   npx jest dok-wallet-blockchain-networks/redux/wallets/payingWallet.test.js
 */
import {ethers} from 'ethers';
import {
  BATCH_ACCOUNT_MISSING_MESSAGE,
  findBatchPayer,
  findPayingWallet,
  getBalanceForNativeCoin,
  PAYING_WALLET_MISSING_MESSAGE,
  requirePayingWallet,
  selectNativeBalance,
} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSelector';

const KEY_1 = `0x${'11'.repeat(32)}`;
const KEY_2 = `0x${'22'.repeat(32)}`;
const ONE = ethers.computeAddress(KEY_1);
const TWO = ethers.computeAddress(KEY_2);

const eth = extra => ({
  _id: 'eth',
  type: 'coin',
  chain_name: 'ethereum',
  symbol: 'ETH',
  chain_symbol: 'ETH',
  address: ONE,
  isInWallet: true,
  totalAmount: '5',
  ...extra,
});
const wallet = (clientId, coins, extra) => ({
  clientId,
  walletName: clientId,
  coins,
  ...extra,
});
const stateOf = (allWallets, currentCoin) => ({
  wallets: {allWallets, currentWalletClientId: allWallets[0]?.clientId},
  currentTransfer: {transferData: {currentCoin}},
});

const open = wallet('open', [eth()]);
const other = wallet('other', [eth({address: TWO, totalAmount: '0.2'})]);
const hidden = {...other, hideSettings: {isHidden: true}};

describe('findPayingWallet', () => {
  it.each([
    ['the open wallet when it holds the coin', open.coins[0], null, 'open'],
    ['the wallet that holds the coin', other.coins[0], null, 'other'],
    ['the wallet the payment names', eth(), {clientId: 'other'}, 'other'],
    ['the open wallet without a coin', undefined, null, 'open'],
  ])('is %s', (_, coin, named, clientId) => {
    expect(findPayingWallet(stateOf([open, other]), coin, named).clientId).toBe(
      clientId,
    );
  });

  it('is a revealed wallet', () => {
    const revealed = {...other, hideSettings: {isHidden: false}};
    expect(
      findPayingWallet(stateOf([open, revealed]), other.coins[0]).clientId,
    ).toBe('other');
  });

  // The open wallet would sign and pay in its place.
  it.each([
    ['that holds the coin', null],
    ['that is named', {clientId: 'other'}],
  ])('refuses a hidden wallet %s', (_, named) => {
    expect(() =>
      findPayingWallet(stateOf([open, hidden]), other.coins[0], named),
    ).toThrow(PAYING_WALLET_MISSING_MESSAGE);
  });
});

// Signed by the open wallet, a payment would come from another account.
describe('requirePayingWallet', () => {
  it.each([
    ['that held the coin', null],
    ['that is named', {clientId: 'other', coins: other.coins}],
  ])('refuses a deleted wallet %s', (_, named) => {
    const pay = wallets => () =>
      requirePayingWallet(stateOf(wallets), other.coins[0], named);
    expect(pay([open, other])().clientId).toBe('other');
    expect(pay([open])).toThrow(PAYING_WALLET_MISSING_MESSAGE);
    expect(pay([open, hidden])).toThrow(PAYING_WALLET_MISSING_MESSAGE);
  });

  it('finds the wallet when another address of the coin was picked since', () => {
    const moved = wallet('moved', [
      eth({address: '0xnew', deriveAddresses: [{address: TWO}]}),
    ]);
    expect(
      requirePayingWallet(stateOf([open, moved]), other.coins[0]).clientId,
    ).toBe('moved');
  });
});

describe('findBatchPayer', () => {
  const twoAccounts = eth({
    privateKey: KEY_1,
    deriveAddresses: [
      {address: ONE, privateKey: KEY_1},
      {address: TWO, privateKey: KEY_2},
    ],
  });
  const token = {
    _id: 'usdt',
    type: 'token',
    chain_name: 'ethereum',
    symbol: 'USDT',
    address: TWO,
  };

  // After a restart no payment of a batch has a key: account 1 paid then.
  it.each([
    ['a coin', eth({address: TWO})],
    ['a token', token],
  ])('takes the key of the account of the batch for %s', (_, coinInfo) => {
    const state = stateOf([open, wallet('w', [twoAccounts])]);
    const payer = findBatchPayer(state, {coinInfo, wallet_id: 'w'});
    expect(payer.wallet.clientId).toBe('w');
    expect(payer.coin).toEqual({...coinInfo, privateKey: KEY_2});
  });

  it('refuses when the account is not in the wallet any more', () => {
    const state = stateOf([wallet('w', [eth({privateKey: KEY_1})])]);
    expect(() =>
      findBatchPayer(state, {coinInfo: eth({address: TWO}), wallet_id: 'w'}),
    ).toThrow(BATCH_ACCOUNT_MISSING_MESSAGE);
  });
});

describe('the balance that pays the network fee', () => {
  const token = extra => ({
    ...eth(),
    _id: 'usdt',
    type: 'token',
    symbol: 'USDT',
    ...extra,
  });
  const payer = wallet('payer', [
    eth({address: TWO, totalAmount: '0.2'}),
    token({address: TWO, totalAmount: '100'}),
  ]);

  it('is the one of the wallet that pays, not of the open one', () => {
    const state = stateOf([open, payer], payer.coins[1]);
    expect(getBalanceForNativeCoin(state)).toBe('0.2');
    expect(
      selectNativeBalance({
        chainName: 'ethereum',
        chainSymbol: 'ETH',
        walletClientId: 'payer',
      })(state),
    ).toBe('0.2');
  });

  it('is the one of the open wallet when no wallet is named', () => {
    const state = stateOf([open, payer], open.coins[0]);
    expect(getBalanceForNativeCoin(state)).toBe('5');
    expect(
      selectNativeBalance({chainName: 'ethereum', chainSymbol: 'ETH'})(state),
    ).toBe('5');
  });

  // A selector runs while the screen draws: it must not throw there.
  it('does not throw for a wallet that was hidden meanwhile', () => {
    const state = stateOf(
      [open, {...payer, hideSettings: {isHidden: true}}],
      payer.coins[1],
    );
    expect(() => getBalanceForNativeCoin(state)).not.toThrow();
  });
});
