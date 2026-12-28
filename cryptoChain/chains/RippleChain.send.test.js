/**
 * RippleChain.send: a memo that is not a destination tag is refused, a
 * payment is signed once and the same signed transaction is submitted again
 * on a retry (a new one only once the node and the local clock both say the
 * first can no longer land), and a transaction the ledger included but
 * failed is not a success.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/RippleChain.send.test.js
 */
import {RippleChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/RippleChain';

// What the ledger says of a transaction or a history, and of each account.
const mockLookup = jest.fn();
let mockAccounts = {};
let mockInfo;
const mockClient = {
  connect: jest.fn(async () => {}),
  isConnected: jest.fn(() => true),
  autofill: jest.fn(),
  submitAndWait: jest.fn(),
  request: jest.fn(async arg => {
    if (arg.command === 'server_info') {
      return {result: {info: mockInfo}};
    }
    if (arg.command !== 'account_info') {
      return mockLookup(arg);
    }
    const account = mockAccounts[arg.account];
    if (account instanceof Error) {
      throw account;
    }
    if (!account) {
      throw Object.assign(new Error('Account not found.'), {
        data: {error: 'actNotFound'},
      });
    }
    return {result: {account_data: account}};
  }),
  getLedgerIndex: jest.fn(),
  on: jest.fn(),
};
let mockSequence = 100;
let mockNow = 0;
const START = Date.parse('2026-12-21T10:00:00Z');
jest.mock('xrpl', () => ({
  Client: jest.fn(() => mockClient),
  hashes: {
    hashSignedTx: jest.fn(tx => `HASH-${tx.Sequence}`),
  },
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getRPCUrl: jest.fn(() => 'wss://xrpl.test'),
}));
jest.mock('dok-wallet-blockchain-networks/helper', () => ({
  convertToSmallAmount: jest.fn((value, decimals) =>
    Math.round(Number(value) * 10 ** decimals),
  ),
  getExplorerTxUrl: jest.fn(),
  validateNumber: jest.fn(),
}));

const privateKey = '00' + '11'.repeat(32);
const publicKey =
  '034F355BDCB7CC0AF728EF3CCEB9615D90684BB5B2CA5F859AB0F0B704075871AA';
const FROM = 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe';
const TO = 'rUn84CUYbNjRoTQ6mSW7BVJPSVJNLb1QLo';
// Each test sends its own amount: unfinished sends are remembered by what
// they send.
let nextAmount = 1;
const payment = (extra = {}) => ({
  to: TO,
  from: FROM,
  amount: String(nextAmount++),
  privateKey,
  publicKey,
  gasFee: '0.000012',
  ...extra,
});
// 10 XRP, one object, and the reserves of the ledger: 1 XRP and 0.2 for each
// object.
const account = extra => ({
  Balance: '10000000',
  OwnerCount: 1,
  Flags: 0,
  ...extra,
});
beforeEach(() => {
  mockAccounts = {[FROM]: account(), [TO]: account()};
  mockInfo = {
    load_factor: 1,
    validated_ledger: {
      base_fee_xrp: 0.00001,
      reserve_base_xrp: 1,
      reserve_inc_xrp: 0.2,
    },
  };
});
const validated = (code = 'tesSUCCESS', hash = 'H') => ({
  result: {hash, validated: true, meta: {TransactionResult: code}},
});
const notFound = () =>
  Object.assign(new Error('Transaction not found.'), {
    data: {error: 'txnNotFound'},
  });

describe('RippleChain.send', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    // Like xrpl.js: a LastLedgerSequence the wallet set is kept.
    mockClient.autofill.mockImplementation(async tx => ({
      LastLedgerSequence: 999,
      ...tx,
      Sequence: mockSequence++,
    }));
    mockClient.submitAndWait.mockResolvedValue(validated());
    mockClient.getLedgerIndex.mockResolvedValue(500);
    mockLookup.mockRejectedValue(notFound());
    mockNow = START;
    jest.spyOn(Date, 'now').mockImplementation(() => mockNow);
  });
  afterEach(() => {
    console.error.mockRestore();
    Date.now.mockRestore();
  });

  describe('destination tag', () => {
    it('refuses a memo that is not a tag, before anything is signed', async () => {
      for (const memo of ['1e3', '-1', '1.5', 'invoice', '4294967296']) {
        await expect(RippleChain().send(payment({memo}))).rejects.toMatchObject(
          {
            userTitle: 'Invalid destination tag',
            message: expect.stringMatching(/whole number from 0/),
          },
        );
      }
      expect(mockClient.autofill).not.toHaveBeenCalled();
      expect(mockClient.submitAndWait).not.toHaveBeenCalled();
    });

    it('sends the tag, 0 included, and no tag for an empty memo', async () => {
      await RippleChain().send(payment({memo: '0'}));
      await RippleChain().send(payment({memo: ' 77 '}));
      await RippleChain().send(payment({memo: ''}));
      await RippleChain().send(payment());
      const tags = mockClient.autofill.mock.calls.map(
        call => call[0].DestinationTag,
      );
      expect(tags).toEqual([0, 77, undefined, undefined]);
    });
  });

  describe('retry after an attempt that got no answer', () => {
    it('submits the same signed transaction again, and signs nothing new', async () => {
      const args = payment();
      mockClient.submitAndWait.mockRejectedValueOnce(
        new Error('socket closed'),
      );
      await expect(RippleChain().send(args)).rejects.toMatchObject({
        maybeSent: true,
      });
      await expect(RippleChain().send(args)).resolves.toEqual(validated());

      expect(mockClient.autofill).toHaveBeenCalledTimes(1);
      expect(mockClient.submitAndWait).toHaveBeenCalledTimes(2);
      const [first, second] = mockClient.submitAndWait.mock.calls.map(
        call => call[0],
      );
      expect(second).toBe(first);
      expect(first.TxnSignature).toEqual(expect.any(String));
    });

    it('says the payment is already sent, and sends nothing, when the first attempt has landed', async () => {
      const args = payment();
      mockClient.submitAndWait.mockRejectedValueOnce(new Error('timeout'));
      await RippleChain()
        .send(args)
        .catch(() => {});
      mockLookup.mockResolvedValueOnce(validated('tesSUCCESS', 'LANDED'));
      const error = await RippleChain()
        .send(args)
        .catch(e => e);
      expect(error).toMatchObject({
        userTitle: 'Already sent',
        message:
          'This payment is already in your history. Press Send again to make another one.',
      });
      expect(error.sentHash).toMatch(/^HASH-/);
      expect(error.maybeSent).toBeUndefined();
      expect(mockClient.submitAndWait).toHaveBeenCalledTimes(1);
      expect(mockClient.autofill).toHaveBeenCalledTimes(1);
    });

    it('signs a new payment on the press after "Already sent"', async () => {
      const args = payment();
      mockClient.submitAndWait.mockRejectedValueOnce(new Error('timeout'));
      await RippleChain()
        .send(args)
        .catch(() => {});
      mockLookup.mockResolvedValueOnce(validated('tesSUCCESS', 'LANDED'));
      await expect(RippleChain().send(args)).rejects.toMatchObject({
        userTitle: 'Already sent',
      });
      await expect(RippleChain().send(args)).resolves.toEqual(validated());
      expect(mockClient.autofill).toHaveBeenCalledTimes(2);
      expect(mockClient.submitAndWait).toHaveBeenCalledTimes(2);
    });

    it('signs a new payment when the first attempt failed on the ledger', async () => {
      const args = payment();
      mockClient.submitAndWait.mockRejectedValueOnce(new Error('timeout'));
      await RippleChain()
        .send(args)
        .catch(() => {});
      mockLookup.mockResolvedValueOnce(
        validated('tecUNFUNDED_PAYMENT', 'FAILED'),
      );
      await expect(RippleChain().send(args)).resolves.toEqual(validated());
      expect(mockClient.autofill).toHaveBeenCalledTimes(2);
    });

    it('lets a payment land only within 20 ledgers of the one it was signed at', async () => {
      await RippleChain().send(payment());
      expect(mockClient.autofill.mock.calls[0][0].LastLedgerSequence).toBe(520);
    });

    // 21 ledgers (500 to 520) at 5 s each, plus a minute.
    const LEDGER_WINDOW_MS = 21 * 5000 + 60000;

    it('signs a new transaction only once the node and the clock both say the first can no longer land', async () => {
      const args = payment();
      mockClient.submitAndWait.mockRejectedValueOnce(new Error('timeout'));
      await RippleChain()
        .send(args)
        .catch(() => {});
      mockClient.getLedgerIndex.mockResolvedValue(521); // past LastLedgerSequence
      mockNow = START + LEDGER_WINDOW_MS;
      await RippleChain().send(args);
      expect(mockClient.autofill).toHaveBeenCalledTimes(2);
      const [first, second] = mockClient.submitAndWait.mock.calls.map(
        call => call[0],
      );
      expect(second.Sequence).not.toBe(first.Sequence);
    });

    it('keeps the first transaction while the clock says its ledgers can still be open', async () => {
      const args = payment();
      mockClient.submitAndWait.mockRejectedValueOnce(new Error('timeout'));
      await RippleChain()
        .send(args)
        .catch(() => {});
      // The node reports a ledger far past the last one, right away.
      mockClient.getLedgerIndex.mockResolvedValue(100000);
      mockNow = START + LEDGER_WINDOW_MS - 1;
      await RippleChain().send(args);
      expect(mockClient.autofill).toHaveBeenCalledTimes(1);
      const [first, second] = mockClient.submitAndWait.mock.calls.map(
        call => call[0],
      );
      expect(second).toBe(first);
    });

    it('keeps the first transaction while the node says it can still land', async () => {
      const args = payment();
      mockClient.submitAndWait.mockRejectedValueOnce(new Error('timeout'));
      await RippleChain()
        .send(args)
        .catch(() => {});
      mockClient.getLedgerIndex.mockResolvedValue(520);
      mockNow = START + 10 * LEDGER_WINDOW_MS;
      await RippleChain().send(args);
      expect(mockClient.autofill).toHaveBeenCalledTimes(1);
      expect(mockClient.submitAndWait).toHaveBeenCalledTimes(2);
    });

    it('signs nothing for a network the node fills in, and says why', async () => {
      mockClient.autofill.mockImplementationOnce(async tx => ({
        ...tx,
        Sequence: mockSequence++,
        NetworkID: 21337,
      }));
      await expect(RippleChain().send(payment())).rejects.toMatchObject({
        userTitle: 'Transaction not sent',
        message: expect.stringMatching(/network ID 21337.*It was not signed/),
      });
      expect(mockClient.submitAndWait).not.toHaveBeenCalled();
    });

    it('signs nothing while the ledger cannot be asked about the first attempt', async () => {
      const args = payment();
      mockClient.submitAndWait.mockRejectedValueOnce(new Error('timeout'));
      await RippleChain()
        .send(args)
        .catch(() => {});
      mockLookup.mockRejectedValueOnce(new Error('websocket down'));
      await expect(RippleChain().send(args)).rejects.toMatchObject({
        maybeSent: true,
      });
      expect(mockClient.autofill).toHaveBeenCalledTimes(1);
      expect(mockClient.submitAndWait).toHaveBeenCalledTimes(1);
    });

    it('signs no second payment when the first lands just before its last ledger has closed', async () => {
      const args = payment();
      mockClient.submitAndWait.mockRejectedValueOnce(new Error('timeout'));
      await RippleChain()
        .send(args)
        .catch(() => {});
      mockNow = START + LEDGER_WINDOW_MS;
      let landed = false;
      mockClient.getLedgerIndex.mockImplementation(async () => {
        landed = true;
        return 521;
      });
      mockLookup.mockImplementation(async () => {
        if (landed) {
          return validated();
        }
        throw notFound();
      });
      await expect(RippleChain().send(args)).rejects.toMatchObject({
        userTitle: 'Already sent',
      });
      expect(mockClient.autofill).toHaveBeenCalledTimes(1);
    });

    it('still finds a landed payment when the ledger number cannot be read', async () => {
      const args = payment();
      mockClient.submitAndWait.mockRejectedValueOnce(new Error('timeout'));
      await RippleChain()
        .send(args)
        .catch(() => {});
      mockNow = START + LEDGER_WINDOW_MS;
      mockClient.getLedgerIndex.mockRejectedValue(new Error('timeout'));
      // Not found either: nothing new is signed.
      await expect(RippleChain().send(args)).rejects.toMatchObject({
        maybeSent: true,
      });
      mockLookup.mockResolvedValueOnce(validated());
      await expect(RippleChain().send(args)).rejects.toMatchObject({
        userTitle: 'Already sent',
      });
      expect(mockClient.autofill).toHaveBeenCalledTimes(1);
      expect(mockClient.submitAndWait).toHaveBeenCalledTimes(1);
    });

    // Nothing reached the ledger in these two: the payment is not reported
    // as one that may have been sent.
    const LEDGER_PASSED = new Error(
      "The latest ledger sequence 521 is greater than the transaction's LastLedgerSequence (520).\nPreliminary result: terQUEUED",
    );
    it('does not say maybe sent for a payment the node turned down', async () => {
      mockClient.submitAndWait.mockRejectedValueOnce(
        new Error('Transaction failed, temBAD_FEE: Invalid fee.'),
      );
      const refused = await RippleChain()
        .send(payment())
        .catch(e => e);
      // The user reads why, and that nothing was sent.
      expect(refused).toMatchObject({
        userTitle: 'Transaction not sent',
        message:
          'The XRP network refused this payment (temBAD_FEE: Invalid fee). Nothing was sent.',
      });
      expect(refused.maybeSent).toBeUndefined();
    });

    it('signs a new payment on the press after a refusal, also when that press cannot reach the node', async () => {
      const args = payment();
      mockClient.submitAndWait.mockRejectedValueOnce(
        new Error('Transaction failed, temBAD_FEE: Invalid fee.'),
      );
      await expect(RippleChain().send(args)).rejects.toMatchObject({
        userTitle: 'Transaction not sent',
      });
      // Nothing of this payment is out, so a dropped connection is not
      // "maybe sent".
      mockClient.connect.mockRejectedValueOnce(new Error('websocket down'));
      await expect(RippleChain().send(args)).resolves.toBeUndefined();
      await expect(RippleChain().send(args)).resolves.toEqual(validated());
      expect(mockClient.autofill).toHaveBeenCalledTimes(2);
    });

    it('does not say maybe sent when its last ledger closed without it', async () => {
      mockClient.submitAndWait.mockRejectedValueOnce(LEDGER_PASSED);
      await expect(RippleChain().send(payment())).resolves.toBeUndefined();
      expect(mockLookup).toHaveBeenCalledTimes(1);
    });

    it('returns a payment that landed in its last ledger', async () => {
      const args = payment();
      mockClient.submitAndWait.mockRejectedValueOnce(LEDGER_PASSED);
      mockLookup.mockResolvedValueOnce(validated());
      await expect(RippleChain().send(args)).resolves.toEqual(validated());
      // It is finished: the same payment again is a new one.
      await RippleChain().send(args);
      expect(mockClient.autofill).toHaveBeenCalledTimes(2);
    });

    it('does not say maybe sent when nothing was signed', async () => {
      mockClient.autofill.mockRejectedValueOnce(new Error('timeout'));
      await expect(RippleChain().send(payment())).resolves.toBeUndefined();
    });

    it('signs a fresh transaction for the same payment after a clear success', async () => {
      const args = payment();
      await RippleChain().send(args);
      await RippleChain().send(args);
      expect(mockClient.autofill).toHaveBeenCalledTimes(2);
      expect(mockLookup).not.toHaveBeenCalled();
    });
  });

  describe('the same payment sent again while the first send still waits', () => {
    // A submit whose answer the test gives later.
    const holdSubmit = () => {
      let answer;
      mockClient.submitAndWait.mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            answer = {resolve, reject};
          }),
      );
      return () => answer;
    };
    const untilSubmitted = async count => {
      while (mockClient.submitAndWait.mock.calls.length < count) {
        await new Promise(resolve => setImmediate(resolve));
      }
    };
    const submittedTx = call => mockClient.submitAndWait.mock.calls[call][0];

    it('keeps the newer copy when the older send is refused late', async () => {
      const args = payment();
      const older = holdSubmit();
      const first = RippleChain()
        .send(args)
        .catch(e => e);
      await untilSubmitted(1);
      // The first can no longer land, so the second press signs anew.
      mockClient.getLedgerIndex.mockResolvedValue(521);
      mockNow = START + 60 * 60 * 1000;
      mockClient.submitAndWait.mockRejectedValueOnce(
        new Error('socket closed'),
      );
      await expect(RippleChain().send(args)).rejects.toMatchObject({
        maybeSent: true,
      });
      older().reject(new Error('Transaction failed, temREDUNDANT: refused'));
      await expect(first).resolves.toMatchObject({
        userTitle: 'Transaction not sent',
      });

      await RippleChain().send(args);
      expect(mockClient.autofill).toHaveBeenCalledTimes(2);
      expect(submittedTx(1)).not.toBe(submittedTx(0));
      expect(submittedTx(2)).toBe(submittedTx(1));
    });

    it('sends one payment for two presses that sign at the same time', async () => {
      const args = payment();
      const older = holdSubmit();
      const first = RippleChain().send(args);
      const second = RippleChain().send(args);
      await untilSubmitted(2);
      expect(submittedTx(1)).toBe(submittedTx(0));
      older().resolve(validated());
      await expect(first).resolves.toEqual(validated());
      await expect(second).resolves.toEqual(validated());
    });

    it('still says maybe sent for a lost answer after the other press got its own', async () => {
      const args = payment();
      const older = holdSubmit();
      const first = RippleChain()
        .send(args)
        .catch(e => e);
      await untilSubmitted(1);
      await expect(RippleChain().send(args)).resolves.toEqual(validated());
      older().reject(new Error('socket closed'));
      await expect(first).resolves.toMatchObject({maybeSent: true});
    });
  });

  describe('the ledger’s verdict', () => {
    it('waitForConfirmation reports a transaction that was included but failed', async () => {
      const chain = RippleChain();
      await expect(
        chain.waitForConfirmation({transaction: validated('tesSUCCESS')}),
      ).resolves.toBe(true);
      await expect(
        chain.waitForConfirmation({
          transaction: validated('tecUNFUNDED_PAYMENT', 'FAILED'),
        }),
      ).resolves.toEqual({status: 'failed', hash: 'FAILED'});
      // No result code to read: as before.
      await expect(chain.waitForConfirmation({})).resolves.toBe(true);
      await expect(chain.waitForConfirmation()).resolves.toBe(true);
    });

    it('sendRawTransaction (dApp submit) rejects when the ledger failed it', async () => {
      mockClient.submitAndWait.mockResolvedValueOnce(
        validated('tecNO_DST_INSUF_XRP'),
      );
      await expect(
        RippleChain().sendRawTransaction({
          payload: {
            signTypeData: {
              transaction: {
                tx_json: {
                  TransactionType: 'Payment',
                  Destination: TO,
                  Amount: '1',
                },
              },
            },
          },
          privateKey,
        }),
      ).rejects.toThrow(/tecNO_DST_INSUF_XRP/);
    });

    it('history marks an included but failed transaction as failed', async () => {
      mockLookup.mockResolvedValueOnce({
        result: {
          transactions: [
            {
              hash: 'A',
              validated: true,
              meta: {TransactionResult: 'tesSUCCESS'},
              tx_json: {DeliverMax: '5'},
            },
            {
              hash: 'B',
              validated: true,
              meta: {TransactionResult: 'tecPATH_DRY'},
              tx_json: {DeliverMax: '5'},
            },
            {hash: 'C', validated: true, tx_json: {DeliverMax: '5'}},
          ],
        },
      });
      const history = await RippleChain().getTransactions({address: FROM});
      expect(history.map(item => item.status)).toEqual([
        'SUCCESS',
        'FAIL',
        'SUCCESS',
      ]);
    });
  });

  // Web's xrpl library asks in the old form otherwise, and the answer then has
  // none of the fields read here (tx_json, hash, close_time_iso).
  it('asks for the history in the form it reads', async () => {
    mockLookup.mockResolvedValue({result: {transactions: []}});
    await RippleChain().getTransactions({address: FROM});
    await RippleChain().getTransaction({txHash: 'A'});
    const asked = command =>
      mockLookup.mock.calls.find(([arg]) => arg.command === command)[0];
    expect(asked('account_tx').api_version).toBe(2);
    expect(asked('tx').api_version).toBe(2);
  });

  // Not final before a validated ledger holds it, and then without `meta`.
  it('has no outcome for a payment that is in no validated ledger yet', async () => {
    mockLookup.mockResolvedValue({
      result: {
        tx_json: {
          TransactionType: 'Payment',
          Account: FROM,
          Destination: TO,
          DeliverMax: '5000000',
        },
        validated: false,
      },
    });
    await expect(
      RippleChain().getTransaction({txHash: 'A'}),
    ).resolves.toMatchObject({data: null});
  });

  describe('the amount in the history', () => {
    const PARTIAL_PAYMENT = 0x00020000;
    const TOKEN = {currency: 'USD', issuer: TO, value: '5'};
    const record = ({
      max = '50000000000',
      delivered,
      code = 'tesSUCCESS',
      ...tx
    }) => ({
      hash: 'A',
      validated: true,
      close_time_iso: '2026-12-25T00:00:00Z',
      ledger_index: 1,
      meta: {TransactionResult: code, delivered_amount: delivered},
      tx_json: {Account: TO, Destination: FROM, DeliverMax: max, ...tx},
    });
    const listAmount = async item => {
      mockLookup.mockResolvedValueOnce({
        result: {transactions: [item]},
      });
      const [row] = await RippleChain().getTransactions({address: FROM});
      return row?.amount;
    };
    const detailsAmount = async item => {
      mockLookup
        .mockResolvedValueOnce({result: item})
        .mockResolvedValueOnce({result: {ledger_current_index: 5}});
      return (await RippleChain().getTransaction({txHash: 'A'})).data?.amount;
    };

    it.each([
      [
        'what arrived, not the most a partial payment may deliver',
        {delivered: '1', Flags: PARTIAL_PAYMENT},
        '1',
      ],
      ['a normal payment in full', {delivered: '50000000000'}, '50000000000'],
      [
        'nothing for a partial payment that does not say what arrived',
        {Flags: PARTIAL_PAYMENT},
        '0',
      ],
      [
        'nothing when the ledger does not know what arrived',
        {delivered: 'unavailable', Flags: PARTIAL_PAYMENT},
        '0',
      ],
      ['the exact amount when only the flag is missing', {}, '50000000000'],
      ['no XRP for a payment in a token', {max: TOKEN, delivered: TOKEN}, '0'],
      [
        'no XRP for a token that was not paid out',
        {max: TOKEN, code: 'tecPATH_DRY'},
        '0',
      ],
      [
        'the amount a failed payment tried to send',
        {code: 'tecUNFUNDED_PAYMENT'},
        '50000000000',
      ],
      ['no amount for a transaction that is no payment', {max: null}, '0'],
      [
        'what a deleted account paid out',
        {max: null, delivered: '19000000'},
        '19000000',
      ],
      [
        'no amount when the money did not go to a receiver (a cashed check)',
        {max: null, delivered: '19000000', Destination: undefined},
        '0',
      ],
    ])('shows %s', async (_, fields, amount) => {
      await expect(listAmount(record(fields))).resolves.toBe(amount);
      await expect(detailsAmount(record(fields))).resolves.toBe(amount);
    });

    it('keeps the other rows beside a token payment', async () => {
      mockLookup.mockResolvedValueOnce({
        result: {
          transactions: [
            record({delivered: '7'}),
            record({max: TOKEN, delivered: TOKEN}),
          ],
        },
      });
      const history = await RippleChain().getTransactions({address: FROM});
      expect(history.map(item => item.amount)).toEqual(['7', '0']);
    });
  });
});

