import {readSolTransfer} from 'dok-wallet-blockchain-networks/helper/solanaHistory';

/**
 *   npx jest dok-wallet-blockchain-networks/helper/solanaHistory.test.js
 */
const ME = 'Me';
const OTHER = 'Other';
const read = (...instructions) =>
  readSolTransfer(
    {meta: {err: null}, transaction: {message: {instructions}}},
    ME,
  );
const system = (type, info) => ({program: 'system', parsed: {type, info}});
const stake = (type, info) => ({program: 'stake', parsed: {type, info}});
const newStake = (from, authorized) => [
  system('createAccount', {source: from, newAccount: 'S', lamports: 100e9}),
  stake('initialize', {stakeAccount: 'S', authorized}),
];

it('reads a stake of this wallet', () => {
  expect(read(...newStake(ME, {staker: ME, withdrawer: ME}))).toMatchObject({
    from: ME,
    to: 'S',
    amount: '100000000000',
  });
});

// Anyone can name this wallet as the staker of their own stake.
it('shows the payment, not the stake of a stranger beside it', () => {
  expect(
    read(
      ...newStake(OTHER, {staker: ME, withdrawer: OTHER}),
      system('transfer', {source: OTHER, destination: ME, lamports: 5e9}),
    ),
  ).toMatchObject({from: OTHER, to: ME, amount: '5000000000'});
});
