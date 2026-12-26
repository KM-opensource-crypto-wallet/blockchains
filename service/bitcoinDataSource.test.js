/* global Buffer */
import {
  broadcastBitcoinTransaction,
  fetchBitcoinAddressUsage,
} from 'dok-wallet-blockchain-networks/service/bitcoinDataSource';
import {BitcoinFork} from 'dok-wallet-blockchain-networks/service/bitcoinFork/bitcoinFork';
import {
  isElectrumQueryAvailable,
  runElectrumQuery,
} from 'utils/electrumTransport';
import {ELECTRUM_QUERIES} from 'dok-wallet-blockchain-networks/service/electrum';
import {
  fetchBitcoinBalances,
  fetchBitcoinFeeRate,
  fetchBitcoinTransaction,
  fetchBitcoinTransactionDetails,
  fetchBitcoinTransactions,
  fetchBitcoinUTXO,
} from 'dok-wallet-blockchain-networks/service/bitcoinDataSource';

jest.mock('dok-wallet-blockchain-networks/service/dokApi', () => ({
  fetchBitcoinBalances: jest.fn(),
  fetchBitcoinUTXO: jest.fn(),
  fetchBitcoinTransactionDetails: jest.fn(),
}));

jest.mock(
  'dok-wallet-blockchain-networks/service/bitcoinFork/bitcoinFork',
  () => ({
    BitcoinFork: {
      createTransaction: jest.fn(),
      getTransaction: jest.fn(),
      getTransactions: jest.fn(),
      getTransactionFees: jest.fn(),
    },
  }),
);

// The only platform-aware module left; how a query travels is its business.
jest.mock('utils/electrumTransport', () => ({
  isElectrumQueryAvailable: jest.fn(() => true),
  runElectrumQuery: jest.fn(),
}));

// Per-op spies behind the single seam function, so each assertion can still
// talk about "the broadcast call" and "the transaction lookup".
const electrumBroadcastTransaction = jest.fn();
const electrumGetTransaction = jest.fn();

const bitcoin = require('bitcoinjs-lib');

// A real signed-shape tx so broadcastBitcoinTransaction can derive its txid.
const buildTxHex = () => {
  const tx = new bitcoin.Transaction();
  tx.addInput(Buffer.alloc(32, 4), 0);
  tx.addOutput(
    Buffer.concat([
      Buffer.from([0x76, 0xa9, 0x14]),
      Buffer.alloc(20, 5),
      Buffer.from([0x88, 0xac]),
    ]),
    1234,
  );
  return tx.toHex();
};

const TX_HEX = buildTxHex();
const EXPECTED_TXID = bitcoin.Transaction.fromHex(TX_HEX).getId();

// Bitcoin Core's two wordings for the same reject reason.
const MISSING_INPUTS_MESSAGES = [
  'bad-txns-inputs-missingorspent',
  'Missing inputs',
];

beforeEach(() => {
  jest.clearAllMocks();
  isElectrumQueryAvailable.mockReturnValue(true);
  runElectrumQuery.mockImplementation((op, payload) => {
    if (op === 'broadcast') {
      return electrumBroadcastTransaction(payload);
    }
    if (op === 'transaction') {
      return electrumGetTransaction(payload);
    }
    return Promise.reject(new Error(`unexpected op ${op}`));
  });
  electrumGetTransaction.mockResolvedValue(null);
  BitcoinFork.createTransaction.mockResolvedValue(null);
});

