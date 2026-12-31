/**
 * XRPL WalletConnect transaction review (xrpl_signTransaction,
 * xrpl_submitTransaction). The tx JSON is extracted exactly as RippleChain
 * extracts it before signing.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/xrplTxReview.test.js
 */
import {Buffer} from 'buffer';
import {decode, encode, encodeForSigning} from 'ripple-binary-codec';
import {deriveAddress} from 'ripple-keypairs';
import {
  XRPL_TRANSACTION_TYPE_NAMES,
  extractXrplTxJson,
  getXrplInexactValueReason,
  getXrplNetworkIdReason,
  getXrplTakeoverReason,
  getXrplUnreadableTypeReason,
  readXrplRequest,
  reviewXrplRequest,
} from 'dok-wallet-blockchain-networks/helper/xrplTxReview';

const ACCOUNT = 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe';
const OTHER = 'rUn84CUYbNjRoTQ6mSW7BVJPSVJNLb1QLo';
const request = tx => ({transaction: {tx_json: {Account: ACCOUNT, ...tx}}});
const USD_ASSET = {currency: 'USD', issuer: OTHER};
const row = (r, label) => r.rows.find(x => x.label === label)?.value;

describe('extractXrplTxJson', () => {
  it('reads tx_json, transaction, arrays and plain objects', () => {
    expect(extractXrplTxJson({tx_json: {a: 1}})).toEqual({a: 1});
    expect(extractXrplTxJson({transaction: {b: 2}})).toEqual({b: 2});
    expect(extractXrplTxJson([{tx_json: {c: 3}}])).toEqual({c: 3});
    expect(extractXrplTxJson({d: 4})).toEqual({d: 4});
    expect(extractXrplTxJson(undefined)).toEqual({});
  });
});

