import {
  readSolTransfer,
  readTokenTransfer,
} from 'dok-wallet-blockchain-networks/helper/solanaHistory';
import {
  isReceivedPayment,
  isSentPayment,
} from 'dok-wallet-blockchain-networks/helper/transactionDetails';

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

  // 1000 come in and `sent` go out, and the token keeps 100 of what comes in.
  it.each([
    ['less than arrived', '850', '550', {from: OTHER, to: ME, amount: '50'}],
    ['more than arrived', '950', '450', {from: ME, to: OTHER, amount: '50'}],
    ['what arrived', '900', '500', {from: OTHER, to: ME, amount: '0'}],
    ['all of it', '1000', '400', {from: ME, to: OTHER, amount: '100'}],
    [
      'more than all of it',
      '1200',
      '200',
      {from: ME, to: OTHER, amount: '300'},
    ],
  ])('counts the fee when this wallet sent %s', (_, sent, after, row) => {
    const item = payment({after});
    const {instructions} = item.transaction.message;
    const [{parsed, ...rest}] = instructions;
    instructions.push({
      ...rest,
      parsed: {
        ...parsed,
        info: {
          ...parsed.info,
          source: 'MyAccount',
          destination: 'OtherAccount',
          authority: ME,
          tokenAmount: {amount: sent},
        },
      },
    });
    expect(readTokenTransfer(item, MINT, ME)).toEqual(row);
  });

  // 1000 come in, and the wallet moves tokens between accounts of its own: the
  // fee of that is more than what arrived.
  it('lists a loss as sent, also when nobody else was paid', () => {
    const loss = {from: ME, to: ME, amount: '200', paymentType: 0};
    const item = payment({after: '300'});
    const {instructions} = item.transaction.message;
    const [{parsed, ...rest}] = instructions;
    instructions.push({
      ...rest,
      parsed: {
        ...parsed,
        info: {
          ...parsed.info,
          source: 'MyAccount',
          destination: 'MyAccount',
          authority: ME,
          tokenAmount: {amount: '50000'},
        },
      },
    });
    expect(readTokenTransfer(item, MINT, ME)).toEqual(loss);
    expect(isReceivedPayment(loss, {address: ME})).toBe(false);
    expect(isSentPayment(loss, {address: ME})).toBe(true);
    // Another step of the transaction took them.
    expect(readTokenTransfer(payment({after: '300'}), MINT, ME)).toEqual(loss);
  });

  // Between two accounts of this wallet, which has 2000 before.
  it.each([
    ['keeps 100 of', '900', {from: ME, to: ME, amount: '100', paymentType: 0}],
    ['keeps nothing of', '1000', {from: ME, to: ME, amount: '1000'}],
  ])('shows a move of 1000 when the token %s it', (_, arrived, row) => {
    const item = payment({type: 'transferCheckedWithFee', after: arrived});
    const {preTokenBalances, postTokenBalances} = item.meta;
    Object.assign(preTokenBalances[0], {
      owner: ME,
      uiTokenAmount: {amount: '2000'},
    });
    preTokenBalances[1].uiTokenAmount = {amount: '0'};
    Object.assign(postTokenBalances[0], {
      owner: ME,
      uiTokenAmount: {amount: '1000'},
    });
    item.transaction.message.instructions[0].parsed.info.authority = ME;
    expect(readTokenTransfer(item, MINT, ME)).toEqual(row);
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
