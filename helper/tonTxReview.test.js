/**
 * TON WalletConnect review: ton_sendMessage (what each message sends) and
 * ton_signData (which site the signature is for).
 *
 *   npx jest dok-wallet-blockchain-networks/helper/tonTxReview.test.js
 */
import {Address, beginCell} from '@ton/core';
import {Buffer} from 'buffer';
import {
  getTonSignDataOrigin,
  getTonTokenAccounts,
  reviewTonSignData,
  reviewTonTransaction,
  TON_TEST_ADDRESS_MESSAGE,
} from 'dok-wallet-blockchain-networks/helper/tonTxReview';

jest.mock('dok-wallet-blockchain-networks/config/config', () => ({
  ...jest.requireActual('dok-wallet-blockchain-networks/config/config'),
  IS_SANDBOX: false,
}));

const addressOf = byte => new Address(0, Buffer.alloc(32, byte));
const RECIPIENT = addressOf(1).toString();
const JETTON_WALLET = addressOf(2).toString();
const DESTINATION = addressOf(3);
const boc = cell => cell.toBoc().toString('base64');
const row = (r, label) => r.rows.find(x => x.label === label)?.value;
const send = (...messages) => reviewTonTransaction([{messages}]);

const jettonTransfer = amount =>
  boc(
    beginCell()
      .storeUint(0x0f8a7ea5, 32)
      .storeUint(0, 64)
      .storeCoins(amount)
      .storeAddress(DESTINATION)
      .storeAddress(addressOf(4))
      .storeBit(0)
      .storeCoins(1n)
      .storeBit(0)
      .endCell(),
  );

