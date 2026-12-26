/**
 * Polkadot WalletConnect polkadot_signTransaction review: unreadable until
 * the call has been decoded with the chain's metadata; then balance transfers
 * are summarised and every other call still needs an acknowledgement.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/polkadotTxReview.test.js
 */
import {
  getPolkadotRefusalReason,
  getPolkadotTxPayload,
  reviewPolkadotTransaction,
} from 'dok-wallet-blockchain-networks/helper/polkadotTxReview';

const DEST = '15oF4uVJwmo4TdGW7VfQxNLavjCXviqxT9S1MgbjMNHr6Sp5';
const request = (overrides = {}) => ({
  address: '13UVJyLnbVp9RBZYFwFGyDvVd1y27Tt8tkntv6Q7JVPhFsTB',
  transactionPayload: {
    method:
      '0x0a0300d43593c715fdd31c61141abd04a99fd6822c8558854ccde39a5684e7a56da27d0700e8764817',
    genesisHash: '0x' + '91'.repeat(32),
    tip: '0x00',
    ...overrides,
  },
});
const row = (r, label) => r.rows.find(x => x.label === label)?.value;
const transfer = (method = 'transferKeepAlive') => ({
  section: 'balances',
  method,
  args: [DEST, '15000000000'],
  argNames: ['dest', 'value'],
  decimals: 10,
  symbol: 'DOT',
});