describe('reviewXrplRequest', () => {
  it('shows an XRP payment without a warning', () => {
    const r = reviewXrplRequest(
      request({
        TransactionType: 'Payment',
        Destination: OTHER,
        Amount: '1500000',
        DestinationTag: 7,
      }),
    );
    expect(r.level).toBe('none');
    expect(row(r, 'Sends')).toBe(`1.5 XRP to ${OTHER}`);
    expect(row(r, 'Destination tag')).toBe('7');
  });

  it('shows an issued-currency payment', () => {
    const r = reviewXrplRequest(
      request({
        TransactionType: 'Payment',
        Destination: OTHER,
        Amount: {currency: 'USD', value: '10', issuer: OTHER},
      }),
    );
    // Issued currencies are identified by code AND issuer.
    expect(row(r, 'Sends')).toBe(`10 USD (issuer ${OTHER}) to ${OTHER}`);
  });

  it.each([
    ['SetRegularKey', {RegularKey: OTHER}],
    [
      'SignerListSet',
      {
        SignerQuorum: 1,
        SignerEntries: [{SignerEntry: {Account: OTHER, SignerWeight: 1}}],
      },
    ],
  ])('blocks %s that adds a key', (type, fields) => {
    const r = reviewXrplRequest(request({TransactionType: type, ...fields}));
    expect(r.blocked).toBe(true);
    expect(r.level).toBe('danger');
    expect(getXrplTakeoverReason({TransactionType: type, ...fields})).toMatch(
      /sign for your XRP account/,
    );
  });

  it.each([
    [
      'SetRegularKey without a key (removal)',
      {TransactionType: 'SetRegularKey'},
    ],
    [
      'SignerListSet that deletes the list',
      {TransactionType: 'SignerListSet', SignerQuorum: 0},
    ],
  ])('does not block %s', (_l, tx) => {
    expect(reviewXrplRequest(request(tx)).blocked).toBe(false);
  });

  it('marks AccountDelete as danger without blocking it', () => {
    const r = reviewXrplRequest(
      request({TransactionType: 'AccountDelete', Destination: OTHER}),
    );
    expect(r.level).toBe('danger');
    expect(r.blocked).toBe(false);
  });

  it('leaves TrustSet and offers without a warning', () => {
    expect(
      reviewXrplRequest(request({TransactionType: 'TrustSet'})).level,
    ).toBe('none');
    expect(
      reviewXrplRequest(request({TransactionType: 'OfferCreate'})).level,
    ).toBe('none');
  });

  describe('TrustSet', () => {
    const USD = {currency: 'USD', issuer: OTHER, value: '100'};
    const trustSet = extra =>
      reviewXrplRequest(
        request({TransactionType: 'TrustSet', LimitAmount: USD, ...extra}),
      );

    it('shows the settings, rates and reserve of a trust line', () => {
      const r = trustSet({
        Flags: 131072 + 2147483648,
        QualityIn: 950000000,
        QualityOut: 1000000000,
      });
      expect(row(r, 'Trust line')).toBe(`100 USD (issuer ${OTHER})`);
      expect(row(r, 'Settings')).toBe(
        'Blocks rippling through this trust line',
      );
      expect(row(r, 'Incoming rate')).toBe('0.95 (face value is 1)');
      expect(row(r, 'Outgoing rate')).toBe('1 (face value is 1)');
      expect(row(r, 'Reserve')).toMatch(/up to 0\.2 XRP/i);
      expect(r.level).toBe('warn');
    });

    it('leaves a plain trust line without a warning', () => {
      expect(trustSet({Flags: 131072}).level).toBe('none');
      expect(trustSet({QualityIn: 0, QualityOut: 1000000000}).level).toBe(
        'none',
      );
    });

    it.each([
      ['allows rippling', {Flags: 262144}, /rippling/],
      ['freezes', {Flags: 1048576}, /freez/],
      ['deep-freezes', {Flags: 4194304}, /freez/],
      ['changes a rate', {QualityOut: 1100000000}, /rate/],
    ])('warns when it %s', (_l, extra, reason) => {
      const r = trustSet(extra);
      expect(r.level).toBe('warn');
      expect(r.reasons.join(' ')).toMatch(reason);
    });

    it('flags settings it cannot read as danger', () => {
      expect(trustSet({Flags: 'abc'}).level).toBe('danger');
      expect(trustSet({Flags: 16777216}).level).toBe('danger');
      expect(trustSet({QualityIn: -1}).level).toBe('danger');
    });
  });

  it('shows the SendMax spending limit of a payment', () => {
    const r = reviewXrplRequest(
      request({
        TransactionType: 'Payment',
        Amount: {currency: 'USD', issuer: OTHER, value: '1'},
        SendMax: '1000000000',
        Destination: OTHER,
      }),
    );
    expect(row(r, 'Sends')).toBe(`1 USD (issuer ${OTHER}) to ${OTHER}`);
    expect(row(r, 'Spends up to')).toBe('1000 XRP');
  });

  it('reads DeliverMax when a payment has no Amount', () => {
    const r = reviewXrplRequest(
      request({
        TransactionType: 'Payment',
        DeliverMax: '1500000',
        Destination: OTHER,
      }),
    );
    expect(r.level).toBe('none');
    expect(row(r, 'Sends')).toBe(`1.5 XRP to ${OTHER}`);
  });

  it('shows what a DEX offer gives and gets', () => {
    const r = reviewXrplRequest(
      request({
        TransactionType: 'OfferCreate',
        TakerGets: '1000000',
        TakerPays: {currency: 'USD', issuer: OTHER, value: '0.5'},
      }),
    );
    expect(r.level).toBe('none');
    expect(row(r, 'You give')).toBe('1 XRP');
    expect(row(r, 'You get')).toBe(`0.5 USD (issuer ${OTHER})`);
  });

  it('shows a trust line limit and its issuer', () => {
    const r = reviewXrplRequest(
      request({
        TransactionType: 'TrustSet',
        LimitAmount: {currency: 'USD', issuer: OTHER, value: '100'},
      }),
    );
    expect(r.level).toBe('none');
    expect(row(r, 'Trust line')).toBe(`100 USD (issuer ${OTHER})`);
  });

  it('marks NFT offers as danger and shows the offer', () => {
    const create = reviewXrplRequest(
      request({
        TransactionType: 'NFTokenCreateOffer',
        NFTokenID: 'ABC',
        Amount: '0',
        Destination: OTHER,
        Flags: 1,
      }),
    );
    expect(create.level).toBe('danger');
    expect(create.blocked).toBe(false);
    expect(row(create, 'NFT')).toBe('ABC');
    expect(row(create, 'Sell for')).toBe('0 XRP');
    expect(row(create, 'Only to')).toBe(OTHER);

    const accept = reviewXrplRequest(
      request({TransactionType: 'NFTokenAcceptOffer', NFTokenSellOffer: 'F1'}),
    );
    expect(accept.level).toBe('danger');
    expect(accept.blocked).toBe(false);
  });

  it('shows what an AMM deposit puts into which pool, with a warning', () => {
    const r = reviewXrplRequest(
      request({
        TransactionType: 'AMMDeposit',
        Asset: {currency: 'XRP'},
        Asset2: {currency: 'USD', issuer: OTHER},
        Amount: '50000000000',
        Amount2: {currency: 'USD', value: '10', issuer: OTHER},
      }),
    );
    expect(row(r, 'Deposits up to')).toBe(
      `50000 XRP and 10 USD (issuer ${OTHER})`,
    );
    expect(row(r, 'Pool')).toBe(`XRP / USD (issuer ${OTHER})`);
    expect(r.level).toBe('warn');
    expect(r.reasons.join(' ')).toMatch(/liquidity pool/);
  });

  it('marks an AMM deposit that names no amount as danger', () => {
    const r = reviewXrplRequest(
      request({
        TransactionType: 'AMMDeposit',
        Asset: {currency: 'XRP'},
        Asset2: {currency: 'USD', issuer: OTHER},
        LPTokenOut: {currency: '03AB', value: '100', issuer: OTHER},
      }),
    );
    expect(r.level).toBe('danger');
    expect(r.reasons.join(' ')).toMatch(/does not say how much/);
  });

  it('shows which NFT a burn destroys, with a warning', () => {
    const r = reviewXrplRequest(
      request({TransactionType: 'NFTokenBurn', NFTokenID: 'AB12'}),
    );
    expect(row(r, 'NFT')).toBe('AB12');
    expect(r.level).toBe('warn');
    expect(r.reasons.join(' ')).toMatch(/destroys this NFT/);
  });

  it('marks a transaction type the wallet does not check as danger', () => {
    const r = reviewXrplRequest(
      request({TransactionType: 'AMMBid', BidMax: '1000000'}),
    );
    expect(r.level).toBe('danger');
    expect(r.blocked).toBe(false);
    expect(r.reasons.join(' ')).toMatch(/AMMBid.*not checked/);
    expect(row(r, 'Bids up to')).toBe('1 XRP');
  });

  it('refuses a request without a transaction type', () => {
    expect(reviewXrplRequest({})).toMatchObject({
      level: 'danger',
      blocked: true,
    });
  });

  // It can take the place of a payment that waits.
  it('shows the number a site sets', () => {
    const payment = {
      TransactionType: 'Payment',
      Destination: OTHER,
      Amount: '1',
    };
    const label = 'Sequence (set by the site)';
    expect(
      row(reviewXrplRequest(request({...payment, Sequence: 77})), label),
    ).toBe('77');
    expect(row(reviewXrplRequest(request(payment)), label)).toBeUndefined();
  });

  it.each([4, '4', '4x', ['4'], null])(
    'refuses an AccountSet that can switch off the main key (SetFlag %p)',
    SetFlag => {
      const r = reviewXrplRequest(
        request({TransactionType: 'AccountSet', SetFlag}),
      );
      expect(r.blocked).toBe(true);
      expect(r.level).toBe('danger');
    },
  );

  it('names the account settings a request changes, with a warning', () => {
    const r = reviewXrplRequest(
      request({
        TransactionType: 'AccountSet',
        SetFlag: 10,
        NFTokenMinter: OTHER,
        ClearFlag: 9,
        Domain: '6578',
        Flags: 0,
      }),
    );
    expect(r.blocked).toBe(false);
    expect(r.level).toBe('warn');
    expect(row(r, 'Turns on')).toMatch(/create NFTs in your name/);
    expect(row(r, 'Turns off')).toMatch(/Only payments you approved/);
    expect(row(r, 'May create NFTs in your name')).toBe(OTHER);
    expect(row(r, 'Domain (hex)')).toBe('6578');
    expect(row(r, 'Flags')).toBeUndefined();
  });

  it.each(['Payment', 'AccountDelete', 'OfferCancel'])(
    'refuses a %s for another account',
    TransactionType => {
      const tx = request({
        TransactionType,
        Account: OTHER,
        Destination: ACCOUNT,
        Amount: '1',
      });
      const r = reviewXrplRequest(tx, ACCOUNT);
      expect(r.blocked).toBe(true);
      expect(r.reasons.join(' ')).toContain(OTHER);
      expect(reviewXrplRequest(tx, OTHER).blocked).toBe(false);
    },
  );

  it('accepts a request that names no account', () => {
    const r = reviewXrplRequest(
      request({
        TransactionType: 'Payment',
        Account: undefined,
        Destination: OTHER,
        Amount: '1',
      }),
      ACCOUNT,
    );
    expect(r.blocked).toBe(false);
  });

  it.each([
    ['OfferCancel', {OfferSequence: 5}],
    ['SetRegularKey', {}],
    ['SignerListSet', {SignerQuorum: 0}],
    ['CheckCash', {CheckID: 'AA', Amount: '1000000'}],
    ['CheckCancel', {CheckID: 'AA'}],
    ['EscrowFinish', {Owner: OTHER, OfferSequence: 1}],
    ['EscrowCancel', {Owner: OTHER, OfferSequence: 1}],
    ['NFTokenMint', {NFTokenTaxon: 0, URI: '6578'}],
    ['NFTokenCancelOffer', {NFTokenOffers: ['AA', 'BB']}],
    [
      'AMMWithdraw',
      {
        Asset: {currency: 'XRP'},
        Asset2: {currency: 'USD', issuer: OTHER},
        Amount: '1000000',
      },
    ],
    ['DepositPreauth', {Unauthorize: OTHER}],
  ])('says what a %s does, not only its type', (TransactionType, fields) => {
    const r = reviewXrplRequest(request({TransactionType, ...fields}));
    const own = r.rows.filter(
      item => !['Type', 'Network fee'].includes(item.label),
    );
    expect(own.length).toBeGreaterThan(0);
    expect(r.level).toBe('none');
    expect(own.map(item => item.value).join(' ')).not.toMatch(/undefined/);
  });

  it('shows the XRP that tickets lock as reserve, with a warning', () => {
    const tickets = TicketCount =>
      reviewXrplRequest(
        request({TransactionType: 'TicketCreate', TicketCount}),
      );
    const r = tickets(3);
    expect(row(r, 'Tickets')).toBe('3');
    expect(row(r, 'Reserve')).toBe(
      'Locks 0.6 XRP as reserve (freed only as each ticket is used)',
    );
    expect(r.level).toBe('warn');
    expect(tickets(10).level).toBe('warn');
    expect(tickets(11).level).toBe('danger');
    expect(row(tickets(11), 'Reserve')).toMatch(/^Locks 2\.2 XRP /);
    for (const count of [0, '3x', undefined]) {
      expect(tickets(count).level).toBe('danger');
    }
  });

  it('shows the amount and the pool of an AMM withdrawal', () => {
    const r = reviewXrplRequest(
      request({
        TransactionType: 'AMMWithdraw',
        Asset: {currency: 'XRP'},
        Asset2: {currency: 'USD', issuer: OTHER},
        Amount: '1000000',
        Flags: 524288,
      }),
    );
    expect(row(r, 'Pool')).toBe(`XRP / USD (issuer ${OTHER})`);
    expect(row(r, 'Amount')).toBe('1 XRP');
    expect(row(r, 'Settings')).toBe('One currency');
  });
});

