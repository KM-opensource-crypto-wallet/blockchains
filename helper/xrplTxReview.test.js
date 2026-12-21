/**
 * XRPL WalletConnect transaction review (xrpl_signTransaction,
 * xrpl_submitTransaction). The tx JSON is extracted exactly as RippleChain
 * extracts it before signing.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/xrplTxReview.test.js
 */
import {
  extractXrplTxJson,
  getXrplNetworkIdReason,
  getXrplTakeoverReason,
  getXrplUnreadableTypeReason,
  reviewXrplRequest,
  XRPL_TRANSACTION_TYPE_NAMES,
} from 'dok-wallet-blockchain-networks/helper/xrplTxReview';

const ACCOUNT = 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe';
const OTHER = 'rUn84CUYbNjRoTQ6mSW7BVJPSVJNLb1QLo';
const request = tx => ({transaction: {tx_json: {Account: ACCOUNT, ...tx}}});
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
      ['uses an unknown setting', {Flags: 16777216}, /settings/],
    ])('warns when it %s', (_l, extra, reason) => {
      const r = trustSet(extra);
      expect(r.level).toBe('warn');
      expect(r.reasons.join(' ')).toMatch(reason);
    });

    it('flags settings it cannot read as danger', () => {
      expect(trustSet({Flags: 'abc'}).level).toBe('danger');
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
      request({TransactionType: 'PaymentChannelCreate', Amount: '1000000'}),
    );
    expect(r.level).toBe('danger');
    expect(r.blocked).toBe(false);
    expect(r.reasons.join(' ')).toMatch(/PaymentChannelCreate.*not checked/);
  });

  it('flags a request without a transaction type as danger', () => {
    expect(reviewXrplRequest({}).level).toBe('danger');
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
    expect(row(r, 'Flags')).toBe('524288');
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
    expect(r.level).toBe('warn');
    expect(r.reasons.join(' ')).toMatch(/credentials/);
  });

  it('takes a permission back without a warning', () => {
    const r = preauth({Unauthorize: OTHER});
    expect(r.level).toBe('none');
    expect(row(r, 'No longer accepts payments from')).toBe(OTHER);
  });
});
