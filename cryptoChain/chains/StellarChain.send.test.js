/**
 * StellarChain.send: a payment is signed once, and a retry after an attempt
 * that got no answer submits the same signed transaction instead of a second
 * payment. A payment without a memo to an account that says it needs one
 * (SEP-29) is refused by the fee estimate and by the send.
 *
 * Runner: node-env jest config (image moduleNameMapper).
 */
import axios from 'axios';
import * as StellarSdk from '@stellar/stellar-sdk';
import {Buffer} from 'buffer';
import {StellarChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/StellarChain';

jest.mock('dok-wallet-blockchain-networks/config/config', () => ({
  config: {
    get STELLAR_NETWORK() {
      return require('@stellar/stellar-sdk').Networks.TESTNET;
    },
  },
}));
jest.mock('stellar-hd-wallet', () => ({}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getRPCUrl: jest.fn(() => 'https://horizon.test'),
}));
jest.mock('dok-wallet-blockchain-networks/helper', () => ({
  getExplorerTxUrl: jest.fn(),
  isValidStringWithValue: jest.fn(
    value => typeof value === 'string' && !!value,
  ),
}));

const wallet = StellarSdk.Keypair.fromRawEd25519Seed(Buffer.alloc(32, 7));
const other = StellarSdk.Keypair.fromRawEd25519Seed(
  Buffer.alloc(32, 8),
).publicKey();
// Each test sends its own amount: unfinished sends are remembered by what
// they send.
let nextAmount = 1;
const payment = (extra = {}) => ({
  to: other,
  from: wallet.publicKey(),
  amount: String(nextAmount++),
  privateKey: wallet.secret(),
  transactionFee: '0.00001',
  ...extra,
});
const notFound = () =>
  Object.assign(new Error('404'), {response: {status: 404}});
const submitted = () => axios.post.mock.calls.map(call => call[1]);

// What the network keeps back for each entry of an account, in stroops.
let baseReserve;
beforeEach(() => {
  baseReserve = async () => ({records: [{base_reserve_in_stroops: 5000000}]});
  jest.spyOn(StellarSdk.Horizon.Server.prototype, 'ledgers').mockReturnValue({
    order: () => ({limit: () => ({call: () => baseReserve()})}),
  });
});

// Horizon's fee_stats: what the payments of the last ledgers were charged.
const feeStats = (p95 = '100') => ({
  last_ledger_base_fee: '100',
  fee_charged: {p50: '100', p95},
});