// The ledger format takes a transaction type as its code as well as its name;
// both are signed as the same bytes, so a code is checked as its name.
describe('a transaction type given as its code', () => {
  it('turns a known code into its name and leaves the request object alone', () => {
    const original = {tx_json: {TransactionType: 0, Amount: '1'}};
    expect(extractXrplTxJson(original)).toEqual({
      TransactionType: 'Payment',
      Amount: '1',
    });
    expect(original.tx_json.TransactionType).toBe(0);
    expect(extractXrplTxJson({TransactionType: '12'}).TransactionType).toBe(
      'SignerListSet',
    );
    const named = {TransactionType: 'Payment'};
    expect(extractXrplTxJson(named)).toBe(named);
  });

  it('blocks SetRegularKey and SignerListSet sent by code', () => {
    const regularKey = reviewXrplRequest(
      request({TransactionType: 5, RegularKey: OTHER}),
    );
    expect(regularKey.blocked).toBe(true);
    expect(regularKey.reasons[0]).toMatch(/SetRegularKey/);
    const signers = reviewXrplRequest(
      request({
        TransactionType: 12,
        SignerQuorum: 1,
        SignerEntries: [{SignerEntry: {Account: OTHER, SignerWeight: 1}}],
      }),
    );
    expect(signers.blocked).toBe(true);
    expect(
      getXrplTakeoverReason(
        extractXrplTxJson({TransactionType: 5, RegularKey: OTHER}),
      ),
    ).toMatch(/SetRegularKey/);
  });

  it('reviews a payment sent by code like one sent by name', () => {
    const byCode = reviewXrplRequest(
      request({TransactionType: 0, Amount: '1500000', Destination: OTHER}),
    );
    const byName = reviewXrplRequest(
      request({
        TransactionType: 'Payment',
        Amount: '1500000',
        Destination: OTHER,
      }),
    );
    expect(byCode).toEqual(byName);
    expect(byCode.level).toBe('none');
  });

  it('blocks a type that is neither a name nor a known code', () => {
    for (const TransactionType of [
      9999,
      -1,
      5.5,
      ['Payment'],
      {name: 'Payment'},
      true,
    ]) {
      const review = reviewXrplRequest(request({TransactionType}));
      expect(review.blocked).toBe(true);
      expect(review.level).toBe('danger');
      expect(
        getXrplUnreadableTypeReason(extractXrplTxJson({TransactionType})),
      ).toMatch(/does not name/);
    }
    expect(
      getXrplUnreadableTypeReason({TransactionType: 'Payment'}),
    ).toBeNull();
    expect(getXrplUnreadableTypeReason({})).toBeNull();
  });

  it('does not read codes through inherited object keys', () => {
    expect(
      extractXrplTxJson({TransactionType: 'constructor'}).TransactionType,
    ).toBe('constructor');
    expect(XRPL_TRANSACTION_TYPE_NAMES[5]).toBe('SetRegularKey');
    expect(XRPL_TRANSACTION_TYPE_NAMES[12]).toBe('SignerListSet');
  });
});

