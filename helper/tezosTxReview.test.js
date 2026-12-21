/**
 * Tezos WalletConnect tezos_send review: what the wallet sends is the amount
 * and destination of each transfer, and nothing else.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/tezosTxReview.test.js
 */
import {
  getTezosSendOperations,
  readTezosAmount,
  reviewTezosSend,
} from 'dok-wallet-blockchain-networks/helper/tezosTxReview';

const DEST = 'tz1VSUr8wwNhLAzempoch5d6hLRiTh8Cjcjb';
const CONTRACT = 'KT1PWx2mnDueood7fEmfbBDKx1D9BAnnXitn';
const row = (r, label) => r.rows.find(x => x.label === label)?.value;
const transfer = (overrides = {}) => ({
  kind: 'transaction',
  destination: DEST,
  amount: '1500000',
  ...overrides,
});

describe('reviewTezosSend', () => {
  it('shows a transfer without a warning', () => {
    const r = reviewTezosSend({account: 'tz1…', operations: [transfer()]});
    expect(row(r, 'Sends')).toBe(`1.5 XTZ to ${DEST}`);
    expect(r.level).toBe('none');
    expect(r.blocked).toBe(false);
  });

  it('reads the list form and numbers several operations', () => {
    const r = reviewTezosSend([
      {operations: [transfer(), transfer({amount: 1})]},
    ]);
    expect(row(r, '#1 Sends')).toBe(`1.5 XTZ to ${DEST}`);
    expect(row(r, '#2 Sends')).toBe(`0.000001 XTZ to ${DEST}`);
    expect(row(r, 'Operations')).toBe('2');
    expect(row(r, 'Total sent')).toBe('1.500001 XTZ');
    expect(r.level).toBe('none');
  });

  it('gives no total when an amount cannot be read', () => {
    const r = reviewTezosSend({
      operations: [transfer(), transfer({amount: '9007199254740992'})],
    });
    expect(row(r, 'Operations')).toBe('2');
    expect(row(r, 'Total sent')).toBe('Unknown');
    expect(r.level).toBe('danger');
  });

  it('shows what is burned when the receiving addresses are new', () => {
    const one = reviewTezosSend({operations: [transfer()]});
    expect(row(one, 'New address fee')).toBe(
      'Up to 0.06425 XTZ burned if the address is new',
    );
    const OTHER = 'tz2BFTyPeYRzxd5aiBchbXN3WCZhx7BqbMBq';
    const r = reviewTezosSend({
      operations: [
        transfer(),
        transfer(),
        transfer({destination: OTHER}),
        transfer({destination: CONTRACT}),
      ],
    });
    // A contract address is never new; the same address only once.
    expect(row(r, 'New address fee')).toBe(
      'Up to 2 × 0.06425 XTZ burned if the addresses are new',
    );
    const toContract = reviewTezosSend({
      operations: [transfer({destination: CONTRACT})],
    });
    expect(row(toContract, 'New address fee')).toBeUndefined();
  });

  it('warns about many transfers in one request', () => {
    const many = n =>
      reviewTezosSend({operations: Array.from({length: n}, () => transfer())});
    expect(many(5).level).toBe('none');
    expect(many(6).level).toBe('warn');
    expect(row(many(6), 'Total sent')).toBe('9 XTZ');
    expect(many(6).reasons.join(' ')).toMatch(/Many transfers/);
  });

  it('reads the amount the way the signer converts it', () => {
    expect(readTezosAmount('1e6')).toBe(1000000);
    expect(readTezosAmount('0x10')).toBe(16);
    expect(readTezosAmount(0)).toBe(0);
    for (const amount of ['1.5', '-1', 'abc', undefined, {}, '9'.repeat(20)]) {
      expect(readTezosAmount(amount)).toBeNull();
      expect(reviewTezosSend({operations: [transfer({amount})]}).level).toBe(
        'danger',
      );
    }
  });

  it('flags contract call data, which the wallet does not send', () => {
    const r = reviewTezosSend({
      operations: [
        transfer({
          destination: CONTRACT,
          amount: '0',
          parameters: {entrypoint: 'transfer', value: []},
        }),
      ],
    });
    expect(row(r, 'Sends')).toBe(`0 XTZ to ${CONTRACT}`);
    expect(row(r, 'Contract call data')).toBe('Not sent by this wallet');
    expect(r.level).toBe('danger');
    expect(r.blocked).toBe(false);
  });

  it('blocks any other kind of operation, as the signer refuses it', () => {
    const r = reviewTezosSend({
      operations: [transfer(), {kind: 'delegation', delegate: DEST}],
    });
    expect(row(r, '#2 Operation')).toBe('delegation');
    expect(r.blocked).toBe(true);
    expect(r.level).toBe('danger');
  });

  it('marks a request it cannot read as danger', () => {
    for (const request of [undefined, {}, {operations: []}, 'x', [[]]]) {
      expect(getTezosSendOperations(request)).toEqual([]);
      expect(reviewTezosSend(request).level).toBe('danger');
    }
    expect(
      reviewTezosSend({operations: [transfer({destination: undefined})]}).level,
    ).toBe('danger');
  });
});
