/**
 * Human-readable summary of a HIP-820 request for the transaction modal.
 * Runner: node-env jest config (real Hedera SDK).
 */
import {
  AccountAllowanceApproveTransaction,
  AccountBalanceQuery,
  AccountDeleteTransaction,
  AccountId,
  AccountUpdateTransaction,
  ContractCallQuery,
  ContractCreateTransaction,
  ContractDeleteTransaction,
  ContractExecuteTransaction,
  ContractId,
  CustomFeeLimit,
  CustomFixedFee,
  FileUpdateTransaction,
  Hbar,
  PrivateKey,
  ScheduleCreateTransaction,
  ScheduleSignTransaction,
  TokenAirdropTransaction,
  TokenAssociateTransaction,
  TokenBurnTransaction,
  TokenDissociateTransaction,
  TokenUpdateTransaction,
  TopicMessageSubmitTransaction,
  Transaction,
  TransactionId,
  TransferTransaction,
} from '@hiero-ledger/sdk';
import {proto, Writer} from '@hiero-ledger/proto';
import {Buffer} from 'buffer';
import {
  describeHederaRequest,
  getHederaMovedTokens,
  getHederaTakeoverReason,
  getHederaUnclearReason,
  reviewHederaRequest,
} from 'dok-wallet-blockchain-networks/helper/hederaWalletConnect';

const b64 = bytes => Buffer.from(bytes).toString('base64');
const SIGNER = 'hedera:testnet:0.0.1234';

const transfer = () =>
  new TransferTransaction()
    .addHbarTransfer('0.0.1234', new Hbar(-2))
    .addHbarTransfer('0.0.3', new Hbar(2))
    .setTransactionMemo('coffee')
    .setMaxTransactionFee(new Hbar(1))
    .setTransactionId(TransactionId.generate('0.0.1234'));

describe('describeHederaRequest', () => {
  it('summarises a signAndExecute TransferTransaction: type, payer, memo, transfers', () => {
    const summary = describeHederaRequest('hedera_signAndExecuteTransaction', {
      signerAccountId: SIGNER,
      transactionList: b64(transfer().toBytes()),
    });

    expect(summary).toEqual({
      type: 'TransferTransaction',
      signer: '0.0.1234',
      payer: '0.0.1234',
      memo: 'coffee',
      maxFee: '1 ℏ',
      hbarTransfers: [
        {account: '0.0.1234', amount: '-2 ℏ'},
        {account: '0.0.3', amount: '2 ℏ'},
      ],
    });
  });

  it('summarises a pre-signed executeTransaction the same way', () => {
    const summary = describeHederaRequest('hedera_executeTransaction', {
      transactionList: b64(transfer().toBytes()),
    });
    expect(summary).toMatchObject({
      type: 'TransferTransaction',
      payer: '0.0.1234',
    });
    expect(summary.signer).toBeUndefined();
  });

  it('summarises a query by type and target account', () => {
    const summary = describeHederaRequest('hedera_signAndExecuteQuery', {
      signerAccountId: SIGNER,
      query: b64(new AccountBalanceQuery().setAccountId('0.0.9').toBytes()),
    });
    expect(summary).toEqual({
      type: 'AccountBalanceQuery',
      signer: '0.0.1234',
      accountId: '0.0.9',
    });
  });

  it('never throws: undecodable bytes fall back to the raw params', () => {
    const params = {signerAccountId: SIGNER, transactionList: 'bm9wZQ=='};
    expect(
      describeHederaRequest('hedera_signAndExecuteTransaction', params),
    ).toEqual({signer: '0.0.1234', raw: params});
    expect(describeHederaRequest('hedera_unknown', {a: 1})).toEqual({
      raw: {a: 1},
    });
  });
});