describe('reviewTonTransaction', () => {
  it('shows a plain TON transfer without a warning', () => {
    const r = send({address: RECIPIENT, amount: '1500000000'});
    expect(row(r, 'Sends')).toBe(`1.5 TON to ${RECIPIENT}`);
    expect(r.level).toBe('none');
    expect(r.blocked).toBe(false);
  });

  // The app's own payments refuse such an address too.
  it('blocks an address of the test network', () => {
    const address = addressOf(1).toString({testOnly: true});
    const r = send({address: RECIPIENT, amount: '1'}, {address, amount: '1'});
    expect(r.blocked).toBe(true);
    expect(r.level).toBe('danger');
    expect(r.reasons).toContain(TON_TEST_ADDRESS_MESSAGE);
  });

  describe('a request the wallet does not send', () => {
    const now = Math.floor(Date.now() / 1000);
    const review = fields =>
      reviewTonTransaction([
        {messages: [{address: RECIPIENT, amount: '1'}], ...fields},
      ]);

    it.each([
      ['has expired', {valid_until: now - 1}, /has expired/],
      ['has expired (ms)', {valid_until: (now - 1) * 1000}, /has expired/],
      ['has an end nobody can read', {valid_until: 'soon'}, /until when/],
      ['is for the test network', {network: '-3'}, /another TON network/],
      ['is for it, as a chain id', {network: 'ton:-3'}, /another TON network/],
    ])('is one that %s', (_, fields, reason) => {
      const r = review(fields);
      expect(r.blocked).toBe(true);
      expect(r.level).toBe('danger');
      expect(r.reasons).toEqual([expect.stringMatching(reason)]);
      // What it asks for is still shown.
      expect(row(r, 'Sends')).toBe(`0.000000001 TON to ${RECIPIENT}`);
    });

    it.each([
      [{valid_until: now + 300}],
      [{valid_until: (now + 300) * 1000}],
      [{valid_until: null, network: null}],
      [{network: '-239'}],
      [{network: -239}],
      [{network: 'ton:-239'}],
    ])('is not %p', fields => {
      expect(review(fields)).toMatchObject({level: 'none', blocked: false});
    });
  });

  it('reads a bare request object as well as the list form', () => {
    const r = reviewTonTransaction({
      messages: [{address: RECIPIENT, amount: 1}],
    });
    expect(row(r, 'Sends')).toBe(`0.000000001 TON to ${RECIPIENT}`);
  });

  it('shows a comment', () => {
    const r = send({
      address: RECIPIENT,
      amount: '1',
      payload: boc(
        beginCell().storeUint(0, 32).storeStringTail('order 42').endCell(),
      ),
    });
    expect(row(r, 'Comment')).toBe('order 42');
    expect(r.level).toBe('none');
  });

  it('shows the amount and destination of a token transfer', () => {
    const r = send({
      address: JETTON_WALLET,
      amount: '50000000',
      payload: jettonTransfer(2500000n),
    });
    expect(row(r, 'Sends')).toBe(`0.05 TON to ${JETTON_WALLET}`);
    expect(row(r, 'Sends tokens')).toBe(
      `2500000 (smallest unit) to ${DESTINATION.toString()}`,
    );
    // Which token it is is not known here.
    expect(r.level).toBe('warn');
    expect(row(r, 'From token account')).toBe(JETTON_WALLET);
  });

  it('shows an NFT transfer and warns on a token burn', () => {
    const nft = send({
      address: JETTON_WALLET,
      amount: '50000000',
      payload: boc(
        beginCell()
          .storeUint(0x5fcc3d14, 32)
          .storeUint(0, 64)
          .storeAddress(DESTINATION)
          .endCell(),
      ),
    });
    expect(row(nft, 'Sends NFT to')).toBe(DESTINATION.toString());
    const burn = send({
      address: JETTON_WALLET,
      amount: '50000000',
      payload: boc(
        beginCell()
          .storeUint(0x595f07bc, 32)
          .storeUint(0, 64)
          .storeCoins(7n)
          .storeAddress(addressOf(4))
          .storeBit(0)
          .endCell(),
      ),
    });
    expect(row(burn, 'Burns tokens')).toBe('7 (smallest unit)');
    expect(burn.level).toBe('warn');
    // As STON.fi builds it: without the mark for more data at the end.
    const short = send({
      address: JETTON_WALLET,
      amount: '50000000',
      payload: boc(
        beginCell()
          .storeUint(0x595f07bc, 32)
          .storeUint(0, 64)
          .storeCoins(7n)
          .storeAddress(addressOf(4))
          .endCell(),
      ),
    });
    expect(short).toEqual(burn);
  });

  it('marks a payload it does not know as danger, with its operation', () => {
    const r = send({
      address: RECIPIENT,
      amount: '1',
      payload: boc(beginCell().storeUint(0xea06185d, 32).endCell()),
    });
    expect(row(r, 'Operation')).toBe('0xea06185d');
    expect(r.level).toBe('danger');
    expect(r.blocked).toBe(false);
  });

  it('marks a payload that is not a cell, or a cut-off token transfer, as danger', () => {
    const notACell = send({address: RECIPIENT, amount: '1', payload: '%%%'});
    expect(row(notACell, 'Payload')).toBe('Could not be read');
    expect(notACell.level).toBe('danger');
    const cutOff = send({
      address: RECIPIENT,
      amount: '1',
      payload: boc(beginCell().storeUint(0x0f8a7ea5, 32).endCell()),
    });
    expect(cutOff.level).toBe('danger');
    expect(row(cutOff, 'Sends tokens')).toBeUndefined();
  });

  it('marks a message that deploys a contract as danger', () => {
    const r = send({
      address: RECIPIENT,
      amount: '1',
      stateInit: boc(beginCell().endCell()),
    });
    expect(row(r, 'Deploys')).toBeDefined();
    expect(r.level).toBe('danger');
  });

  it('numbers several messages and shows the total', () => {
    const r = send(
      {address: RECIPIENT, amount: '1000000000'},
      {address: JETTON_WALLET, amount: '500000000'},
    );
    expect(row(r, '#1 Sends')).toBe(`1 TON to ${RECIPIENT}`);
    expect(row(r, '#2 Sends')).toBe(`0.5 TON to ${JETTON_WALLET}`);
    expect(row(r, 'Total')).toBe('1.5 TON');
  });

  it('marks an amount or address it cannot read, and an empty request, as danger', () => {
    for (const message of [
      {address: RECIPIENT, amount: 'lots'},
      {address: RECIPIENT, amount: '-5'},
      {address: 'not-an-address', amount: '1'},
      {amount: '1'},
    ]) {
      expect(send(message).level).toBe('danger');
    }
    for (const request of [undefined, {}, [{messages: []}], 'x']) {
      expect(reviewTonTransaction(request).level).toBe('danger');
    }
  });
});

