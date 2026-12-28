/**
 * A phrase or key typed on an import page goes with all other keys.
 *
 *   npx jest dok-wallet-blockchain-networks/redux/extraData
 */
import {
  extraDataSlice,
  setChainName,
  setPhrase,
  setPrivateKey,
  setWcUri,
} from 'dok-wallet-blockchain-networks/redux/extraData/extraDataSlice';

const typed = [
  setPhrase('abandon about'),
  setPrivateKey('5K'),
  setChainName('bitcoin'),
  setWcUri('wc:1'),
].reduce(extraDataSlice.reducer, undefined);

it.each(['wallets/clearWalletSecrets', 'wallets/resetWallet'])(
  'forgets what was typed at %s',
  type => {
    expect(extraDataSlice.reducer(typed, {type})).toMatchObject({
      phrase: '',
      privateKey: null,
      chain_name: null,
      wcUri: 'wc:1',
    });
  },
);

it('keeps it through everything else', () => {
  expect(
    extraDataSlice.reducer(typed, {type: 'wallets/refreshCoins/fulfilled'}),
  ).toBe(typed);
});