describe('reviewHederaRequest (hedera_signAndExecuteTransaction)', () => {
  const withId = tx => tx.setTransactionId(TransactionId.generate('0.0.1234'));
  const review = (tx, decoded) =>
    reviewHederaRequest(
      'hedera_signAndExecuteTransaction',
      {signerAccountId: SIGNER, transactionList: b64(withId(tx).toBytes())},
      decoded,
    );
  const row = (r, label) => r.rows.find(x => x.label === label)?.value;
  const newKey = PrivateKey.fromStringECDSA('11'.repeat(32)).publicKey;

  it('blocks an AccountUpdate that sets a new key', () => {
    const tx = new AccountUpdateTransaction()
      .setAccountId('0.0.1234')
      .setKey(newKey);
    const r = review(tx);
    expect(r.blocked).toBe(true);
    expect(r.level).toBe('danger');
    expect(getHederaTakeoverReason(tx)).toMatch(/key that controls/);
  });

  it('does not block an AccountUpdate that only changes the memo', () => {
    const r = review(
      new AccountUpdateTransaction()
        .setAccountId('0.0.1234')
        .setAccountMemo('hi'),
    );
    expect(r.blocked).toBe(false);
    expect(r.level).toBe('warn');
    expect(row(r, 'Account')).toBe('0.0.1234');
    expect(row(r, 'Account memo')).toBe('hi');
  });

  it('lists every other setting an AccountUpdate changes', () => {
    const r = review(
      new AccountUpdateTransaction()
        .setAccountId('0.0.1234')
        .setStakedAccountId('0.0.666')
        .setDeclineStakingReward(true)
        .setReceiverSignatureRequired(false)
        .setMaxAutomaticTokenAssociations(-1)
        .setAutoRenewPeriod(7776000),
    );
    expect(r.level).toBe('warn');
    expect(r.reasons.join(' ')).toMatch(/staked to/);
    expect(r.rows).toEqual([
      {label: 'Account', value: '0.0.1234'},
      {label: 'Staked to account', value: '0.0.666'},
      {label: 'Refuse staking rewards', value: 'true'},
      {label: 'Your signature needed to receive', value: 'false'},
      {label: 'Tokens added without asking (max)', value: '-1'},
      {label: 'Renewal period (seconds)', value: '7776000'},
    ]);
  });

  describe('account changes the SDK does not report', () => {
    // Adds fields to the signed bytes of an otherwise harmless update.
    const withFields = fields => {
      const tx = withId(
        new AccountUpdateTransaction()
          .setAccountId('0.0.1234')
          .setAccountMemo('hi'),
      );
      const {bodyBytes} = proto.TransactionList.decode(tx.toBytes())
        .transactionList[0];
      const body = proto.TransactionBody.decode(bodyBytes);
      Object.assign(body.cryptoUpdateAccount, fields);
      return Buffer.from(
        proto.Transaction.encode({
          signedTransactionBytes: proto.SignedTransaction.encode({
            bodyBytes: proto.TransactionBody.encode(body).finish(),
          }).finish(),
        }).finish(),
      );
    };
    const reviewBytes = bytes =>
      reviewHederaRequest('hedera_signAndExecuteTransaction', {
        signerAccountId: SIGNER,
        transactionList: b64(bytes),
      });

    it('blocks a contract that would act for the account', () => {
      const bytes = withFields({delegationAddress: Buffer.alloc(20, 7)});
      const r = reviewBytes(bytes);
      expect(r.blocked).toBe(true);
      expect(r.reasons.join(' ')).toMatch(/smart contract act for/);
      // As the signer sees it.
      expect(getHederaTakeoverReason(Transaction.fromBytes(bytes))).toMatch(
        /smart contract act for/,
      );
    });

    it('names any other field and needs the tick', () => {
      const r = reviewBytes(withFields({receiverSigRequired: true}));
      expect(r.blocked).toBe(false);
      expect(r.level).toBe('danger');
      expect(row(r, 'Also changes')).toBe('receiverSigRequired');
    });
  });

  it('marks an allowance approval as danger and lists it', () => {
    const r = review(
      new AccountAllowanceApproveTransaction().approveHbarAllowance(
        '0.0.1234',
        '0.0.99',
        new Hbar(5),
      ),
    );
    expect(r.level).toBe('danger');
    expect(r.blocked).toBe(false);
    expect(row(r, 'HBAR allowance')).toBe('0.0.99: 5 ℏ');
  });

  it('marks an account delete and a contract call as danger', () => {
    expect(
      review(
        new AccountDeleteTransaction()
          .setAccountId('0.0.1234')
          .setTransferAccountId('0.0.99'),
      ).level,
    ).toBe('danger');
    expect(
      review(
        new ContractExecuteTransaction().setContractId('0.0.5').setGas(100000),
      ).level,
    ).toBe('danger');
  });

  const FREE = {fixed_fees: [], fractional_fees: []};
  const tokenTransfer = () =>
    new TransferTransaction()
      .addHbarTransfer('0.0.1234', new Hbar(-1))
      .addHbarTransfer('0.0.3', new Hbar(1))
      .addTokenTransfer('0.0.777', '0.0.1234', -10)
      .addTokenTransfer('0.0.777', '0.0.3', 10);

  it('shows token transfers and leaves plain transfers without a warning', () => {
    const r = review(tokenTransfer(), {tokenFees: {'0.0.777': FREE}});
    expect(r.level).toBe('none');
    expect(row(r, 'Token 0.0.777')).toBe('0.0.1234: -10, 0.0.3: 10');
    expect(row(r, 'Token 0.0.777 fee')).toBeUndefined();
  });

  describe("a token's own fee", () => {
    // As the mirror node answers for 0.0.10985376.
    const FEES = {
      fixed_fees: [
        {
          amount: 1000000000000,
          collector_account_id: '0.0.99',
          denominating_token_id: null,
        },
      ],
      fractional_fees: [
        {
          amount: {numerator: 1, denominator: 10},
          collector_account_id: '0.0.98',
          denominating_token_id: '0.0.777',
          maximum: null,
          minimum: 0,
          net_of_transfers: false,
        },
      ],
    };
    const feeRows = r =>
      r.rows.filter(item => / fee$/.test(item.label)).map(item => item.value);

    it('shows every fee and asks for the tick', () => {
      const r = review(tokenTransfer(), {tokenFees: {'0.0.777': FEES}});
      expect(r.level).toBe('danger');
      expect(r.blocked).toBe(false);
      expect(feeRows(r)).toEqual([
        '10000 ℏ to 0.0.99, paid by the sender',
        '10% of the amount to 0.0.98, taken from it',
      ]);
    });

    it('only warns for a part of the amount', () => {
      const r = review(tokenTransfer(), {
        tokenFees: {
          '0.0.777': {
            fixed_fees: [],
            fractional_fees: [
              {
                ...FEES.fractional_fees[0],
                minimum: 5,
                maximum: 50,
                net_of_transfers: true,
              },
            ],
          },
        },
      });
      expect(r.level).toBe('warn');
      expect(feeRows(r)).toEqual([
        '10% of the amount (at least 5, at most 50) to 0.0.98, paid by the sender',
      ]);
    });

    it('shows a fee in another token and an NFT royalty', () => {
      const r = review(
        new TransferTransaction().addNftTransfer(
          '0.0.888',
          7,
          '0.0.1234',
          '0.0.3',
        ),
        {
          tokenFees: {
            '0.0.888': {
              fixed_fees: [
                {
                  amount: 25,
                  collector_account_id: '0.0.99',
                  denominating_token_id: '0.0.456',
                },
              ],
              royalty_fees: [
                {
                  amount: {numerator: 1, denominator: 20},
                  collector_account_id: '0.0.98',
                  fallback_fee: {
                    amount: 500000000,
                    denominating_token_id: null,
                  },
                },
              ],
            },
          },
        },
      );
      expect(r.level).toBe('danger');
      expect(feeRows(r)).toEqual([
        '25 of token 0.0.456 to 0.0.99, paid by the sender',
        '5% of the price to 0.0.98, or 5 ℏ from the receiver when nothing is paid',
      ]);
    });

    it.each([[undefined], [null], [{tokenFees: {}}]])(
      'asks for the tick when the fee is not known (%p)',
      decoded => {
        const r = review(tokenTransfer(), decoded);
        expect(r.level).toBe('danger');
        expect(row(r, 'Token 0.0.777 fee')).toBe('Not checked');
      },
    );

    it('is shown for a scheduled transfer too', () => {
      const r = review(
        new ScheduleCreateTransaction().setScheduledTransaction(
          tokenTransfer(),
        ),
        {tokenFees: {'0.0.777': FEES}},
      );
      expect(feeRows(r)).toHaveLength(2);
    });

    it('names the tokens to look up, also inside a schedule', () => {
      const params = tx => ({transactionList: b64(tx.toBytes())});
      expect(getHederaMovedTokens(params(tokenTransfer()))).toEqual([
        '0.0.777',
      ]);
      expect(
        getHederaMovedTokens(
          params(
            new ScheduleCreateTransaction().setScheduledTransaction(
              tokenTransfer(),
            ),
          ),
        ),
      ).toEqual(['0.0.777']);
      expect(getHederaMovedTokens(params(transfer()))).toEqual([]);
      expect(getHederaMovedTokens({transactionList: 'x'})).toEqual([]);
      expect(getHederaMovedTokens(undefined)).toEqual([]);
    });
  });

  it('shows the tokens an account adds or removes, without a warning', () => {
    const added = review(
      new TokenAssociateTransaction()
        .setAccountId('0.0.1234')
        .setTokenIds(['0.0.777', '0.0.778']),
    );
    expect(added.level).toBe('none');
    expect(added.rows).toEqual([
      {label: 'Account', value: '0.0.1234'},
      {label: 'Adds tokens to the account', value: '0.0.777, 0.0.778'},
    ]);
    const removed = review(
      new TokenDissociateTransaction()
        .setAccountId('0.0.1234')
        .setTokenIds(['0.0.777']),
    );
    expect(removed.level).toBe('none');
    expect(row(removed, 'Removes tokens from the account')).toBe('0.0.777');
  });

  it('blocks a scheduled AccountUpdate that sets a new key', () => {
    const schedule = new ScheduleCreateTransaction().setScheduledTransaction(
      new AccountUpdateTransaction().setAccountId('0.0.1234').setKey(newKey),
    );
    const r = review(schedule);
    expect(r.blocked).toBe(true);
    expect(r.level).toBe('danger');
    // As the signer sees it: decoded from the request bytes.
    expect(
      getHederaTakeoverReason(Transaction.fromBytes(schedule.toBytes())),
    ).toMatch(/key that controls/);
  });

  it('marks other scheduled transactions and schedule signing as danger', () => {
    const scheduled = review(
      new ScheduleCreateTransaction().setScheduledTransaction(
        new TransferTransaction()
          .addHbarTransfer('0.0.1234', new Hbar(-1))
          .addHbarTransfer('0.0.3', new Hbar(1)),
      ),
    );
    expect(scheduled.level).toBe('danger');
    expect(scheduled.blocked).toBe(false);

    const sign = review(new ScheduleSignTransaction().setScheduleId('0.0.55'));
    expect(sign.level).toBe('danger');
    expect(sign.blocked).toBe(false);
    expect(row(sign, 'Schedule')).toBe('0.0.55');
  });

  it('shows HBAR transfers, also inside a scheduled transaction', () => {
    const hbarTransfer = () =>
      new TransferTransaction()
        .addHbarTransfer('0.0.1234', new Hbar(-2))
        .addHbarTransfer('0.0.3', new Hbar(2));
    expect(row(review(hbarTransfer()), 'HBAR')).toBe(
      '0.0.1234: -2 ℏ, 0.0.3: 2 ℏ',
    );
    const scheduled = review(
      new ScheduleCreateTransaction().setScheduledTransaction(hbarTransfer()),
    );
    expect(row(scheduled, 'HBAR')).toBe('0.0.1234: -2 ℏ, 0.0.3: 2 ℏ');
    expect(scheduled.level).toBe('danger');
  });

  it('reviews an allowance inside a scheduled transaction', () => {
    const r = review(
      new ScheduleCreateTransaction().setScheduledTransaction(
        new AccountAllowanceApproveTransaction().approveHbarAllowance(
          '0.0.1234',
          '0.0.99',
          new Hbar(5),
        ),
      ),
    );
    expect(r.level).toBe('danger');
    expect(r.blocked).toBe(false);
    expect(row(r, 'HBAR allowance')).toBe('0.0.99: 5 ℏ');
  });

  it('marks a transaction type it does not check as danger', () => {
    const r = review(
      new TokenUpdateTransaction().setTokenId('0.0.777').setTokenMemo('x'),
    );
    expect(r.level).toBe('danger');
    expect(r.blocked).toBe(false);
    expect(r.reasons.join(' ')).toMatch(/not checked by the wallet/);
    expect(row(r, 'Token')).toBe('0.0.777');
    expect(row(r, 'Memo')).toBe('x');
  });

  it.each([
    [
      'a burn',
      new TokenBurnTransaction()
        .setTokenId('0.0.777')
        .setAmount(500)
        .setSerials([7, 8]),
      {Token: '0.0.777', 'Serial numbers': '7, 8'},
    ],
    [
      'a new contract',
      new ContractCreateTransaction()
        .setGas(70000)
        .setInitialBalance(new Hbar(3)),
      {Gas: '70000', 'Initial balance': '3 ℏ'},
    ],
    [
      'a file change',
      new FileUpdateTransaction().setFileId('0.0.12').setKeys([newKey]),
      {
        'File ID': '0.0.12',
        Keys: `(keys: (ECDSASecp256k1: 0x${newKey.toStringRaw()}))`,
      },
    ],
  ])('shows what %s says, also when it is scheduled', (_name, tx, rows) => {
    const direct = review(tx);
    const scheduled = review(
      new ScheduleCreateTransaction().setScheduledTransaction(
        Transaction.fromBytes(tx.toBytes()),
      ),
    );
    Object.entries(rows).forEach(([label, value]) => {
      expect([label, row(direct, label)]).toEqual([label, value]);
      expect([label, row(scheduled, label)]).toEqual([label, value]);
    });
    expect(direct.level).toBe('danger');
    expect(scheduled.level).toBe('danger');
  });

  it('shows an airdrop like a token transfer, with the fees of the token', () => {
    const airdrop = () =>
      new TokenAirdropTransaction()
        .addTokenTransfer('0.0.777', '0.0.1234', -10)
        .addTokenTransfer('0.0.777', '0.0.3', 10)
        .addNftTransfer('0.0.888', 5, '0.0.1234', '0.0.3');
    const r = review(airdrop(), {
      tokenFees: {'0.0.777': FREE, '0.0.888': FREE},
    });
    expect(row(r, 'Token 0.0.777')).toBe('0.0.1234: -10, 0.0.3: 10');
    expect(row(r, 'NFT 0.0.888')).toBe('#5 0.0.1234 → 0.0.3');
    expect(r.level).toBe('warn');
    expect(r.reasons.join(' ')).toMatch(/airdrop/);
    expect(review(airdrop()).level).toBe('danger');
    expect(
      getHederaMovedTokens({
        transactionList: b64(withId(airdrop()).toBytes()),
      }),
    ).toEqual(['0.0.777', '0.0.888']);
  });

  it('names a contract by its EVM address, and the memo of a scheduled transaction', () => {
    const address = `0x${'22'.repeat(20)}`;
    const call = new ContractExecuteTransaction()
      .setContractId(ContractId.fromEvmAddress(0, 0, address))
      .setGas(100000)
      .setTransactionMemo('later');
    const scheduled = review(
      new ScheduleCreateTransaction().setScheduledTransaction(
        Transaction.fromBytes(call.toBytes()),
      ),
    );
    expect(row(scheduled, 'Memo of the scheduled transaction')).toBe('later');
    // Ready to sign: its bytes name the contract, the SDK's own value does not.
    const frozen = withId(call)
      .setNodeAccountIds([AccountId.fromString('0.0.3')])
      .freeze();
    const direct = reviewHederaRequest('hedera_signAndExecuteTransaction', {
      signerAccountId: SIGNER,
      transactionList: b64(frozen.toBytes()),
    });
    expect(row(direct, 'Contract')).toBe(address);
  });

  it('shows the function of a contract call, its values and the gas', () => {
    const call = data =>
      review(
        new ContractExecuteTransaction()
          .setContractId('0.0.5')
          .setGas(100000)
          .setPayableAmount(new Hbar(4))
          .setFunctionParameters(Buffer.from(data, 'hex')),
      );
    const spender = 'ab'.repeat(20);
    const approve = `095ea7b3${spender.padStart(64, '0')}${'5'.padStart(
      64,
      '0',
    )}`;
    const known = call(approve);
    expect(row(known, 'Contract')).toBe('0.0.5');
    expect(row(known, 'Function')).toBe('approve');
    expect(row(known, '_spender').toLowerCase()).toBe(`0x${spender}`);
    expect(row(known, '_value')).toBe('5');
    expect(row(known, 'Function data')).toBe(`0x${approve}`);
    expect(row(known, 'Gas limit')).toBe('100000');
    expect(row(known, 'Also sends')).toBe('4 ℏ');
    expect(known.level).toBe('danger');
    expect(row(call('deadbeef01'), 'Function')).toBe('0xdeadbeef');
    expect(row(call(''), 'Function')).toBe('None');
  });

  it('shows a topic message and asks for the tick when its fee has no limit', () => {
    const message = () =>
      new TopicMessageSubmitTransaction()
        .setTopicId('0.0.42')
        .setMessage('hello\n')
        .setTransactionMemo('claim')
        .setMaxTransactionFee(new Hbar(2));
    const open = review(message());
    expect(open.level).toBe('danger');
    expect(open.reasons.join(' ')).toMatch(/sets no limit/);
    expect(open.rows).toEqual([
      {label: 'Topic', value: '0.0.42'},
      {label: 'Message', value: 'hello\n'},
      {label: 'Topic fee limit', value: 'None'},
      {label: 'Memo', value: 'claim'},
      {label: 'Network fee (max)', value: '2 ℏ'},
    ]);

    const limited = review(
      message().addCustomFeeLimit(
        new CustomFeeLimit()
          .setAccountId('0.0.1234')
          .setFees([
            new CustomFixedFee().setHbarAmount(new Hbar(3)),
            new CustomFixedFee().setAmount(5).setDenominatingTokenId('0.0.9'),
          ]),
      ),
    );
    expect(limited.level).toBe('warn');
    expect(
      limited.rows
        .filter(item => item.label === 'Topic fee limit')
        .map(item => item.value),
    ).toEqual(['3 ℏ', '5 of token 0.0.9']);
  });

  it.each([
    [
      'belongs to another account',
      '0.0.9999',
      [new CustomFixedFee().setHbarAmount(new Hbar(3))],
    ],
    ['names no amount', '0.0.1234', []],
  ])('counts a topic fee limit that %s as no limit', (_name, account, fees) => {
    const r = review(
      new TopicMessageSubmitTransaction()
        .setTopicId('0.0.42')
        .setMessage('hello')
        .addCustomFeeLimit(
          new CustomFeeLimit().setAccountId(account).setFees(fees),
        ),
    );
    expect(r.level).toBe('danger');
    expect(r.reasons.join(' ')).toMatch(/sets no limit/);
    expect(r.rows).toContainEqual({label: 'Topic fee limit', value: 'None'});
  });

  describe('a message sent in parts', () => {
    const long = () =>
      new TopicMessageSubmitTransaction()
        .setTopicId('0.0.42')
        .setMessage('A'.repeat(1024 * 3))
        .setMaxTransactionFee(new Hbar(2))
        .addCustomFeeLimit(
          new CustomFeeLimit()
            .setAccountId('0.0.1234')
            .setFees([
              new CustomFixedFee().setHbarAmount(new Hbar(5)),
              new CustomFixedFee().setAmount(7).setDenominatingTokenId('0.0.9'),
            ]),
        );
    const value = (r, label) =>
      r.rows.filter(item => item.label === label).map(item => item.value);
    const expectParts = r => {
      expect(r.level).toBe('danger');
      expect(r.reasons.join(' ')).toMatch(/sent as 3 transactions/);
      expect(value(r, 'Sent in')).toEqual(['3 parts']);
      expect(value(r, 'Topic fee limit')).toEqual([
        '15 ℏ (5 ℏ for each part)',
        '21 of token 0.0.9 (7 for each part)',
      ]);
      expect(value(r, 'Network fee (max)')).toEqual([
        '6 ℏ (2 ℏ for each part)',
      ]);
    };

    it('counts the fees of every part, and says that one is shown', () => {
      const tx = long()
        .setTransactionId(TransactionId.generate('0.0.1234'))
        .setNodeAccountIds([new AccountId(3)])
        .freeze();
      const r = reviewHederaRequest('hedera_signAndExecuteTransaction', {
        signerAccountId: SIGNER,
        transactionList: b64(tx.toBytes()),
      });
      expectParts(r);
      expect(r.reasons.join(' ')).toMatch(/Only the first part is shown/);
      expect(value(r, 'Message (part 1 of 3)')).toHaveLength(1);
    });

    it('also before it is split, when the signer still has to do that', () => {
      const r = review(long());
      expectParts(r);
      expect(r.reasons.join(' ')).not.toMatch(/Only the first part/);
      expect(value(r, 'Message')[0]).toMatch(/3072 characters/);
    });

    it('is blocked when its parts are paid by different accounts', () => {
      const part = payer =>
        new TopicMessageSubmitTransaction()
          .setTopicId('0.0.42')
          .setMessage('hi')
          .setTransactionId(TransactionId.generate(payer))
          .setNodeAccountIds([new AccountId(3)])
          .freeze();
      const list = [part('0.0.1234'), part('0.0.77')].flatMap(
        tx => proto.TransactionList.decode(tx.toBytes()).transactionList,
      );
      const r = reviewHederaRequest('hedera_signAndExecuteTransaction', {
        signerAccountId: SIGNER,
        transactionList: b64(
          proto.TransactionList.encode({transactionList: list}).finish(),
        ),
      });
      expect(r.blocked).toBe(true);
      expect(r.reasons.join(' ')).toMatch(/paid by different accounts/);
    });

    it('adds up the network fee limit of each part', () => {
      // Two parts of one message, without node ids, with their own limits.
      const part = (seconds, tinybars, number) => ({
        signedTransactionBytes: proto.SignedTransaction.encode({
          bodyBytes: proto.TransactionBody.encode({
            transactionID: {
              accountID: {accountNum: 1234},
              transactionValidStart: {seconds, nanos: 0},
            },
            transactionFee: tinybars,
            transactionValidDuration: {seconds: 120},
            consensusSubmitMessage: {
              topicID: {topicNum: 42},
              message: Buffer.from('hi'),
              chunkInfo: {
                initialTransactionID: {
                  accountID: {accountNum: 1234},
                  transactionValidStart: {seconds: 1000, nanos: 0},
                },
                total: 2,
                number,
              },
            },
          }).finish(),
        }).finish(),
      });
      const r = reviewHederaRequest('hedera_signAndExecuteTransaction', {
        signerAccountId: SIGNER,
        transactionList: b64(
          proto.TransactionList.encode({
            transactionList: [
              part(1000, 200000000, 1),
              part(1001, 2000000000, 2),
            ],
          }).finish(),
        ),
      });
      expect(value(r, 'Sent in')).toEqual(['2 parts']);
      expect(value(r, 'Network fee (max)')).toEqual([
        '22 ℏ (up to 20 ℏ for one part)',
      ]);
    });

    it('takes the signer as the payer when the request names none', () => {
      const r = reviewHederaRequest('hedera_signAndExecuteTransaction', {
        signerAccountId: SIGNER,
        transactionList: b64(long().setMessage('hi').toBytes()),
      });
      expect(r.level).toBe('warn');
      expect(value(r, 'Topic fee limit')).toEqual(['5 ℏ', '7 of token 0.0.9']);
    });
  });

  it('shows a topic message that is not text as hex', () => {
    const r = review(
      new TopicMessageSubmitTransaction()
        .setTopicId('0.0.42')
        .setMessage(Uint8Array.from([0xff, 0x00, 0x01])),
    );
    expect(row(r, 'Message')).toBe('0xff0001');
  });

  it('returns null for methods it does not review, danger for bad bytes', () => {
    expect(reviewHederaRequest('hedera_signTransaction', {})).toBeNull();
    expect(
      reviewHederaRequest('hedera_signAndExecuteTransaction', {
        transactionList: 'AAAA',
      }).level,
    ).toBe('danger');
  });
});