describe('what a token payment carries', () => {
  const WALLET = addressOf(4);
  const TOKEN = addressOf(5).toString();
  const comment = text =>
    beginCell().storeUint(0, 32).storeStringTail(text).endCell();
  // TEP-74 transfer; `data`: the payload for the receiver.
  const transfer = ({
    rest = WALLET,
    custom,
    passOn = 1n,
    data,
    inline = false,
    op = 0x0f8a7ea5,
  } = {}) => {
    const body = beginCell().storeUint(op, 32).storeUint(0, 64);
    if (op === 0x0f8a7ea5) {
      body.storeCoins(2500000);
    }
    body
      .storeAddress(DESTINATION)
      .storeAddress(rest)
      .storeMaybeRef(custom)
      .storeCoins(passOn);
    if (data === undefined) {
      body.storeBit(0);
    } else if (inline) {
      body.storeBit(0).storeSlice(data.beginParse());
    } else {
      body.storeBit(1).storeRef(data);
    }
    return boc(body.endCell());
  };
  const review = (payload, options) =>
    reviewTonTransaction(
      [{messages: [{address: JETTON_WALLET, amount: '250000000', payload}]}],
      {
        walletAddress: WALLET.toString(),
        tokens: {[JETTON_WALLET]: TOKEN},
        knownTokens: [TOKEN.toLowerCase()],
        ...options,
      },
    );

  it.each([[false], [true]])(
    'shows the deposit number, the TON passed on and the rest (inline: %s)',
    inline => {
      const r = review(
        transfer({passOn: 200000000n, data: comment('deposit 4711'), inline}),
      );
      expect(row(r, 'Comment for the receiver')).toBe('deposit 4711');
      expect(row(r, 'TON for the receiver')).toBe('0.2 TON');
      expect(row(r, 'Rest of the TON goes to')).toBe(
        `${WALLET.toString()} (this wallet)`,
      );
      expect(row(r, 'Token')).toBe(TOKEN);
      expect(r.level).toBe('none');
      const sends = r.rows.find(x => x.label === 'Sends tokens');
      expect(sends.asset).toEqual({
        contract: TOKEN.toLowerCase(),
        amount: '2500000',
        suffix: ` to ${DESTINATION.toString()}`,
      });
    },
  );

  it('warns when the rest does not come back', () => {
    const stranger = addressOf(9);
    const r = review(transfer({rest: stranger}));
    expect(row(r, 'Rest of the TON goes to')).toBe(stranger.toString());
    expect(r.level).toBe('warn');
    expect(r.reasons.join(' ')).toMatch(/left over does not come back/);
    expect(
      row(review(transfer({rest: null})), 'Rest of the TON goes to'),
    ).toMatch(/Nobody/);
  });

  it.each([
    [
      'another operation',
      {data: beginCell().storeUint(0x25938561, 32).endCell()},
    ],
    [
      'an encrypted comment',
      {data: beginCell().storeUint(0x2167da4b, 32).endCell()},
    ],
    ['data that is too short', {data: beginCell().storeUint(1, 8).endCell()}],
    ['only a reference', {data: beginCell().storeRef(comment('x')).endCell()}],
    ['hidden characters', {data: comment('deposit \u202e1174')}],
    ['data for the token contract', {custom: comment('x')}],
  ])('marks %s as danger', (_name, fields) => {
    const r = review(transfer(fields));
    expect(r.level).toBe('danger');
    expect(r.rows.map(x => x.value)).toContain('Could not be read');
  });

  it('shows the same for an NFT', () => {
    const r = review(
      transfer({op: 0x5fcc3d14, data: comment('for you'), passOn: 50000000n}),
    );
    expect(row(r, 'Sends NFT to')).toBe(DESTINATION.toString());
    expect(row(r, 'Comment for the receiver')).toBe('for you');
    expect(row(r, 'TON for the receiver')).toBe('0.05 TON');
    expect(r.level).toBe('none');
  });

  it('warns about a token it does not know', () => {
    const r = review(transfer(), {knownTokens: ['']});
    expect(row(r, 'Token')).toBe(TOKEN);
    expect(r.level).toBe('warn');
    expect(r.reasons.join(' ')).toMatch(/does not know this token/);
    // The token itself did not name this account as its own.
    const unnamed = review(transfer(), {tokens: {}});
    expect(row(unnamed, 'Token')).toBeUndefined();
    expect(row(unnamed, 'From token account')).toBe(JETTON_WALLET);
    expect(unnamed.level).toBe('warn');
  });

  it('marks a comment with hidden characters and other currencies as danger', () => {
    const hidden = send({
      address: RECIPIENT,
      amount: '1',
      payload: boc(comment('order\u200b 42')),
    });
    expect(hidden.level).toBe('danger');
    const other = send({
      address: RECIPIENT,
      amount: '1',
      extra_currency: {100: '5'},
    });
    expect(other.level).toBe('danger');
    expect(other.reasons.join(' ')).toMatch(/leaves it out/);
    expect(
      send({address: RECIPIENT, amount: '1', extra_currency: {}}).level,
    ).toBe('none');
  });

  it.each([
    ['UQ…', addressOf(5).toString({bounceable: false})],
    ['raw', addressOf(5).toRawString()],
  ])('knows a token saved in the spelling %s', (_name, spelling) => {
    const r = review(transfer(), {knownTokens: [spelling.toLowerCase()]});
    expect(r.level).toBe('none');
    expect(r.rows.find(x => x.label === 'Sends tokens').asset.contract).toBe(
      spelling.toLowerCase(),
    );
  });

  it('names the token accounts to look up', () => {
    const messages = [
      {address: addressOf(2).toRawString(), amount: '1', payload: transfer()},
      {address: JETTON_WALLET, amount: '1', payload: transfer()},
      {address: RECIPIENT, amount: '1', payload: boc(comment('x'))},
      {address: RECIPIENT, amount: '1'},
      {address: RECIPIENT, amount: '1', payload: 'nope'},
    ];
    expect(getTonTokenAccounts([{messages}])).toEqual([JETTON_WALLET]);
    expect(getTonTokenAccounts({messages})).toEqual([JETTON_WALLET]);
    for (const nothing of [undefined, null, [], [{}], [{messages: 'x'}]]) {
      expect(getTonTokenAccounts(nothing)).toEqual([]);
    }
  });
});