// The fee is burned exactly as the request states it, so it is always shown.
describe('reviewXrplRequest network fee', () => {
  const payment = fee =>
    request({
      TransactionType: 'Payment',
      Destination: OTHER,
      Amount: '1000000',
      ...(fee === undefined ? {} : {Fee: fee}),
    });

  it('shows a normal fee without a warning', () => {
    const r = reviewXrplRequest(payment('12'));
    expect(row(r, 'Network fee')).toBe('0.000012 XRP');
    expect(r.level).toBe('none');
  });

  it('says when the wallet sets the fee', () => {
    const r = reviewXrplRequest(payment(undefined));
    expect(row(r, 'Network fee')).toBe('Set by the wallet when signing');
    expect(r.level).toBe('none');
  });

  it('warns about a high fee and needs an acknowledgement for a very high one', () => {
    const high = reviewXrplRequest(payment('200000'));
    expect(row(high, 'Network fee')).toBe('0.2 XRP');
    expect(high.level).toBe('warn');
    const drain = reviewXrplRequest(payment('950000000'));
    expect(row(drain, 'Network fee')).toBe('950 XRP');
    expect(drain.level).toBe('danger');
    expect(drain.blocked).toBe(false);
    expect(drain.reasons.join(' ')).toMatch(/network fee of 950 XRP/);
  });

  it('flags a fee it cannot read', () => {
    for (const fee of [12, '1e9', '-5', {value: '1'}]) {
      const r = reviewXrplRequest(payment(fee));
      expect(row(r, 'Network fee')).toBe('Unknown');
      expect(r.level).toBe('danger');
    }
  });
});

// The XRP Ledger (mainnet and testnet) never carries a NetworkID; a
// transaction with one is meant for another network that the same key
// controls, so it is never signed.
describe('a transaction for another network', () => {
  const payment = extra =>
    request({
      TransactionType: 'Payment',
      Destination: OTHER,
      Amount: '100000000',
      ...extra,
    });

  it('blocks a request that names a network', () => {
    for (const NetworkID of [21337, '21337', 0, 1, null, 'x']) {
      const r = reviewXrplRequest(payment({NetworkID}), ACCOUNT);
      expect(r.blocked).toBe(true);
      expect(r.level).toBe('danger');
      expect(r.reasons.join(' ')).toMatch(/another network/);
    }
    const xahau = reviewXrplRequest(payment({NetworkID: 21337}), ACCOUNT);
    expect(xahau.reasons.join(' ')).toMatch(/network ID 21337/);
  });

  it('leaves a request without a network alone', () => {
    const r = reviewXrplRequest(payment(), ACCOUNT);
    expect(r.blocked).toBe(false);
    expect(r.level).toBe('none');
    expect(getXrplNetworkIdReason({TransactionType: 'Payment'})).toBeNull();
    expect(getXrplNetworkIdReason(undefined)).toBeNull();
  });
});

// DepositPreauth lets an account deliver payments even when this account
// accepts only payments it approved.
describe('DepositPreauth', () => {
  const preauth = fields =>
    reviewXrplRequest(request({TransactionType: 'DepositPreauth', ...fields}));

  it('warns when it lets an account send to this wallet', () => {
    const r = preauth({Authorize: OTHER});
    expect(r.level).toBe('warn');
    expect(r.blocked).toBe(false);
    expect(row(r, 'Accepts payments from')).toBe(OTHER);
    expect(r.reasons.join(' ')).toMatch(
      new RegExp(`${OTHER} can then send payments to this wallet`),
    );
  });

  it('warns when it lets holders of credentials send to this wallet', () => {
    const r = preauth({
      AuthorizeCredentials: [
        {Credential: {Issuer: OTHER, CredentialType: '4B5943'}},
      ],
    });
    // The signer's ledger format has no such field, so it would be left out.
    expect(r.level).toBe('danger');
    expect(r.reasons.join(' ')).toMatch(/credentials/);
    expect(row(r, 'Not signed')).toBe('AuthorizeCredentials');
  });

  it('takes a permission back without a warning', () => {
    const r = preauth({Unauthorize: OTHER});
    expect(r.level).toBe('none');
    expect(row(r, 'No longer accepts payments from')).toBe(OTHER);
  });
});

