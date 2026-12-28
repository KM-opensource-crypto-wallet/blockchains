import {
  BACKUP_LIST_CHANGED_MESSAGE,
  keepListedIds,
  pickWalletsForBackup,
} from 'dok-wallet-blockchain-networks/helper/backupSelection';

const phrase = clientId => ({clientId, walletName: clientId, phrase: 'a b c'});
const wallets = [
  phrase('w1'),
  phrase('w2'),
  {clientId: 'w3', walletName: 'From a key', privateKey: '0x01'},
];

describe('pickWalletsForBackup', () => {
  it('gives the chosen wallets, in the order of the list', () => {
    expect(pickWalletsForBackup(wallets, ['w3', 'w1'])).toEqual([
      wallets[0],
      wallets[2],
    ]);
  });

  it.each([
    ['one of them was hidden or deleted', wallets.slice(0, 1), ['w1', 'w2']],
    ['all of them are gone', [], ['w1']],
    ['nothing is chosen', wallets, []],
    ['the list is missing', undefined, ['w1']],
  ])('saves nothing when %s', (_, list, chosen) => {
    expect(() => pickWalletsForBackup(list, chosen)).toThrow(
      BACKUP_LIST_CHANGED_MESSAGE,
    );
  });

  it('names a wallet without keys instead of saving it empty', () => {
    const lost = {clientId: 'w4', walletName: 'Savings', coins: []};
    expect(() =>
      pickWalletsForBackup([...wallets, lost], ['w1', 'w4']),
    ).toThrow('"Savings"');
    // The others can still be saved.
    expect(pickWalletsForBackup([...wallets, lost], ['w1'])).toEqual([
      wallets[0],
    ]);
  });
});

it('keepListedIds drops the ids that left the list', () => {
  expect(keepListedIds(wallets, ['w2', 'gone', 'w1'])).toEqual(['w2', 'w1']);
  expect(keepListedIds(undefined, ['w1'])).toEqual([]);
});