describe('StellarChain.send', () => {
  let sequence;
  beforeEach(() => {
    jest.useFakeTimers({now: new Date('2026-12-14T10:00:00Z')});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    sequence = 100;
    jest
      .spyOn(StellarSdk.Horizon.Server.prototype, 'feeStats')
      .mockResolvedValue(feeStats());
    jest
      .spyOn(StellarSdk.Horizon.Server.prototype, 'loadAccount')
      .mockImplementation(
        async id => new StellarSdk.Account(id, String(sequence++)),
      );
    jest.spyOn(axios, 'post').mockResolvedValue({data: {id: 'TXID'}});
    jest.spyOn(axios, 'get').mockRejectedValue(notFound());
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('sends a payment and returns its id', async () => {
    await expect(StellarChain().send(payment())).resolves.toBe('TXID');
    expect(axios.post).toHaveBeenCalledTimes(1);
    expect(axios.get).not.toHaveBeenCalled();
  });

  const signedFee = () =>
    StellarSdk.TransactionBuilder.fromXDR(
      new URLSearchParams(submitted()[0]).get('tx'),
      StellarSdk.Networks.TESTNET,
    ).fee;

  it('signs the fee that was shown, not one that is asked again', async () => {
    StellarSdk.Horizon.Server.prototype.feeStats.mockResolvedValue(
      feeStats('50000'),
    );
    await StellarChain().send(payment({transactionFee: '0.0000123'}));
    expect(signedFee()).toBe('123');
  });

  it.each([undefined, null, '', '0', 'abc', '-0.00001', '0.00000001'])(
    'signs nothing when no usable fee was shown (%p)',
    async transactionFee => {
      await expect(
        StellarChain().send(payment({transactionFee})),
      ).rejects.toMatchObject({userTitle: 'Network fee changed'});
      expect(axios.post).not.toHaveBeenCalled();
    },
  );

  it('submits the same signed transaction again after an attempt with no answer', async () => {
    const args = payment();
    axios.post.mockRejectedValueOnce(new Error('network error'));
    await expect(StellarChain().send(args)).rejects.toMatchObject({
      maybeSent: true,
    });
    await expect(StellarChain().send(args)).resolves.toBe('TXID');
    const [first, second] = submitted();
    expect(second).toBe(first);
    // Asked Horizon about the first attempt before submitting again.
    expect(axios.get).toHaveBeenCalledTimes(1);
    expect(axios.get.mock.calls[0][0]).toMatch(
      /^https:\/\/horizon\.test\/transactions\/[0-9a-f]{64}$/,
    );
  });

  const alreadySent = {
    userTitle: 'Already sent',
    message:
      'This payment is already in your history. Press Send again to make another one.',
  };

  it('says the payment is already sent, and sends nothing, when the first attempt has landed', async () => {
    const args = payment();
    axios.post.mockRejectedValueOnce(new Error('timeout'));
    await StellarChain()
      .send(args)
      .catch(() => {});
    axios.get.mockResolvedValueOnce({data: {id: 'LANDED', successful: true}});
    const error = await StellarChain()
      .send(args)
      .catch(e => e);
    expect(error).toMatchObject(alreadySent);
    expect(error.sentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(error.maybeSent).toBeUndefined();
    expect(axios.post).toHaveBeenCalledTimes(1);
  });

  it('signs a new payment on the press after "Already sent"', async () => {
    const args = payment();
    axios.post.mockRejectedValueOnce(new Error('timeout'));
    await StellarChain()
      .send(args)
      .catch(() => {});
    axios.get.mockResolvedValueOnce({data: {id: 'LANDED', successful: true}});
    await expect(StellarChain().send(args)).rejects.toMatchObject(alreadySent);
    await expect(StellarChain().send(args)).resolves.toBe('TXID');
    const [first, second] = submitted();
    expect(second).not.toBe(first);
  });

  it('looks up a landed first attempt even when the receiving account cannot be read now', async () => {
    const args = payment();
    axios.post.mockRejectedValueOnce(new Error('timeout'));
    await StellarChain()
      .send(args)
      .catch(() => {});
    StellarSdk.Horizon.Server.prototype.loadAccount.mockRejectedValue(
      new Error('network error'),
    );
    axios.get.mockResolvedValueOnce({data: {id: 'LANDED', successful: true}});
    await expect(StellarChain().send(args)).rejects.toMatchObject(alreadySent);
    expect(axios.post).toHaveBeenCalledTimes(1);
  });

  it('signs a new transaction only once the first can no longer land', async () => {
    const args = payment();
    axios.post.mockRejectedValueOnce(new Error('timeout'));
    await StellarChain()
      .send(args)
      .catch(() => {});
    // Still inside its time bound plus the reporting margin: same bytes.
    jest.advanceTimersByTime(45 * 1000);
    axios.post.mockRejectedValueOnce(new Error('tx_too_late'));
    await StellarChain()
      .send(args)
      .catch(() => {});
    // Well past it, and Horizon never saw it: a new transaction.
    jest.advanceTimersByTime(30 * 1000);
    await expect(StellarChain().send(args)).resolves.toBe('TXID');
    const [first, second, third] = submitted();
    expect(second).toBe(first);
    expect(third).not.toBe(first);
  });

  it('signs a new transaction when the first one failed on the ledger', async () => {
    const args = payment();
    axios.post.mockRejectedValueOnce(new Error('timeout'));
    await StellarChain()
      .send(args)
      .catch(() => {});
    axios.get.mockResolvedValueOnce({data: {id: 'X', successful: false}});
    await StellarChain().send(args);
    const [first, second] = submitted();
    expect(second).not.toBe(first);
  });

  it('signs nothing while Horizon cannot be asked about the first attempt', async () => {
    const args = payment();
    axios.post.mockRejectedValueOnce(new Error('timeout'));
    await StellarChain()
      .send(args)
      .catch(() => {});
    axios.get.mockRejectedValueOnce(new Error('network error'));
    await expect(StellarChain().send(args)).rejects.toMatchObject({
      maybeSent: true,
    });
    expect(axios.post).toHaveBeenCalledTimes(1);
  });

  const horizonRefusal = code =>
    Object.assign(new Error('400'), {
      response: {
        status: 400,
        data: {extras: {result_codes: {transaction: code}}},
      },
    });

  it('does not say maybe sent for a payment Horizon refused', async () => {
    axios.post.mockRejectedValueOnce(horizonRefusal('tx_insufficient_balance'));
    await expect(StellarChain().send(payment())).resolves.toBeUndefined();
  });

  it('forgets a payment Horizon refused: the next press signs a new one and looks nothing up', async () => {
    const args = payment();
    axios.post.mockRejectedValueOnce(horizonRefusal('tx_insufficient_fee'));
    await StellarChain().send(args);
    axios.get.mockRejectedValue(new Error('network error'));
    await expect(StellarChain().send(args)).resolves.toBe('TXID');
    const [first, second] = submitted();
    expect(second).not.toBe(first);
    expect(axios.get).not.toHaveBeenCalled();
  });

  // The first answer was lost, so the first copy may have landed: a refusal
  // of the second one says nothing about it.
  it('keeps a payment refused only after an answer was lost', async () => {
    const args = payment();
    axios.post.mockRejectedValueOnce(new Error('timeout'));
    await StellarChain()
      .send(args)
      .catch(() => {});
    axios.post.mockRejectedValueOnce(horizonRefusal('tx_insufficient_fee'));
    await StellarChain().send(args);
    axios.get.mockResolvedValueOnce({data: {id: 'X', successful: true}});
    await expect(StellarChain().send(args)).rejects.toMatchObject(alreadySent);
    expect(axios.post).toHaveBeenCalledTimes(2);
  });

  // The number may have been used by this payment's own earlier copy.
  it('says maybe sent for a used sequence number', async () => {
    axios.post.mockRejectedValueOnce(horizonRefusal('tx_bad_seq'));
    await expect(StellarChain().send(payment())).rejects.toMatchObject({
      maybeSent: true,
    });
  });

  it('does not say maybe sent when nothing was signed', async () => {
    StellarSdk.Horizon.Server.prototype.loadAccount.mockRejectedValueOnce(
      new Error('network error'),
    );
    await expect(StellarChain().send(payment())).resolves.toBeUndefined();
  });

  it('signs a fresh transaction for the same payment after a clear success', async () => {
    const args = payment();
    await StellarChain().send(args);
    await StellarChain().send(args);
    const [first, second] = submitted();
    expect(second).not.toBe(first);
    expect(axios.get).not.toHaveBeenCalled();
  });
});

// SEP-29: an account that needs a memo on every payment says so in its data
// entry config.memo_required ("1", base64 "MQ==").
describe('StellarChain: the same payment sent again while another send still waits', () => {
  let sequence;
  beforeEach(() => {
    jest.useFakeTimers({
      now: new Date('2026-12-14T10:00:00Z'),
      doNotFake: ['setImmediate'],
    });
    jest.spyOn(console, 'error').mockImplementation(() => {});
    sequence = 100;
    jest
      .spyOn(StellarSdk.Horizon.Server.prototype, 'feeStats')
      .mockResolvedValue(feeStats());
    jest
      .spyOn(StellarSdk.Horizon.Server.prototype, 'loadAccount')
      .mockImplementation(
        async id => new StellarSdk.Account(id, String(sequence++)),
      );
    jest.spyOn(axios, 'post').mockResolvedValue({data: {id: 'TXID'}});
    jest.spyOn(axios, 'get').mockRejectedValue(notFound());
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });
  // An answer the test gives later.
  const hold = request => {
    let answer;
    request.mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          answer = {resolve, reject};
        }),
    );
    return () => answer;
  };
  const untilCalled = async (request, count) => {
    while (request.mock.calls.length < count) {
      await new Promise(resolve => setImmediate(resolve));
    }
  };

  it('keeps the newer copy when an older look-up answers late', async () => {
    const args = payment();
    axios.post.mockRejectedValueOnce(new Error('timeout'));
    await StellarChain()
      .send(args)
      .catch(() => {});
    // The first can no longer land. Two presses look it up; one is slow.
    jest.advanceTimersByTime(90 * 1000);
    const slowLookup = hold(axios.get);
    const slow = StellarChain().send(args);
    await untilCalled(axios.get, 1);
    axios.post.mockRejectedValueOnce(new Error('timeout'));
    await expect(StellarChain().send(args)).rejects.toMatchObject({
      maybeSent: true,
    });
    slowLookup().reject(notFound());
    await expect(slow).resolves.toBe('TXID');
    const [first, second, third] = submitted();
    expect(second).not.toBe(first);
    expect(third).toBe(second);
  });

  it('sends one payment for two presses that sign at the same time', async () => {
    const args = payment();
    const older = hold(axios.post);
    const first = StellarChain().send(args);
    const second = StellarChain().send(args);
    await untilCalled(axios.post, 2);
    expect(submitted()[1]).toBe(submitted()[0]);
    older().resolve({data: {id: 'TXID'}});
    await expect(first).resolves.toBe('TXID');
    await expect(second).resolves.toBe('TXID');
  });

  it('still says maybe sent for a lost answer after the other press got its own', async () => {
    const args = payment();
    const older = hold(axios.post);
    const first = StellarChain()
      .send(args)
      .catch(e => e);
    await untilCalled(axios.post, 1);
    await expect(StellarChain().send(args)).resolves.toBe('TXID');
    older().reject(new Error('timeout'));
    await expect(first).resolves.toMatchObject({maybeSent: true});
  });
});

