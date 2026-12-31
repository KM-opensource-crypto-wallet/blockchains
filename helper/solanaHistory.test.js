import {
  readSolTransfer,
  readTokenTransfer,
} from 'dok-wallet-blockchain-networks/helper/solanaHistory';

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

describe('a token that keeps a fee', () => {
  const MINT = 'Mint';
  const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
  const CLASSIC = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
  // OTHER pays 1000 to the account of ME, which had 500 before.
  const payment = ({
    type = 'transferChecked',
    programId = TOKEN_2022,
    before = '500',
    after = '1480',
    err = null,
    times = 1,
  } = {}) => {
    const balance = (accountIndex, owner, amount) => ({
      accountIndex,
      mint: MINT,
      owner,
      uiTokenAmount: {amount},
    });
    return {
      meta: {
        err,
        preTokenBalances: [
          balance(0, OTHER, '9000'),
          ...(before === null ? [] : [balance(1, ME, before)]),
        ],
        postTokenBalances: [balance(0, OTHER, '8000'), balance(1, ME, after)],
      },
      transaction: {
        message: {
          accountKeys: [{pubkey: 'OtherAccount'}, {pubkey: 'MyAccount'}],
          instructions: Array.from({length: times}, () => ({
            program: 'spl-token',
            programId: {toString: () => programId},
            parsed: {
              type,
              info: {
                source: 'OtherAccount',
                destination: 'MyAccount',
                authority: OTHER,
                mint: MINT,
                tokenAmount: {amount: '1000'},
              },
            },
          })),
        },
      },
    };
  };
  const amountFor = (address, options) =>
    readTokenTransfer(payment(options), MINT, address)?.amount;

  it('lists a received payment with what arrived', () => {
    expect(readTokenTransfer(payment(), MINT, ME)).toEqual({
      from: OTHER,
      to: ME,
      amount: '980',
    });
    expect(amountFor(ME, {type: 'transferCheckedWithFee'})).toBe('980');
    // Two payments in one transaction, and the first one of all.
    expect(amountFor(ME, {times: 2, after: '2460'})).toBe('1960');
    expect(amountFor(ME, {before: null, after: '980'})).toBe('980');
  });

  it('lists a payment of this wallet with what was sent', () => {
    expect(amountFor(OTHER)).toBe('1000');
  });

  it('keeps the amount where no fee can be seen', () => {
    // Without a fee, a classic token, and a payment that failed.
    expect(amountFor(ME, {after: '1500'})).toBe('1000');
    expect(amountFor(ME, {programId: CLASSIC})).toBe('1000');
    expect(amountFor(ME, {after: '500', err: {}})).toBe('1000');
    // More arrived in other steps, or the node gives no balances.
    expect(amountFor(ME, {after: '9500'})).toBe('1000');
    const item = payment();
    item.meta.postTokenBalances[1].uiTokenAmount = undefined;
    expect(readTokenTransfer(item, MINT, ME).amount).toBe('1000');
  });
});