describe('every signed field is on the screen', () => {
  const USD = {currency: 'USD', issuer: OTHER, value: '100'};
  const HEX = 'AB'.repeat(32);
  const texts = r => r.rows.map(({label, value}) => `${label}=${value}`);

  it('says that less may arrive with a partial payment', () => {
    const payment = extra =>
      reviewXrplRequest(
        request({
          TransactionType: 'Payment',
          Destination: OTHER,
          Amount: '5000000',
          Flags: 131072,
          ...extra,
        }),
      );
    const open = payment();
    expect(open.level).toBe('danger');
    expect(row(open, 'Sends up to')).toBe(`5 XRP to ${OTHER}`);
    expect(open.reasons.join(' ')).toMatch(/names no minimum/);
    // The same setting by its name, which xrpl.js turns into the number.
    expect(payment({Flags: {tfPartialPayment: true}}).level).toBe('danger');
    expect(payment({Flags: {tfPartialPayment: false}}).level).toBe('none');
    const limited = payment({DeliverMin: '4900000'});
    expect(limited.level).toBe('warn');
    expect(row(limited, 'Arrives at least')).toBe('4.9 XRP');
  });

  it('shows the memos of a payment', () => {
    const memo = data =>
      reviewXrplRequest(
        request({
          TransactionType: 'Payment',
          Destination: OTHER,
          Amount: '1',
          Memos: [{Memo: {MemoData: data}}],
        }),
      );
    const hex = text => Buffer.from(text, 'utf8').toString('hex');
    expect(row(memo(hex('order 4711')), 'Memo')).toBe('order 4711');
    expect(row(memo(hex('or\u202eder')), 'Memo (hex)')).toBe(
      hex('or\u202eder'),
    );
    expect(row(memo('ff00'), 'Memo (hex)')).toBe('ff00');
  });

  it('names the type of a memo, also when it has no text', () => {
    const memos = (...list) =>
      reviewXrplRequest(
        request({
          TransactionType: 'Payment',
          Destination: OTHER,
          Amount: '1',
          Memos: list.map(Memo => ({Memo})),
        }),
      ).rows.filter(item => item.label === 'Memo');
    const hex = text => Buffer.from(text, 'utf8').toString('hex');
    expect(
      memos(
        {MemoData: hex('ethereum'), MemoType: hex('chain')},
        {MemoType: hex('swap'), MemoFormat: hex('text/plain')},
      ).map(item => item.value),
    ).toEqual(['ethereum (type: chain)', '(no text) (type: swap, text/plain)']);
  });

  // The signer reads "1234 (yours)" as 1234 and drops the rest.
  it.each([
    [{DestinationTag: '1234\u200b56789'}],
    [{DestinationTag: '5 100200300'}],
    [{DestinationTag: 5.7}],
    [{SourceTag: '7x'}],
    [{Memos: [{Memo: {MemoData: 'Refund approved'}}]}],
  ])('refuses a value that is not signed as written: %j', fields => {
    const tx = {
      TransactionType: 'Payment',
      Account: ACCOUNT,
      Destination: OTHER,
      Amount: '1000000',
      ...fields,
    };
    const review = reviewXrplRequest(request(tx), ACCOUNT);
    expect(review.blocked).toBe(true);
    expect(review.reasons.join(' ')).toMatch(/not be signed as it is written/);
    expect(getXrplInexactValueReason(tx)).toMatch(Object.keys(fields)[0]);
  });

  it('takes the usual ways to write numbers, flags and bytes', () => {
    for (const fields of [
      {DestinationTag: 0},
      {DestinationTag: '4711', SourceTag: 4294967295},
      {Flags: {tfPartialPayment: true}},
      {Flags: 131072, Memos: [{Memo: {MemoData: '6F6b', MemoType: ''}}]},
    ]) {
      expect(
        getXrplInexactValueReason({TransactionType: 'Payment', ...fields}),
      ).toBeNull();
    }
  });

  describe('the amount of a token', () => {
    const usd = value => ({currency: 'USD', issuer: OTHER, value});
    const signedValue = amount =>
      decode(
        encode({
          TransactionType: 'Payment',
          Account: ACCOUNT,
          Destination: OTHER,
          Fee: '12',
          Sequence: 1,
          Amount: amount,
        }),
      ).Amount.value;

    it.each([
      ['5', '5'],
      ['5.0', '5'],
      ['0.0000001', '0.0000001'],
      ['1234567890.123456', '1234567890.123456'],
      ['1e3', '1000'],
      ['1E-7', '0.0000001'],
      // The highest limit of a trust line, as the ledger writes it.
      ['9999999999999999e80', `9999999999999999${'0'.repeat(80)}`],
      ['-5', '-5'],
      [5, '5'],
      [1e-7, '0.0000001'],
    ])('is shown as it is signed: %j', (value, shown) => {
      expect(signedValue(usd(value))).toBe(shown);
      const payment = reviewXrplRequest(
        request({
          TransactionType: 'Payment',
          Destination: OTHER,
          Amount: usd(value),
          SendMax: usd(value),
        }),
      );
      expect(payment.blocked).toBe(false);
      expect(row(payment, 'Sends')).toMatch(`${shown} USD (issuer`);
      expect(row(payment, 'Spends up to')).toMatch(`${shown} USD (issuer`);
    });

    it.each([
      '0x186A0',
      '0b11',
      '0o7',
      '1_000',
      '1,000',
      ' 5',
      '5 ',
      '',
      'NaN',
      'Infinity',
      '1e999999999',
      null,
      ['5'],
      {},
    ])('is refused, when it is no plain number: %j', value => {
      for (const fields of [
        {TransactionType: 'Payment', Amount: usd(value)},
        {TransactionType: 'Payment', Amount: '1', SendMax: usd(value)},
        {TransactionType: 'Payment', Amount: '1', DeliverMin: usd(value)},
        {TransactionType: 'TrustSet', LimitAmount: usd(value)},
        {TransactionType: 'OfferCreate', TakerGets: usd(value), TakerPays: '1'},
        {TransactionType: 'OfferCreate', TakerGets: '1', TakerPays: usd(value)},
        {TransactionType: 'AMMDeposit', LPTokenOut: usd(value)},
      ]) {
        const tx = {Account: ACCOUNT, Destination: OTHER, ...fields};
        const review = reviewXrplRequest(request(tx), ACCOUNT);
        expect(review).toMatchObject({level: 'danger', blocked: true});
        expect(getXrplInexactValueReason(tx)).toMatch(/not be signed as it/);
      }
    });

    it('is a whole number for a token of the newer kind', () => {
      const reason = value =>
        getXrplInexactValueReason({
          TransactionType: 'Payment',
          Amount: {mpt_issuance_id: `00000001${'11'.repeat(20)}`, value},
        });
      expect(reason('100')).toBeNull();
      ['0x64', '1e2', '1.5', ' 1', 100].forEach(value =>
        expect(reason(value)).toMatch(/Amount/),
      );
    });
  });

  it('shows the account and the tag of an X-address, as they are signed', () => {
    const x = 'XVLhHMPHU98es4dbozjVtdWzVrDjtV8AqEL4xcZj5whKbmc';
    const tx = extractXrplTxJson({
      tx_json: {TransactionType: 'Payment', Destination: x, Amount: '1'},
    });
    expect(tx.Destination).toBe('rGWrZyQqhTp9Xu7G5Pkayo7bXjH4k4QYpf');
    const review = reviewXrplRequest(request(tx));
    expect(row(review, 'Sends')).toMatch(
      /to rGWrZyQqhTp9Xu7G5Pkayo7bXjH4k4QYpf/,
    );
    expect(row(review, 'Destination tag')).toBe(String(tx.DestinationTag));
  });

  it('shows when a DEX offer ends, what it cancels and its settings', () => {
    const offer = extra =>
      reviewXrplRequest(
        request({
          TransactionType: 'OfferCreate',
          TakerGets: '1000000',
          TakerPays: USD,
          ...extra,
        }),
      );
    const r = offer({OfferSequence: 77, Flags: 0x80000, Expiration: 820540800});
    expect(row(r, 'Also cancels your offer')).toBe('77');
    expect(row(r, 'Valid until')).toBe('2026-01-01 00:00 UTC');
    expect(row(r, 'Settings')).toMatch(/whole first amount/);
    expect(row(r, 'Reserve')).toMatch(/0\.2 XRP/);
    expect(r.level).toBe('none');
    expect(row(offer({Flags: 0x20000}), 'Reserve')).toBeUndefined();
    expect(offer({Expiration: 'soon'}).level).toBe('danger');
  });

  it('names a token of the newer kind by its ID', () => {
    const r = reviewXrplRequest(
      request({
        TransactionType: 'Payment',
        Destination: OTHER,
        Amount: {mpt_issuance_id: '00000012A407', value: '5'},
      }),
    );
    expect(row(r, 'Sends')).toBe(
      `5 (smallest unit) of token 00000012A407 to ${OTHER}`,
    );
  });

  it.each([
    [
      'EscrowCreate',
      {Amount: '1000000000', Destination: OTHER, FinishAfter: 820540800},
      /locks 1000 XRP for .* never take it back/,
      `Receiver=${OTHER}`,
    ],
    [
      'EscrowCreate',
      {Amount: '1000000', Destination: OTHER, CancelAfter: 820540800},
      /take it back only from 2026-01-01 00:00 UTC/,
      'Can be cancelled from=2026-01-01 00:00 UTC',
    ],
    [
      'CheckCreate',
      {SendMax: '7000000', Destination: OTHER},
      /take up to 7 XRP from this account at any time/,
      'Can take up to=7 XRP',
    ],
    [
      'PaymentChannelCreate',
      {Amount: '7000000', Destination: OTHER, SettleDelay: 60, PublicKey: 'ED'},
      /locks 7 XRP in a payment channel/,
      'Key of the payment channel=ED',
    ],
    [
      'PaymentChannelFund',
      {Channel: HEX, Amount: '1000000'},
      /another 1 XRP/,
      `Payment channel=${HEX}`,
    ],
  ])('explains %s and marks it as danger', (type, fields, reason, shown) => {
    const r = reviewXrplRequest(request({TransactionType: type, ...fields}));
    expect(r.level).toBe('danger');
    expect(r.blocked).toBe(false);
    expect(r.reasons.join(' ')).toMatch(reason);
    expect(texts(r)).toContain(shown);
  });

  it('names what is left out when signing', () => {
    const tx = {
      TransactionType: 'Payment',
      Destination: OTHER,
      Amount: '5000000',
      'You receive': '1000 XRP',
      constructor: 'x',
    };
    const r = reviewXrplRequest(request(tx));
    expect(row(r, 'You receive')).toBeUndefined();
    expect(row(r, 'Not signed')).toBe('You receive, constructor');
    expect(r.level).toBe('danger');
  });

  it('reads DeliverMax as the amount, for the screen and the signer', () => {
    const tx = {
      TransactionType: 'Payment',
      DeliverMax: '5',
      Destination: OTHER,
    };
    expect(extractXrplTxJson({tx_json: tx})).toEqual({
      TransactionType: 'Payment',
      Amount: '5',
      Destination: OTHER,
    });
    const both = {...tx, Amount: '6'};
    expect(extractXrplTxJson({tx_json: both})).toBe(both);
    expect(row(reviewXrplRequest(request(both)), 'Not signed')).toBe(
      'DeliverMax',
    );
  });

  // Whatever the signer's ledger format takes from the request has a row.
  const EXTRA = {
    SourceTag: 9001,
    DestinationTag: 9002,
    InvoiceID: HEX,
    Expiration: 820540800,
    OfferSequence: 9003,
    TicketSequence: 9004,
    LPTokenOut: {...USD, value: '9005'},
    EPrice: {...USD, value: '9006'},
    Owner: OTHER,
    NFTokenSellOffer: HEX.replace('AB', 'CD'),
    NFTokenBrokerFee: '9007000000',
    SendMax: {...USD, value: '9008'},
    Memos: [{Memo: {MemoData: '39303039'}}],
  };
  it.each([
    ['Payment', {Amount: '1', Destination: OTHER}],
    ['AccountDelete', {Destination: OTHER}],
    ['OfferCreate', {TakerGets: '1', TakerPays: USD}],
    ['OfferCancel', {}],
    ['TrustSet', {LimitAmount: USD}],
    ['AMMDeposit', {Asset: {currency: 'XRP'}, Asset2: USD_ASSET, Amount: '1'}],
    ['AMMWithdraw', {Asset: {currency: 'XRP'}, Asset2: USD_ASSET}],
    ['NFTokenCreateOffer', {NFTokenID: HEX, Amount: '1'}],
    ['NFTokenAcceptOffer', {}],
    ['NFTokenBurn', {NFTokenID: HEX}],
    ['TicketCreate', {TicketCount: 1}],
    ['SetRegularKey', {}],
    ['DepositPreauth', {Authorize: OTHER}],
    ['CheckCreate', {Destination: OTHER}],
    ['ClaimUnknown', {}],
  ])('shows all of %s', (type, fields) => {
    const tx = {TransactionType: type, ...fields, ...EXTRA};
    const shown = texts(reviewXrplRequest(request(tx))).join('\n');
    const signed =
      type === 'ClaimUnknown'
        ? EXTRA
        : decode(
            encodeForSigning({
              Account: ACCOUNT,
              Fee: '12',
              Sequence: 1,
              ...tx,
            }).slice(8),
          );
    Object.keys(EXTRA).forEach(name => {
      expect(signed[name]).toBeDefined();
    });
    [
      '9001',
      '9002',
      HEX,
      '2026-01-01 00:00 UTC',
      '9003',
      '9004',
      '9005 USD',
      '9006 USD',
      OTHER,
      'CDAB',
      '9007 XRP',
      '9008 USD',
      '9009',
    ].forEach(text => expect(shown).toContain(text));
  });
});