describe('StellarChain memo required by the receiver', () => {
  const flagged = id =>
    Object.assign(new StellarSdk.Account(id, '1'), {
      data_attr: {'config.memo_required': 'MQ=='},
    });
  let loadAccount;
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest
      .spyOn(StellarSdk.Horizon.Server.prototype, 'feeStats')
      .mockResolvedValue(feeStats());
    loadAccount = jest
      .spyOn(StellarSdk.Horizon.Server.prototype, 'loadAccount')
      .mockImplementation(async id =>
        id === other ? flagged(id) : new StellarSdk.Account(id, '1'),
      );
    jest.spyOn(axios, 'post').mockResolvedValue({data: {id: 'TXID'}});
    jest.spyOn(axios, 'get').mockRejectedValue(notFound());
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const needsMemo = {
    userTitle: 'This address needs a memo',
    message: expect.stringMatching(/^The receiving address needs a memo/),
  };

  it('refuses a send without a memo, before anything is signed', async () => {
    for (const memo of [undefined, '']) {
      await expect(StellarChain().send(payment({memo}))).rejects.toMatchObject(
        needsMemo,
      );
    }
    expect(axios.post).not.toHaveBeenCalled();
  });

  it('checks again before signing a replacement for an attempt that is over', async () => {
    const args = payment();
    loadAccount.mockImplementation(async id => new StellarSdk.Account(id, '1'));
    axios.post.mockRejectedValueOnce(new Error('timeout'));
    await StellarChain()
      .send(args)
      .catch(() => {});
    // The receiver starts asking for a memo; the first attempt failed.
    loadAccount.mockImplementation(async id =>
      id === other ? flagged(id) : new StellarSdk.Account(id, '1'),
    );
    axios.get.mockResolvedValueOnce({data: {id: 'X', successful: false}});
    await expect(StellarChain().send(args)).rejects.toMatchObject(needsMemo);
    expect(axios.post).toHaveBeenCalledTimes(1);
  });

  it('sends with a memo', async () => {
    await expect(StellarChain().send(payment({memo: '12345'}))).resolves.toBe(
      'TXID',
    );
  });

  it('refuses the fee estimate without a memo, and gives it with one', async () => {
    await expect(
      StellarChain().getEstimateFee({toAddress: other}),
    ).rejects.toMatchObject(needsMemo);
    await expect(
      StellarChain().getEstimateFee({toAddress: other, memo: '12345'}),
    ).resolves.toEqual({fee: '0.00001'});
  });

  it('sends to an account Horizon does not know yet (a new account)', async () => {
    loadAccount.mockImplementation(async id => {
      if (id === other) {
        throw new StellarSdk.NotFoundError('Not Found', {status: 404});
      }
      return new StellarSdk.Account(id, '1');
    });
    await expect(StellarChain().send(payment())).resolves.toBe('TXID');
    await expect(
      StellarChain().getEstimateFee({toAddress: other, amount: '1'}),
    ).resolves.toEqual({fee: '0.00001'});
  });

  it('gives no estimate while the receiving account cannot be read', async () => {
    loadAccount.mockRejectedValue(new Error('network error'));
    await expect(
      StellarChain().getEstimateFee({toAddress: other}),
    ).rejects.toThrow('network error');
  });
});