describe('broadcastBitcoinTransaction missing-inputs recovery', () => {
  it.each(MISSING_INPUTS_MESSAGES)(
    'returns the txid for "%s" once the tx is confirmed on-network',
    async message => {
      electrumBroadcastTransaction.mockRejectedValue(new Error(message));
      electrumGetTransaction.mockResolvedValue({hash: EXPECTED_TXID});

      await expect(broadcastBitcoinTransaction({txHex: TX_HEX})).resolves.toBe(
        EXPECTED_TXID,
      );
      // Recognised as already landed, so no pointless re-broadcast.
      expect(BitcoinFork.createTransaction).not.toHaveBeenCalled();
      expect(electrumGetTransaction).toHaveBeenCalledWith({
        transactionId: EXPECTED_TXID,
      });
    },
  );

  it('throws for a double spend, where the tx is NOT on the network', async () => {
    // The dangerous case: same reject message, but our tx never landed --
    // a conflicting tx spent the inputs. Reporting success here would tell
    // the user a payment went through that will never confirm.
    electrumBroadcastTransaction.mockRejectedValue(
      new Error('bad-txns-inputs-missingorspent'),
    );
    electrumGetTransaction.mockResolvedValue(null);

    await expect(broadcastBitcoinTransaction({txHex: TX_HEX})).rejects.toThrow(
      /bad-txns-inputs-missingorspent|Bitcoin broadcast failed/,
    );
    // Unconfirmable, so the existing API fallback still gets its attempt.
    expect(BitcoinFork.createTransaction).toHaveBeenCalled();
  });

  it('does not mask the broadcast error when the lookup itself throws', async () => {
    electrumBroadcastTransaction.mockRejectedValue(
      new Error('bad-txns-inputs-missingorspent'),
    );
    electrumGetTransaction.mockRejectedValue(new Error('electrum unreachable'));
    BitcoinFork.getTransaction.mockRejectedValue(new Error('api unreachable'));

    await expect(broadcastBitcoinTransaction({txHex: TX_HEX})).rejects.toThrow(
      /bad-txns-inputs-missingorspent|Bitcoin broadcast failed/,
    );
  });

  it('recovers on the API leg too when the tx is on-network', async () => {
    electrumBroadcastTransaction.mockRejectedValue(new Error('some other'));
    BitcoinFork.createTransaction.mockRejectedValue(
      new Error('Missing inputs'),
    );
    electrumGetTransaction.mockResolvedValue({hash: EXPECTED_TXID});

    await expect(broadcastBitcoinTransaction({txHex: TX_HEX})).resolves.toBe(
      EXPECTED_TXID,
    );
  });
});

describe('broadcastBitcoinTransaction existing behaviour', () => {
  it('treats an already-known rejection as success without any lookup', async () => {
    electrumBroadcastTransaction.mockRejectedValue(
      new Error('txn-already-known'),
    );

    await expect(broadcastBitcoinTransaction({txHex: TX_HEX})).resolves.toBe(
      EXPECTED_TXID,
    );
    // Unambiguous message, so it must short-circuit before the lookup.
    expect(electrumGetTransaction).not.toHaveBeenCalled();
  });

  it('returns the txid from a successful electrum broadcast', async () => {
    electrumBroadcastTransaction.mockResolvedValue(EXPECTED_TXID);

    await expect(broadcastBitcoinTransaction({txHex: TX_HEX})).resolves.toBe(
      EXPECTED_TXID,
    );
    expect(BitcoinFork.createTransaction).not.toHaveBeenCalled();
  });

  it('falls back to the API for an unrelated electrum failure', async () => {
    electrumBroadcastTransaction.mockRejectedValue(new Error('socket closed'));
    BitcoinFork.createTransaction.mockResolvedValue('api-txid');

    await expect(broadcastBitcoinTransaction({txHex: TX_HEX})).resolves.toBe(
      'api-txid',
    );
    expect(electrumGetTransaction).not.toHaveBeenCalled();
  });

  it('throws when both legs fail for an unrelated reason', async () => {
    electrumBroadcastTransaction.mockRejectedValue(new Error('socket closed'));
    BitcoinFork.createTransaction.mockResolvedValue(null);

    await expect(broadcastBitcoinTransaction({txHex: TX_HEX})).rejects.toThrow(
      'Bitcoin broadcast failed',
    );
  });
});