describe('rights given to another account', () => {
  const permissions = [{Permission: {PermissionValue: 'Payment'}}];
  const delegate = {
    TransactionType: 'DelegateSet',
    Account: ACCOUNT,
    Authorize: OTHER,
    Permissions: permissions,
  };
  const batch = (...inner) => ({
    TransactionType: 'Batch',
    Flags: 0x10000,
    RawTransactions: inner.map(tx => ({RawTransaction: tx})),
  });

  it('refuses DelegateSet that gives rights, not one that takes them back', () => {
    expect(getXrplTakeoverReason(delegate)).toMatch(/another account act/);
    expect(
      getXrplTakeoverReason({...delegate, TransactionType: 64}),
    ).toBeNull();
    expect(
      getXrplTakeoverReason(
        extractXrplTxJson({tx_json: {...delegate, TransactionType: 64}}),
      ),
    ).toMatch(/another account act/);
    expect(
      getXrplTakeoverReason({...delegate, Permissions: 'x'}),
    ).not.toBeNull();
    expect(getXrplTakeoverReason({...delegate, Permissions: []})).toBeNull();
    expect(reviewXrplRequest(request(delegate)).blocked).toBe(true);
  });

  it.each([
    ['a second key', {TransactionType: 'SetRegularKey', RegularKey: OTHER}],
    ['a second key by code', {TransactionType: 5, RegularKey: OTHER}],
    ['rights for another account', delegate],
    ['another network', {TransactionType: 'Payment', NetworkID: 21337}],
    ['no readable transaction', undefined],
    ['a type it cannot read', {TransactionType: ['Payment']}],
  ])('refuses a Batch with %s inside', (_name, inner) => {
    const tx = batch({TransactionType: 'Payment', Account: ACCOUNT}, inner);
    expect(getXrplTakeoverReason(tx)).not.toBeNull();
    expect(reviewXrplRequest(request(tx)).blocked).toBe(true);
  });

  it('refuses a Batch it cannot read', () => {
    expect(
      getXrplTakeoverReason({TransactionType: 'Batch', RawTransactions: {}}),
    ).toMatch(/cannot read/);
  });

  it('lists what each transaction of a Batch does', () => {
    const r = reviewXrplRequest(
      request(
        batch(
          {
            TransactionType: 'Payment',
            Account: ACCOUNT,
            Destination: OTHER,
            Amount: '900000000',
            Flags: 0x40000000,
          },
          {TransactionType: 'OfferCancel', Account: OTHER, OfferSequence: 5},
        ),
      ),
    );
    expect(r.level).toBe('danger');
    expect(r.blocked).toBe(false);
    expect(row(r, 'Settings')).toBe('All of them or none');
    expect(row(r, 'Transaction 1: Sends')).toBe(`900 XRP to ${OTHER}`);
    expect(row(r, 'Transaction 2: Acts for')).toBe(OTHER);
    expect(row(r, 'Transaction 2: Number')).toBe('5');
  });
});