describe('RippleChain.getEstimateFee', () => {
  const NEEDS_TAG = 0x00020000;
  const estimate = extra =>
    RippleChain().getEstimateFee({
      fromAddress: FROM,
      toAddress: TO,
      amount: '1',
      ...extra,
    });
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => console.error.mockRestore());

  it('says what the account can send: all but its reserve', async () => {
    await expect(estimate()).resolves.toMatchObject({
      fee: '0.00001',
      minimumBalance: '1.2',
      spendableBalance: '8.8',
    });
    await expect(
      RippleChain().getMinimumBalance({address: FROM}),
    ).resolves.toBe('1.2');
  });

  it('never says less than nothing', async () => {
    mockAccounts[FROM] = account({Balance: '900000'});
    expect((await estimate()).spendableBalance).toBe('0');
  });

  it('takes the usual reserves when the node leaves them out', async () => {
    delete mockInfo.validated_ledger.reserve_base_xrp;
    delete mockInfo.validated_ledger.reserve_inc_xrp;
    expect((await estimate()).minimumBalance).toBe('1.2');
  });

  it('asks 1 XRP, not 10, for an account the ledger does not have', async () => {
    mockAccounts = {[FROM]: account()};
    await expect(estimate({amount: '1'})).resolves.toMatchObject({
      fee: '0.00001',
    });
    await expect(estimate({amount: '0.9'})).rejects.toThrow(
      /greater than or equal to 1 XRP/,
    );
    await expect(RippleChain().getMinimumBalance({address: TO})).resolves.toBe(
      '0',
    );
  });

  // Typed 1.000004 of 1.000005 XRP that can be sent: the fee lowers it below
  // the 1 XRP a new account needs, and the ledger would take the fee only.
  it('counts what is left after the fee for a new account', async () => {
    mockAccounts = {[FROM]: account({Balance: '2200005'})};
    await expect(estimate({amount: '1.000004'})).rejects.toThrow(
      /greater than or equal to 1 XRP.*can send 0\.999995 XRP/,
    );
    mockAccounts = {[FROM]: account({Balance: '2200010'})};
    await expect(estimate({amount: '1.000004'})).resolves.toMatchObject({
      spendableBalance: '1.00001',
    });
  });

  it('does not price a payment as one to a new account when the lookup fails', async () => {
    mockAccounts[TO] = new Error('socket closed');
    await expect(estimate()).rejects.toThrow('socket closed');
  });

  it('refuses a payment without a tag to an account that needs one', async () => {
    mockAccounts[TO] = account({Flags: NEEDS_TAG + 0x00080000});
    const refusal = {userTitle: 'This address needs a destination tag'};
    await expect(estimate()).rejects.toMatchObject(refusal);
    await expect(estimate({memo: ' '})).rejects.toMatchObject(refusal);
    await expect(estimate({memo: '0'})).resolves.toMatchObject({
      fee: '0.00001',
    });
    await expect(RippleChain().send(payment())).rejects.toMatchObject(refusal);
    expect(mockClient.submitAndWait).not.toHaveBeenCalled();
  });
});

// 0 or an empty history would look as if the money was gone.
describe('balance and history', () => {
  const chain = () => RippleChain();
  const refused = error => Object.assign(new Error(error), {data: {error}});

  it('are empty for an account the ledger does not have', async () => {
    mockAccounts = {};
    mockLookup.mockRejectedValue(refused('actNotFound'));
    await expect(chain().getBalance({address: FROM})).resolves.toBe('0');
    await expect(chain().getTransactions({address: FROM})).resolves.toEqual([]);
  });

  it('give the balance in drops', async () => {
    mockAccounts = {[FROM]: {Balance: '20000001'}};
    await expect(chain().getBalance({address: FROM})).resolves.toBe('20000001');
  });

  it('fail without an answer', async () => {
    mockAccounts = {[FROM]: refused('noNetwork')};
    mockLookup.mockRejectedValue(refused('noNetwork'));
    await expect(chain().getBalance({address: FROM})).rejects.toThrow();
    await expect(chain().getTransactions({address: FROM})).rejects.toThrow();
  });
});