describe('a request that says one thing only', () => {
  const EVM_ADDRESS = `0x${'4e'.repeat(20)}`;
  const send = () =>
    new TransferTransaction()
      .addHbarTransfer('0.0.1234', new Hbar(-3))
      .addHbarTransfer('0.0.3', new Hbar(3));
  const final = tx =>
    tx
      .setTransactionId(TransactionId.generate('0.0.1234'))
      .setNodeAccountIds([new AccountId(3), new AccountId(4)])
      .setMaxTransactionFee(new Hbar(2))
      .freeze();
  const review = transactionList =>
    reviewHederaRequest(
      'hedera_signAndExecuteTransaction',
      {signerAccountId: SIGNER, transactionList: b64(transactionList)},
      {tokenFees: {'0.0.777': {}, '0.0.778': {}}},
    );
  const UNCLEAR = /can be read in two ways/;

  // A final transaction with these bytes in place of its transfer.
  const withBody = (...parts) => {
    const {signedTransactionBytes} = proto.TransactionList.decode(
      final(send()).toBytes(),
    ).transactionList[0];
    const body = proto.TransactionBody.decode(
      proto.SignedTransaction.decode(signedTransactionBytes).bodyBytes,
    );
    delete body.cryptoTransfer;
    const bodyBytes = Buffer.concat([
      proto.TransactionBody.encode(body).finish(),
      ...parts,
    ]);
    return proto.TransactionList.encode({
      transactionList: [
        {
          signedTransactionBytes: proto.SignedTransaction.encode({
            bodyBytes,
          }).finish(),
        },
      ],
    }).finish();
  };
  const field = (number, bytes) =>
    new Writer()
      .uint32(number * 8 + 2)
      .bytes(bytes)
      .finish();
  const amount = (id, value) =>
    field(
      1,
      Buffer.concat([
        field(1, id),
        new Writer().uint32(16).sint64(value).finish(),
      ]),
    );
  const idOf = id => proto.AccountID.encode(id).finish();
  const NUMBER = idOf({accountNum: 6666});
  const ADDRESS = idOf({alias: Buffer.from('4e'.repeat(20), 'hex')});
  const hbarTo = receiver =>
    field(
      14,
      field(
        1,
        Buffer.concat([
          amount(idOf({accountNum: 1234}), -5),
          amount(receiver, 5),
        ]),
      ),
    );
  const tokenTo = receiver =>
    field(
      14,
      field(
        2,
        Buffer.concat([
          field(1, proto.TokenID.encode({tokenNum: 777}).finish()),
          Buffer.concat([
            field(2, amount(idOf({accountNum: 1234}), -5).slice(2)),
            field(2, amount(receiver, 5).slice(2)),
          ]),
        ]),
      ),
    );
  const associate = field(
    40,
    proto.TokenAssociateTransactionBody.encode({
      account: {accountNum: 1234},
      tokens: [{tokenNum: 777}],
    }).finish(),
  );

  it.each([
    ['a number', NUMBER, '0.0.6666: 5 tℏ'],
    ['an address', ADDRESS, `0.0.${'4e'.repeat(20)}: 5 tℏ`],
  ])('takes a receiver named by %s', (_name, receiver, shown) => {
    const r = review(withBody(hbarTo(receiver)));
    expect(r).toMatchObject({level: 'none', blocked: false});
    expect(r.rows[0].value).toContain(shown);
  });

  it.each([
    ['an address and a number', hbarTo(Buffer.concat([ADDRESS, NUMBER]))],
    ['a number and an address', hbarTo(Buffer.concat([NUMBER, ADDRESS]))],
    ['both, for a token', tokenTo(Buffer.concat([ADDRESS, NUMBER]))],
    [
      'a key that is two keys',
      hbarTo(
        idOf({
          alias: proto.Key.encode({
            ed25519: Buffer.alloc(32, 7),
            ECDSASecp256k1: PrivateKey.generateECDSA().publicKey.toBytesRaw(),
          }).finish(),
        }),
      ),
    ],
  ])('is blocked when an account is named by %s', (_name, data) => {
    const r = review(withBody(data));
    expect(r).toMatchObject({level: 'danger', blocked: true});
    expect(r.reasons.join(' ')).toMatch(UNCLEAR);
  });

  it.each([
    ['two actions', [hbarTo(NUMBER), associate]],
    [
      'two actions, one of them twice',
      [hbarTo(NUMBER), associate, hbarTo(NUMBER)],
    ],
    ['one action twice', [associate, associate]],
    [
      'a field the wallet does not know',
      [associate, field(900, Buffer.from('x'))],
    ],
  ])('is blocked when it has %s', (_name, parts) => {
    const r = review(withBody(...parts));
    expect(r).toMatchObject({level: 'danger', blocked: true});
    expect(r.reasons.join(' ')).toMatch(UNCLEAR);
  });

  it('is blocked before it is final too', () => {
    const {cryptoTransfer} = proto.TransactionBody.decode(
      hbarTo(Buffer.concat([NUMBER, ADDRESS])),
    );
    const r = review(
      proto.TransactionList.encode({
        transactionList: [
          {bodyBytes: proto.TransactionBody.encode({cryptoTransfer}).finish()},
        ],
      }).finish(),
    );
    expect(r).toMatchObject({level: 'danger', blocked: true});
    expect(r.reasons.join(' ')).toMatch(UNCLEAR);
  });

  const evmAccount = AccountId.fromEvmAddress(0, 0, EVM_ADDRESS);
  const evmContract = ContractId.fromEvmAddress(0, 0, EVM_ADDRESS);
  const {publicKey} = PrivateKey.fromStringECDSA('22'.repeat(32));
  it.each([
    [
      'transfer of HBAR, tokens and NFTs',
      () =>
        send()
          .addHbarTransfer('0.0.1234', new Hbar(-3))
          .addHbarTransfer(evmAccount, new Hbar(1))
          .addHbarTransfer(publicKey.toAccountId(0, 0), new Hbar(1))
          .addHbarTransfer(
            PrivateKey.generateED25519().publicKey.toAccountId(0, 0),
            new Hbar(1),
          )
          .addTokenTransferWithDecimals('0.0.777', '0.0.1234', -5, 2)
          .addTokenTransferWithDecimals('0.0.777', evmAccount, 5, 2)
          .addNftTransfer('0.0.778', 1, '0.0.1234', evmAccount),
    ],
    [
      'airdrop',
      () =>
        new TokenAirdropTransaction()
          .addTokenTransfer('0.0.777', '0.0.1234', -10)
          .addTokenTransfer('0.0.777', evmAccount, 10),
    ],
    [
      'call of a contract named by its number',
      () =>
        new ContractExecuteTransaction()
          .setContractId('0.0.55')
          .setGas(100000)
          .setPayableAmount(new Hbar(0)),
    ],
    [
      'call of a contract named by its address',
      () =>
        new ContractExecuteTransaction()
          .setContractId(evmContract)
          .setGas(100000)
          .setFunctionParameters(Buffer.from('d0e30db0', 'hex')),
    ],
    [
      'allowance',
      () =>
        new AccountAllowanceApproveTransaction()
          .approveHbarAllowance('0.0.1234', evmAccount, new Hbar(1))
          .approveTokenAllowance('0.0.777', '0.0.1234', '0.0.9', 10),
    ],
    [
      'change of settings back to 0',
      () =>
        new AccountUpdateTransaction()
          .setAccountId('0.0.1234')
          .setAccountMemo('')
          .setStakedNodeId(0)
          .setDeclineStakingReward(false)
          .setMaxAutomaticTokenAssociations(-1),
    ],
    [
      'association',
      () =>
        new TokenAssociateTransaction()
          .setAccountId('0.0.1234')
          .setTokenIds(['0.0.777', '0.0.778']),
    ],
    [
      'long message with a fee limit',
      () =>
        new TopicMessageSubmitTransaction()
          .setTopicId('0.0.42')
          .setMessage('A'.repeat(3000))
          .addCustomFeeLimit(
            new CustomFeeLimit()
              .setAccountId('0.0.1234')
              .setFees([
                new CustomFixedFee()
                  .setAmount(7)
                  .setDenominatingTokenId('0.0.9'),
              ]),
          ),
    ],
    [
      'scheduled transfer',
      () =>
        new ScheduleCreateTransaction()
          .setScheduledTransaction(
            send()
              .addHbarTransfer('0.0.1234', new Hbar(-1))
              .addHbarTransfer(evmAccount, new Hbar(1)),
          )
          .setPayerAccountId(AccountId.fromString('0.0.1234')),
    ],
    [
      'burn',
      () =>
        new TokenBurnTransaction().setTokenId('0.0.777').setSerials([1, 300]),
    ],
  ])('takes a normal %s, open and final', (_name, build) => {
    [build(), final(build())].forEach(tx => {
      const bytes = tx.toBytes();
      expect(getHederaUnclearReason(Transaction.fromBytes(bytes))).toBeNull();
      expect(review(bytes).blocked).toBe(false);
    });
  });

  it('shows the address of a contract in a type it does not check', () => {
    const r = review(
      final(
        new ContractDeleteTransaction()
          .setContractId(evmContract)
          .setTransferAccountId('0.0.1234'),
      ).toBytes(),
    );
    expect(r).toMatchObject({level: 'danger', blocked: false});
    expect(r.rows[0].value).toContain(EVM_ADDRESS);
  });
});