/*
 * The standard form of xrpl_signTransaction. `submit` missed, the wallet would
 * send a payment that the site only wanted signed; `submit` read where there
 * is none, the site waits for a payment nobody sent.
 */
describe('the standard form {tx_json, autofill, submit}', () => {
  const PAYMENT = {
    TransactionType: 'Payment',
    Account: ACCOUNT,
    Destination: OTHER,
    Amount: '1500000',
  };
  // The account of this key is ACCOUNT_OF_KEY.
  const KEY =
    '034F355BDCB7CC0AF728EF3CCEB9615D90684BB5B2CA5F859AB0F0B704075871AA';
  const ACCOUNT_OF_KEY = deriveAddress(KEY);
  const read = (extra, tx = PAYMENT) =>
    readXrplRequest({tx_json: tx, ...extra});
  const review = (extra, tx = PAYMENT) =>
    reviewXrplRequest({tx_json: tx, ...extra}, tx.Account);

  it.each([
    ['nothing', {}, true, true],
    ['submit off', {submit: false}, false, true],
    ['submit off in the options', {options: {submit: false}}, false, true],
    ['both places', {submit: false, options: {submit: false}}, false, true],
    ['autofill off', {autofill: false}, true, false],
    ['both on', {autofill: true, submit: true}, true, true],
    [
      'both off in the options',
      {options: {autofill: false, submit: false}},
      false,
      false,
    ],
  ])('reads the switches: %s', (_, extra, isSent, autofill) => {
    const complete = {
      ...PAYMENT,
      Fee: '12',
      Sequence: 5,
      LastLedgerSequence: 9,
    };
    const {refusal, ...others} = read(extra, complete);
    expect(refusal).toBeNull();
    expect(others).toMatchObject({isStandard: true, isSent, autofill});
    expect(others.tx).toEqual(complete);
  });

  it.each([
    ['a text', {submit: 'false'}],
    ['a number', {submit: 0}],
    ['null', {submit: null}],
    ['null in the options', {options: {submit: null}}],
    ['two values', {submit: true, options: {submit: false}}],
    ['two values the other way', {submit: false, options: {submit: true}}],
    ['autofill as a text', {autofill: 'false'}],
  ])('blocks a switch that is not clear: %s', (_, extra) => {
    expect(read(extra).refusal).toMatch(/does not say clearly/);
    expect(read(extra).isSent).toBe(false);
    const r = review(extra);
    expect(r.blocked).toBe(true);
    expect(r.reasons.join()).toMatch(/does not say clearly.*cannot be signed/);
  });

  it('says on the screen what happens after Confirm', () => {
    expect(row(review({}), 'When you confirm')).toBe('Sent to the network');
    expect(row(review({submit: false}), 'When you confirm')).toBe(
      'Only signed, the site can send it',
    );
    expect(review({}).level).toBe('none');
    expect(row(review({}), 'Sends')).toBe(`1.5 XRP to ${OTHER}`);
  });

  it('says nothing about it for the older form, which has no switches', () => {
    const old = {transaction: PAYMENT, submit: true, autofill: false};
    expect(readXrplRequest(old)).toMatchObject({
      isStandard: false,
      isSent: false,
      refusal: null,
      tx: PAYMENT,
    });
    expect(row(reviewXrplRequest(old, ACCOUNT), 'When you confirm')).toBe(
      undefined,
    );
  });

  // The other method always had one form only, and its name says "submit".
  it('takes the form for xrpl_signTransaction only', () => {
    const data = {tx_json: PAYMENT, submit: false};
    const blocked = method => reviewXrplRequest(data, ACCOUNT, method).blocked;
    expect(blocked('xrpl_signTransaction')).toBe(false);
    expect(blocked('xrpl_submitTransaction')).toBe(true);
  });

  it('shows the last ledger of the site, which is signed as it is', () => {
    const r = review({}, {...PAYMENT, LastLedgerSequence: 90});
    expect(row(r, 'Last ledger (set by the site)')).toBe('90');
  });

  it.each([
    ['everything', {}, /network fee, no sequence number and no last ledger/],
    ['the fee', {Sequence: 1, LastLedgerSequence: 9}, /has no network fee\./],
    ['the last ledger', {Sequence: 1, Fee: '12'}, /has no last ledger\./],
    [
      'a sequence that is null',
      {Sequence: null, Fee: '12', LastLedgerSequence: 9},
      /has no sequence number\./,
    ],
    [
      'settings as numbers',
      {
        Sequence: 1,
        Fee: '12',
        LastLedgerSequence: 9,
        Flags: {tfPartialPayment: true},
      },
      /names its settings/,
    ],
  ])('blocks autofill: false without %s', (_, fields, reason) => {
    const r = review({autofill: false}, {...PAYMENT, ...fields});
    expect(r.blocked).toBe(true);
    expect(r.reasons.join()).toMatch(reason);
  });

  it('warns about a signed transaction that never runs out', () => {
    const tx = {...PAYMENT, Fee: '12', Sequence: 0, TicketSequence: 4};
    const r = review({autofill: false, submit: false}, tx);
    expect(r).toMatchObject({blocked: false, level: 'warn'});
    expect(r.reasons.join()).toMatch(/at any later time/);
  });

  it.each([
    ['tx_signer', {tx_signer: OTHER}, {}],
    ['Signers', {}, {Signers: []}],
    ['an empty key', {}, {SigningPubKey: ''}],
  ])('blocks a request for a shared account: %s', (_, extra, fields) => {
    const r = review(extra, {...PAYMENT, ...fields});
    expect(r.blocked).toBe(true);
    expect(r.reasons.join()).toMatch(/shared account/);
  });

  it('takes the key of the wallet only', () => {
    const tx = {...PAYMENT, Account: ACCOUNT_OF_KEY};
    expect(review({}, {...tx, SigningPubKey: KEY}).blocked).toBe(false);
    expect(review({}, {...tx, SigningPubKey: KEY.toLowerCase()}).blocked).toBe(
      false,
    );
    for (const SigningPubKey of [`02${KEY.slice(2)}`, 'junk', 7]) {
      const r = review({}, {...tx, SigningPubKey});
      expect(r.blocked).toBe(true);
      expect(r.reasons.join()).toMatch(/not the key of this wallet/);
    }
  });

  it('blocks two transactions in one request', () => {
    const r = review({transaction: {...PAYMENT, Amount: '1'}});
    expect(r.blocked).toBe(true);
    expect(r.reasons.join()).toMatch(/two transactions/);
  });

  it.each([
    ['a text', JSON.stringify(PAYMENT)],
    ['null', null],
    ['a list', [PAYMENT]],
    ['one inside another', {tx_json: PAYMENT}],
    ['one inside a transaction', {transaction: PAYMENT}],
  ])('blocks a tx_json that is %s', (_, tx_json) => {
    expect(reviewXrplRequest({tx_json}, ACCOUNT).blocked).toBe(true);
  });

  it.each([
    [{fee: {amount: 5}}, 'fee'],
    [{options: {includesFee: true, submit: true}}, 'options.includesFee'],
    [{options: 'submit'}, 'options'],
  ])('names what it does not use: %j', (extra, name) => {
    const r = review(extra);
    expect(row(r, 'Not used')).toBe(name);
    expect(r).toMatchObject({level: 'danger', blocked: false});
  });

  it.each([
    ['another account', {Account: OTHER}, /another XRP account/],
    ['another network', {NetworkID: 21337}, /another network/],
    [
      'a new key',
      {TransactionType: 'SetRegularKey', RegularKey: OTHER},
      /sign for your XRP account/,
    ],
    ['a value cut short', {DestinationTag: '4x'}, /as it is written/],
  ])('keeps the checks of the older form: %s', (_, fields, reason) => {
    const r = reviewXrplRequest({tx_json: {...PAYMENT, ...fields}}, ACCOUNT);
    expect(r.blocked).toBe(true);
    expect(r.reasons.join()).toMatch(reason);
  });

  it('keeps the warning about a very high fee', () => {
    expect(review({}, {...PAYMENT, Fee: '90000000'}).level).toBe('danger');
  });

  // Without the wallet's own end the signature can be good for years.
  it('warns when a transaction that is only signed ends when the site says', () => {
    const tx = {...PAYMENT, LastLedgerSequence: 4294967295};
    const r = review({submit: false}, tx);
    expect(r).toMatchObject({blocked: false, level: 'warn'});
    expect(r.reasons.join()).toMatch(/until the last ledger/);
    expect(review({}, tx).level).toBe('none');
    expect(review({submit: false}).level).toBe('none');
  });

  // The site compares the answer with what it asked for.
  it.each([
    ['a field the wallet cannot sign', {CredentialIDs: ['AB'.repeat(32)]}],
    ['two different amounts', {DeliverMax: '7'}],
  ])('blocks %s', (_, fields) => {
    const r = review({}, {...PAYMENT, ...fields});
    expect(r.blocked).toBe(true);
    expect(r.reasons.join()).toMatch(
      new RegExp(`\\(${Object.keys(fields)[0]}\\).*cannot be signed`),
    );
  });

  it('reads the older form when tx_json is null beside it', () => {
    const data = {transaction: PAYMENT, tx_json: null};
    expect(readXrplRequest(data)).toMatchObject({
      isStandard: false,
      tx: PAYMENT,
    });
  });
});