describe('reviewPolkadotTransaction', () => {
  it('reads the payload from the request or as given', () => {
    const data = request();
    const payload = data.transactionPayload;
    expect(getPolkadotTxPayload(data)).toBe(payload);
    expect(getPolkadotTxPayload(payload)).toBe(payload);
  });

  it('is danger with the raw call until it has been decoded', () => {
    for (const decoded of [undefined, null, {}]) {
      const r = reviewPolkadotTransaction(request(), decoded);
      expect(r.level).toBe('danger');
      expect(r.blocked).toBe(false);
      expect(row(r, 'Call data')).toMatch(/^0x0a0300/);
    }
  });

  it('shows a decoded balance transfer without a warning', () => {
    for (const method of [
      'transfer',
      'transferKeepAlive',
      'transferAllowDeath',
    ]) {
      const r = reviewPolkadotTransaction(request(), transfer(method));
      expect(row(r, 'Call')).toBe(`balances.${method}`);
      expect(row(r, 'Sends')).toBe(`1.5 DOT to ${DEST}`);
      expect(r.level).toBe('none');
    }
  });

  it('shows the smallest unit when the chain gives no decimals', () => {
    const r = reviewPolkadotTransaction(request(), {
      ...transfer(),
      decimals: undefined,
      symbol: undefined,
    });
    expect(row(r, 'Sends')).toBe(`15000000000 (smallest unit) to ${DEST}`);
  });

  it('marks sending the whole balance as danger', () => {
    const r = reviewPolkadotTransaction(request(), {
      ...transfer('transferAll'),
      args: [DEST, 'false'],
      argNames: ['dest', 'keepAlive'],
    });
    expect(row(r, 'Sends')).toBe(`your whole balance to ${DEST}`);
    expect(r.level).toBe('danger');
  });

  it('marks any other call as danger and shows its arguments by name', () => {
    const r = reviewPolkadotTransaction(request(), {
      section: 'staking',
      method: 'setPayee',
      args: [DEST],
      argNames: ['payee'],
      decimals: 10,
      symbol: 'DOT',
    });
    expect(row(r, 'Call')).toBe('staking.setPayee');
    expect(row(r, 'payee')).toBe(DEST);
    expect(r.level).toBe('danger');
    expect(r.blocked).toBe(false);
  });

  it('blocks a call that gives another account rights, wherever it is', () => {
    const addProxy = {
      section: 'proxy',
      method: 'addProxy',
      args: [DEST, 'Any', '0'],
      argNames: ['delegate', 'proxyType', 'delay'],
    };
    const batch = calls => ({
      section: 'utility',
      method: 'batchAll',
      args: [`${calls.length} (see below)`],
      argNames: ['calls'],
      calls,
    });
    for (const call of [
      addProxy,
      batch([transfer(), addProxy]),
      batch([batch([addProxy])]),
    ]) {
      const r = reviewPolkadotTransaction(request(), {
        ...call,
        decimals: 10,
        symbol: 'DOT',
      });
      expect(r.blocked).toBe(true);
      expect(r.level).toBe('danger');
      expect(r.reasons.join(' ')).toMatch(/rights over your Polkadot account/);
      expect(r.rows.map(item => item.value)).toContain(DEST);
      expect(getPolkadotRefusalReason(call)).toMatch(/proxy\.addProxy/);
    }
    expect(
      getPolkadotRefusalReason({
        section: 'polkadotXcm',
        method: 'addAuthorizedAlias',
        args: [],
      }),
    ).toMatch(/rights over your Polkadot account/);
    // As one of the owners of a shared account.
    expect(
      getPolkadotRefusalReason({
        section: 'multisig',
        method: 'asMulti',
        args: [],
        calls: [addProxy],
      }),
    ).toMatch(/rights over the Polkadot account it acts for/);
    expect(getPolkadotRefusalReason(batch([transfer()]))).toBeNull();
  });

  it('lists the calls inside a batch', () => {
    const {decimals, symbol, ...send} = transfer();
    const remark = {
      section: 'system',
      method: 'remark',
      args: ['0x6869'],
      argNames: ['remark'],
    };
    const batchOf = (...calls) =>
      reviewPolkadotTransaction(request(), {
        section: 'utility',
        method: 'batchAll',
        args: [`${calls.length} (see below)`],
        argNames: ['calls'],
        calls,
        decimals,
        symbol,
      });
    const payments = batchOf(send, {...send, args: [DEST, '20000000000']});
    expect(row(payments, 'Call')).toBe('utility.batchAll');
    expect(row(payments, 'Call 1: Sends')).toBe(`1.5 DOT to ${DEST}`);
    expect(row(payments, 'Call 2: Sends')).toBe(`2 DOT to ${DEST}`);
    expect(payments.level).toBe('none');
    const mixed = batchOf(send, remark);
    expect(row(mixed, 'Call 2: remark')).toBe('0x6869');
    expect(mixed.level).toBe('danger');
    const many = batchOf(...Array(25).fill(send));
    expect(row(many, 'Call 19: Sends')).toBeDefined();
    expect(row(many, 'Call 20: Sends')).toBeUndefined();
    expect(many.level).toBe('danger');
    expect(many.reasons.join(' ')).toMatch(/more than 20 calls/);
    const sweep = {section: 'balances', method: 'transferAll', args: [DEST]};
    const hidden = batchOf(...Array(25).fill(send), sweep);
    expect(hidden.reasons.join(' ')).toMatch(
      /sends everything in your account/,
    );
    expect(hidden.rows).toHaveLength(many.rows.length);
  });

  it('shows the token that pays the fee', () => {
    const own = reviewPolkadotTransaction(request(), transfer());
    expect(row(own, 'Fee paid in')).toBeUndefined();
    const other = reviewPolkadotTransaction(request(), {
      ...transfer(),
      feeAsset: {parents: '0', interior: {X2: ['50', '1,984']}},
    });
    expect(row(other, 'Fee paid in')).toBe(
      '{"parents":"0","interior":{"X2":["50","1,984"]}}',
    );
    expect(other.level).toBe('warn');
    // Before the call has been read.
    expect(
      row(reviewPolkadotTransaction(request({assetId: '0x01'})), 'Fee paid in'),
    ).toBe('0x01');
    for (const assetId of [null, '0x', '0x00']) {
      expect(
        row(reviewPolkadotTransaction(request({assetId})), 'Fee paid in'),
      ).toBeUndefined();
    }
    // The signed bytes decide once they were read.
    expect(
      row(
        reviewPolkadotTransaction(request({assetId: '0x01'}), {
          ...transfer(),
          nonce: '1',
        }),
        'Fee paid in',
      ),
    ).toBeUndefined();
  });

  it('says when the payload is for another network', () => {
    const r = reviewPolkadotTransaction(request(), {otherNetwork: true});
    expect(r.level).toBe('danger');
    expect(r.reasons[0]).toMatch(/another network/);
  });

  it('blocks a payload whose call could not be read exactly', () => {
    const r = reviewPolkadotTransaction(request(), {unreadable: true});
    expect(r.level).toBe('danger');
    expect(r.blocked).toBe(true);
    expect(r.reasons[0]).toMatch(/cannot be signed/);
  });

  it('shows a tip', () => {
    const r = reviewPolkadotTransaction(
      request({tip: '0x2540be400'}),
      transfer(),
    );
    expect(row(r, 'Tip')).toBe('1 DOT');
  });

  it("grades a tip in the chain's own unit", () => {
    const tipped = (tip, decoded = transfer()) =>
      reviewPolkadotTransaction(request({tip}), decoded);
    expect(tipped('1000000000').level).toBe('none');
    expect(tipped('1000000001').level).toBe('warn');
    expect(tipped('10000000000').level).toBe('warn');
    expect(tipped('10000000001').level).toBe('danger');
    expect(tipped('10000000001').reasons.join(' ')).toMatch(/tip/);
    const kusama = {
      ...transfer(),
      args: [DEST, '15000000000000'],
      decimals: 12,
      symbol: 'KSM',
    };
    expect(tipped('10000000001', kusama).level).toBe('none');
    expect(tipped('200000000000', kusama).level).toBe('warn');
    expect(tipped('1000000000001', kusama).level).toBe('danger');
  });

  it('warns when the tip is more than the amount sent', () => {
    const small = {...transfer(), args: [DEST, '500000000']};
    const r = reviewPolkadotTransaction(request({tip: '600000000'}), small);
    expect(r.level).toBe('warn');
    expect(r.reasons.join(' ')).toMatch(/more than the amount/);
    expect(
      reviewPolkadotTransaction(request({tip: '500000000'}), small).level,
    ).toBe('none');
  });

  it('marks a request it cannot read as danger', () => {
    for (const data of [undefined, {}, {transactionPayload: {method: 7}}]) {
      expect(reviewPolkadotTransaction(data, transfer()).level).toBe('danger');
    }
  });
});