describe('reviewHederaRequest (hedera_signAndExecuteQuery)', () => {
  const review = query =>
    reviewHederaRequest('hedera_signAndExecuteQuery', {
      signerAccountId: SIGNER,
      query: b64(query.toBytes()),
    });
  const row = (r, label) => r.rows.find(x => x.label === label)?.value;

  it('shows what a query reads and that the wallet pays its fee', () => {
    const r = review(new AccountBalanceQuery().setAccountId('0.0.9'));
    expect(row(r, 'Query')).toBe('Account balance');
    expect(row(r, 'Account')).toBe('0.0.9');
    expect(row(r, 'Query fee')).toBe('Paid by you, up to 1 HBAR');
    expect(r.level).toBe('warn');
    expect(r.blocked).toBe(false);
  });

  it('names the contract a read-only contract call reads', () => {
    const r = review(new ContractCallQuery().setContractId('0.0.77').setGas(1));
    expect(row(r, 'Query')).toBe('Contract call (read only)');
    expect(row(r, 'Contract')).toBe('0.0.77');
  });

  it('marks a query it cannot read as danger', () => {
    const r = reviewHederaRequest('hedera_signAndExecuteQuery', {
      query: 'bm9wZQ==',
    });
    expect(r.level).toBe('danger');
    expect(r.blocked).toBe(false);
  });
});