describe('StellarChain receiver that cannot be looked up', () => {
  const operationOf = xdr =>
    StellarSdk.TransactionBuilder.fromXDR(
      new URLSearchParams(xdr).get('tx'),
      StellarSdk.Networks.TESTNET,
    ).operations[0].type;
  let receiver;
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest
      .spyOn(StellarSdk.Horizon.Server.prototype, 'feeStats')
      .mockResolvedValue(feeStats());
    jest
      .spyOn(StellarSdk.Horizon.Server.prototype, 'loadAccount')
      .mockImplementation(async id =>
        id === wallet.publicKey()
          ? new StellarSdk.Account(id, '1')
          : receiver(),
      );
    jest.spyOn(axios, 'post').mockResolvedValue({data: {id: 'TXID'}});
  });
  afterEach(() => jest.restoreAllMocks());

  it('is created only when the ledger does not know it', async () => {
    receiver = () => {
      throw notFound();
    };
    await StellarChain().send(payment());
    expect(operationOf(submitted()[0])).toBe('createAccount');
  });

  it('gets nothing while Horizon does not answer', async () => {
    receiver = () => {
      throw Object.assign(new Error('504'), {response: {status: 504}});
    };
    // With a memo nothing else reads the receiving account first.
    await StellarChain()
      .send(payment({memo: 'x'}))
      .catch(() => {});
    expect(axios.post).not.toHaveBeenCalled();
  });
});