// The two versions of the library read such a value in different ways: one
// sent 5000 XRP where the other one stopped.
describe('a value that is not what the ledger format wants', () => {
  const PAYMENT = {
    TransactionType: 'Payment',
    Account: ACCOUNT,
    Destination: OTHER,
    Amount: '1',
  };
  it.each([
    ['Amount', '5e9'],
    ['Amount', ' 5 '],
    ['Amount', '0x10'],
    ['Amount', '-5'],
    ['Amount', '1.5'],
    ['Amount', ''],
    ['Amount', 5],
    ['Amount', null],
    ['SendMax', '5e9'],
    ['DeliverMin', '5e9'],
    ['Fee', '5e6'],
    ['Fee', 12],
    ['Destination', null],
    ['LastLedgerSequence', {}],
    ['LastLedgerSequence', [600]],
    ['LastLedgerSequence', '4294967900'],
    ['Sequence', 4294967301],
    ['DestinationTag', 4294967296],
    ['Flags', '131072'],
  ])('blocks %s: %j', (name, value) => {
    const tx = {...PAYMENT, [name]: value};
    for (const data of [request(tx), {tx_json: tx}]) {
      const r = reviewXrplRequest(data, ACCOUNT);
      expect(r.blocked).toBe(true);
      expect(r.reasons.join()).toContain(`(${name})`);
    }
  });

  it('blocks an amount given twice, once as null', () => {
    const tx = {...PAYMENT, Amount: null, DeliverMax: '5000000000'};
    expect(reviewXrplRequest(request(tx), ACCOUNT).blocked).toBe(true);
  });

  it.each([
    ['OfferCreate', 'TakerGets', {TakerPays: '1'}],
    ['OfferCreate', 'TakerPays', {TakerGets: '1'}],
    ['EscrowCreate', 'Amount', {Destination: OTHER}],
  ])('blocks %s with an odd %s', (TransactionType, name, others) => {
    const tx = {TransactionType, Account: ACCOUNT, ...others, [name]: '5e9'};
    expect(reviewXrplRequest(request(tx), ACCOUNT).blocked).toBe(true);
  });

  it.each([
    {Fee: null},
    {Account: null},
    {Fee: '12'},
    {Amount: '100000000000000000'},
    {Amount: {currency: 'USD', issuer: OTHER, value: '1.5'}},
    {DestinationTag: 4294967295},
    {DestinationTag: '7'},
    {Flags: 131072},
    {Flags: {tfPartialPayment: false}},
  ])('still takes %j', fields => {
    const tx = {...PAYMENT, ...fields};
    expect(reviewXrplRequest(request(tx), ACCOUNT).blocked).toBe(false);
  });

  it('blocks what it cannot read', () => {
    const tx = {...PAYMENT, Amount: {value: '1'}};
    const r = reviewXrplRequest(request(tx), ACCOUNT);
    expect(r).toMatchObject({blocked: true, level: 'danger'});
  });
});