describe('broadcastBitcoinTransaction with a lost answer', () => {
  const refused = data =>
    Object.assign(new Error('Request failed with status code 400'), {
      response: {status: 400, data},
    });
  const send = () => broadcastBitcoinTransaction({txHex: TX_HEX}).catch(e => e);
  beforeEach(() => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it.each([
    'Electrum request timeout',
    'Electrum connection closed',
    'web electrum broadcast timed out after 20000ms',
  ])(
    'may have been sent after "%s", whatever the next servers say',
    async message => {
      electrumBroadcastTransaction.mockRejectedValue(new Error(message));
      BitcoinFork.createTransaction.mockRejectedValue(refused('dust'));
      expect(await send()).toMatchObject({
        maybeSent: true,
        txHash: EXPECTED_TXID,
      });
    },
  );

  it.each([
    ['refused', 'the transaction was rejected by network rules.', {}],
    ['refused as text', 'Electrum broadcast rejected: dust', {}],
    ['was never reached', 'Connection refused', {notReached: true}],
  ])(
    'was not sent when Electrum %s and the others refuse',
    async (_, text, mark) => {
      electrumBroadcastTransaction.mockRejectedValue(
        Object.assign(new Error(text), mark),
      );
      BitcoinFork.createTransaction.mockRejectedValue(refused('dust'));
      const error = await send();
      expect(error).toBeInstanceOf(Error);
      expect(error.maybeSent).toBeUndefined();
    },
  );

  it('is found on the network when a lost answer hid that it was taken', async () => {
    electrumBroadcastTransaction.mockRejectedValue(
      Object.assign(new Error('Connection refused'), {notReached: true}),
    );
    // The first server took it and did not answer, the next one says "missing
    // inputs": only the lost answer is reported.
    BitcoinFork.createTransaction.mockRejectedValue(
      Object.assign(new Error('timeout'), {maybeSent: true}),
    );
    electrumGetTransaction.mockResolvedValue({txid: EXPECTED_TXID});
    expect(await send()).toBe(EXPECTED_TXID);
  });

  it('does not wait for a lookup that never ends', async () => {
    jest.useFakeTimers();
    electrumBroadcastTransaction.mockRejectedValue(
      new Error('Electrum request timeout'),
    );
    BitcoinFork.createTransaction.mockRejectedValue(refused('dust'));
    electrumGetTransaction.mockReturnValue(new Promise(() => {}));
    const result = send();
    await jest.advanceTimersByTimeAsync(8000);
    jest.useRealTimers();
    expect(await result).toMatchObject({maybeSent: true});
  });

  it('keeps the mark of a server that did not answer', async () => {
    electrumBroadcastTransaction.mockRejectedValue(
      new Error('the transaction was rejected by network rules.'),
    );
    BitcoinFork.createTransaction.mockRejectedValue(
      Object.assign(new Error('timeout'), {maybeSent: true}),
    );
    expect(await send()).toMatchObject({maybeSent: true});
  });

  it('reads "already known" from the answer of a server too', async () => {
    electrumBroadcastTransaction.mockRejectedValue(
      new Error('Electrum request timeout'),
    );
    BitcoinFork.createTransaction.mockRejectedValue(
      refused('{"code":-27,"message":"Transaction already in block chain"}'),
    );
    expect(await send()).toBe(EXPECTED_TXID);
  });
});

describe('transport availability gating', () => {
  it('goes straight to the backend without touching the transport', async () => {
    isElectrumQueryAvailable.mockReturnValue(false);
    BitcoinFork.createTransaction.mockResolvedValue(EXPECTED_TXID);

    await expect(broadcastBitcoinTransaction({txHex: TX_HEX})).resolves.toBe(
      EXPECTED_TXID,
    );
    // The whole point of the gate: no connect attempt when there is no
    // transport, so DokApi is reached without paying a timeout first.
    expect(runElectrumQuery).not.toHaveBeenCalled();
  });

  it('rejects an address-usage scan rather than reporting "nothing used"', async () => {
    isElectrumQueryAvailable.mockReturnValue(false);
    // An empty map would read as "no address is used" and wrongly prune the
    // legacy window, so this must reject.
    await expect(fetchBitcoinAddressUsage({addresses: ['a']})).rejects.toThrow(
      'unavailable',
    );
    expect(runElectrumQuery).not.toHaveBeenCalled();
  });

  it('passes the address-usage payload through to the transport', async () => {
    runElectrumQuery.mockResolvedValue({a: true});
    await expect(fetchBitcoinAddressUsage({addresses: ['a']})).resolves.toEqual(
      {a: true},
    );
    expect(runElectrumQuery).toHaveBeenCalledWith('addressusage', {
      addresses: ['a'],
    });
  });
});

describe('op parity with the shared registry', () => {
  // Every op this module names must exist in ELECTRUM_QUERIES, or the query
  // throws at runtime on whichever platform reaches it first. `feerate` is the
  // one called with no argument at all (BitcoinChain does), so it doubles as
  // the no-payload regression.
  const CALLS = [
    ['balances', () => fetchBitcoinBalances({derive_addresses: []})],
    ['utxo', () => fetchBitcoinUTXO({derive_addresses: []})],
    ['txdetails', () => fetchBitcoinTransactionDetails({transaction_data: []})],
    ['transactions', () => fetchBitcoinTransactions({address: 'a'})],
    ['transaction', () => fetchBitcoinTransaction({transactionId: 't'})],
    ['broadcast', () => broadcastBitcoinTransaction({txHex: TX_HEX})],
    ['feerate', () => fetchBitcoinFeeRate()],
    ['addressusage', () => fetchBitcoinAddressUsage({addresses: []})],
  ];

  it.each(CALLS)('%s is a real registry op', async (op, call) => {
    runElectrumQuery.mockResolvedValue('ok');
    await call().catch(() => {});
    expect(runElectrumQuery).toHaveBeenCalled();
    expect(runElectrumQuery.mock.calls[0][0]).toBe(op);
    expect(ELECTRUM_QUERIES).toHaveProperty(op);
  });
});