describe('StellarChain: what an account must keep', () => {
  const me = wallet.publicKey();
  const account = extra => ({
    balances: [{asset_type: 'native', balance: '10.0000000'}],
    subentry_count: 0,
    num_sponsoring: 0,
    num_sponsored: 0,
    ...extra,
  });
  let accounts;
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    accounts = {[me]: account(), [other]: account()};
    jest
      .spyOn(StellarSdk.Horizon.Server.prototype, 'feeStats')
      .mockResolvedValue(feeStats());
    jest
      .spyOn(StellarSdk.Horizon.Server.prototype, 'loadAccount')
      .mockImplementation(async id => {
        if (!accounts[id]) {
          throw notFound();
        }
        return accounts[id];
      });
  });
  afterEach(() => jest.restoreAllMocks());

  it.each([
    ['a plain account', {}, '1'],
    ['two trust lines and an offer', {subentry_count: 3}, '2.5'],
    ['entries it pays for others', {num_sponsoring: 2}, '2'],
    ['entries others pay for', {subentry_count: 2, num_sponsored: 2}, '1'],
    [
      'XLM that an open offer sells',
      {
        subentry_count: 1,
        balances: [
          {asset_type: 'credit_alphanum4', selling_liabilities: '9.0000000'},
          {
            asset_type: 'native',
            balance: '10.0000000',
            selling_liabilities: '2.5000000',
          },
        ],
      },
      '4',
    ],
  ])('counts %s', async (_, extra, minimum) => {
    accounts[me] = account(extra);
    await expect(StellarChain().getMinimumBalance({address: me})).resolves.toBe(
      minimum,
    );
    await expect(
      StellarChain().getEstimateFee({
        fromAddress: me,
        toAddress: other,
        amount: '1',
      }),
    ).resolves.toEqual({
      fee: '0.00001',
      minimumBalance: minimum,
      spendableBalance: String(10 - Number(minimum)),
    });
  });

  // A busy network takes the payments that offer most. It charges only what is
  // needed, so the offer is the most the payment can cost.
  it.each([
    ['100', '0.00001'],
    ['6649', '0.0006649'],
    ['90000000', '0.1'],
    [undefined, '0.00001'],
    ['50', '0.00001'],
  ])('offers what others were charged (%s stroops)', async (p95, fee) => {
    const stats = feeStats(p95);
    if (p95 === undefined) {
      delete stats.fee_charged;
    }
    StellarSdk.Horizon.Server.prototype.feeStats.mockResolvedValue(stats);
    await expect(
      StellarChain().getEstimateFee({
        fromAddress: me,
        toAddress: other,
        amount: '1',
      }),
    ).resolves.toMatchObject({fee});
  });

  it('is nothing for an account that does not exist yet', async () => {
    delete accounts[me];
    await expect(StellarChain().getMinimumBalance({address: me})).resolves.toBe(
      '0',
    );
  });

  it('is an error, not zero, while the account cannot be read', async () => {
    StellarSdk.Horizon.Server.prototype.loadAccount.mockRejectedValue(
      new Error('network error'),
    );
    await expect(
      StellarChain().getMinimumBalance({address: me}),
    ).rejects.toThrow('network error');
  });

  it('follows the reserve of the network, and takes 0.5 when it is unknown', async () => {
    baseReserve = async () => ({
      records: [{base_reserve_in_stroops: 10000000}],
    });
    await expect(StellarChain().getMinimumBalance({address: me})).resolves.toBe(
      '2',
    );
    baseReserve = async () => {
      throw new Error('no answer');
    };
    await expect(StellarChain().getMinimumBalance({address: me})).resolves.toBe(
      '1',
    );
  });

  it('never gives a negative amount to send', async () => {
    accounts[me] = account({
      balances: [{asset_type: 'native', balance: '0.5000000'}],
    });
    await expect(
      StellarChain().getEstimateFee({
        fromAddress: me,
        toAddress: other,
        amount: '1',
      }),
    ).resolves.toMatchObject({spendableBalance: '0'});
  });

  it('refuses less than a new account must hold', async () => {
    delete accounts[other];
    const estimate = amount =>
      StellarChain().getEstimateFee({
        fromAddress: me,
        toAddress: other,
        amount,
      });
    await expect(estimate('0.9999999')).rejects.toThrow(
      'The receiving address is not active yet: the first payment to it must be at least 1 XLM.',
    );
    await expect(estimate('1')).resolves.toMatchObject({fee: '0.00001'});
    // The fee lowers it below that.
    accounts[me] = account({
      balances: [{asset_type: 'native', balance: '2.0000050'}],
    });
    await expect(estimate('1.000001')).rejects.toThrow(
      /at least 1 XLM. This account can send 0\.999995 XLM/,
    );
  });
});