describe('reviewTonSignData', () => {
  const verified = origin => ({verified: {validation: 'VALID', origin}});
  const text = {type: 'text', text: 'Confirm action'};

  it('names the confirmed site the signature is made for', () => {
    const r = reviewTonSignData([text], {
      verifyContext: verified('https://app.example.com'),
      peerUrl: 'https://claimed.example',
    });
    expect(row(r, 'Signed for')).toBe('app.example.com');
    expect(row(r, 'Text')).toBe('Confirm action');
    expect(r.level).toBe('none');
  });

  it('blocks a signature for another network', () => {
    const context = {verifyContext: verified('https://app.example.com')};
    const other = reviewTonSignData([{...text, network: '-3'}], context);
    expect(other).toMatchObject({blocked: true, level: 'danger'});
    expect(row(other, 'Text')).toBe('Confirm action');
    expect(
      reviewTonSignData([{...text, network: '-239'}], context),
    ).toMatchObject({blocked: false, level: 'none'});
  });

  it('warns when the site is only what the request claims', () => {
    const r = reviewTonSignData(text, {
      verifyContext: {verified: {validation: 'UNKNOWN', origin: ''}},
      peerUrl: 'https://claimed.example/app',
    });
    expect(row(r, 'Signed for')).toBe('claimed.example (not verified)');
    expect(r.level).toBe('warn');
  });

  it('uses the real origin of a request sent from another domain', () => {
    const context = {
      verified: {validation: 'INVALID', origin: 'https://other.example'},
    };
    expect(
      getTonSignDataOrigin({
        verifyContext: context,
        peerUrl: 'https://claimed.example',
      }),
    ).toEqual({origin: 'https://other.example', verified: false});
    const r = reviewTonSignData(text, {
      verifyContext: context,
      peerUrl: 'https://claimed.example',
    });
    expect(row(r, 'Signed for')).toBe('other.example (not verified)');
  });

  it('shows a text in full and marks one that hides something as danger', () => {
    const review = text =>
      reviewTonSignData([{type: 'text', text}], {
        verifyContext: {
          verified: {origin: 'https://dapp.example', validation: 'VALID'},
        },
      });
    const long = `Log in. ${'x'.repeat(400)} And send 100 TON.`;
    expect(row(review(long), 'Text')).toBe(long);
    expect(review(long).level).toBe('none');
    expect(review('Pay \u202e001').level).toBe('danger');
    expect(review('ab'.repeat(32)).level).toBe('danger');
  });

  it('marks data that is not text as danger', () => {
    const context = {verifyContext: verified('https://app.example.com')};
    const bytes = reviewTonSignData({type: 'binary', bytes: 'AQID'}, context);
    expect(bytes.level).toBe('danger');
    expect(row(bytes, 'Data (bytes)')).toBe('AQID');
    const cell = reviewTonSignData(
      {type: 'cell', schema: 'message#_ text:string = Message;', cell: 'x'},
      context,
    );
    expect(cell.level).toBe('danger');
    expect(reviewTonSignData({type: 'json'}, context).level).toBe('danger');
    expect(reviewTonSignData(undefined).level).toBe('danger');
  });
});
