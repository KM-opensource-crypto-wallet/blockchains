/**
 * eth_signTypedData review: permit-style signatures show spender, token,
 * amount and expiry; unlimited ones, marketplace orders and a domain chain
 * other than the session's need an acknowledgement. So do Safe transactions,
 * 1inch / CoW orders and typed data of a kind the wallet does not know, whose
 * signed fields are all listed; a param that cannot be read is blocked.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/evmTypedDataReview.test.js
 */
import {
  parseEvmTypedDataParam,
  reviewEvmTypedData,
} from 'dok-wallet-blockchain-networks/helper/evmTypedDataReview';

const TOKEN = '0x1111111111111111111111111111111111111111';
const SPENDER = '0x2222222222222222222222222222222222222222';
const OWNER = '0x3333333333333333333333333333333333333333';
const PERMIT2 = '0x000000000022D473030F116dDEE9F6B43aC78BA3';
const MAX_UINT256 = (2n ** 256n - 1n).toString();
const MAX_UINT160 = (2n ** 160n - 1n).toString();
const DEADLINE = 1798761600; // 2027-01-01 00:00 UTC

// The fields of the domain, declared as real payloads do.
const DOMAIN = [
  {name: 'name', type: 'string'},
  {name: 'chainId', type: 'uint256'},
  {name: 'verifyingContract', type: 'address'},
];

// Declares every field of `value` in `types`, and returns its type.
const declare = (types, name, value) => {
  if (Array.isArray(value)) {
    return `${declare(types, name, value[0])}[]`;
  }
  if (value && typeof value === 'object') {
    types[name] = Object.keys(value).map(key => ({
      name: key,
      type: declare(types, `${name}_${key}`, value[key]),
    }));
    return name;
  }
  return {number: 'uint256', boolean: 'bool'}[typeof value] ?? 'string';
};
// Declares every message field, as real payloads do.
const typed = (primaryType, message, domain = {}) => {
  const types = {EIP712Domain: DOMAIN, [primaryType]: []};
  declare(types, primaryType, message);
  return JSON.stringify({
    types,
    primaryType,
    domain: {chainId: 1, ...domain},
    message,
  });
};
const row = (review, label) => review.rows.find(r => r.label === label)?.value;

describe('reviewEvmTypedData', () => {
  it('lists every signed field of typed data it does not know, as danger', () => {
    const review = reviewEvmTypedData(
      typed(
        'Login',
        {contents: 'Sign in'},
        {name: 'Example', verifyingContract: TOKEN},
      ),
      {chainId: 'eip155:1'},
    );
    expect(review.level).toBe('danger');
    expect(review.blocked).toBeUndefined();
    expect(row(review, 'Type')).toBe('Login');
    expect(row(review, 'For')).toBe(`Example (${TOKEN})`);
    expect(row(review, 'contents')).toBe('Sign in');
    expect(review.reasons).toHaveLength(1);
  });

  it('lists nested fields by path, and only what is really signed', () => {
    const data = {
      types: {
        EIP712Domain: DOMAIN,
        Item: [
          {name: 'token', type: 'address'},
          {name: 'ids', type: 'uint256[]'},
        ],
        Deal: [
          {name: 'maker', type: 'address'},
          {name: 'items', type: 'Item[]'},
        ],
      },
      primaryType: 'Deal',
      domain: {chainId: 1},
      message: {
        maker: OWNER,
        items: [
          {token: TOKEN, ids: ['1', '2'], note: 'not signed'},
          {token: SPENDER, ids: ['3']},
        ],
        extra: 'not signed',
      },
    };
    const review = reviewEvmTypedData(JSON.stringify(data), {
      chainId: 'eip155:1',
    });
    expect(review.level).toBe('danger');
    expect(review.rows).toEqual([
      {label: 'Type', value: 'Deal'},
      {label: 'maker', value: OWNER},
      {label: 'items 1.token', value: TOKEN},
      {label: 'items 1.ids', value: '["1","2"]'},
      {label: 'items 2.token', value: SPENDER},
      {label: 'items 2.ids', value: '["3"]'},
    ]);
  });

  it('says how many fields are left when there are too many to list', () => {
    const message = Object.fromEntries(
      Array.from({length: 45}, (_, i) => [`f${i}`, String(i)]),
    );
    const review = reviewEvmTypedData(typed('Big', message), {
      chainId: 'eip155:1',
    });
    expect(row(review, 'f39')).toBe('39');
    expect(row(review, 'f40')).toBeUndefined();
    expect(row(review, 'More fields')).toMatch(/^5 more/);
  });

  describe('Safe transaction', () => {
    const SAFE = '0x4444444444444444444444444444444444444444';
    const safeTx = (overrides, context) =>
      reviewEvmTypedData(
        typed(
          'SafeTx',
          {
            to: TOKEN,
            value: '10000000000000000000',
            data: '0x',
            operation: 0,
            safeTxGas: '0',
            baseGas: '0',
            gasPrice: '0',
            gasToken: '0x0000000000000000000000000000000000000000',
            refundReceiver: '0x0000000000000000000000000000000000000000',
            nonce: 7,
            ...overrides,
          },
          {verifyingContract: SAFE},
        ),
        {chainId: 'eip155:1', walletAddress: OWNER, ...context},
      );

    it('does not call a token of this wallet unknown', () => {
      const transfer = {
        value: '0',
        data: `0xa9059cbb${SPENDER.slice(2).padStart(64, '0')}${'5'.padStart(
          64,
          '0',
        )}`,
      };
      const about = context => safeTx(transfer, context).reasons.join(' ');
      expect(about()).toMatch(/not a token of this wallet/);
      expect(about({knownTokens: [TOKEN.toLowerCase()]})).not.toMatch(
        /not a token of this wallet/,
      );
    });

    it('shows the account, receiver and amount, as danger', () => {
      const review = safeTx();
      expect(review.kind).toBe('safeTransaction');
      expect(review.level).toBe('danger');
      expect(review.rows).toEqual([
        {label: 'Safe account', value: SAFE},
        {label: 'To', value: TOKEN},
        {label: 'Amount', value: "10 of the network's coin"},
        {label: 'Safe nonce', value: '7'},
      ]);
    });

    it('reads the call the Safe makes', () => {
      const review = safeTx({
        value: '0',
        data: `0x095ea7b3${SPENDER.slice(2).padStart(64, '0')}${'f'.repeat(
          64,
        )}`,
      });
      expect(row(review, 'Call')).toMatch(/^approve\(/);
      expect(row(review, 'Call: Spender')).toBe(SPENDER);
      expect(row(review, 'Call: Amount / Token ID')).toBe('Unlimited');
      expect(review.reasons.join(' ')).toMatch(/In the Safe: Gives 0x2222/);
    });

    it('names a delegate call, a gas refund and data it cannot read', () => {
      const review = safeTx({
        operation: 1,
        data: '0xdeadbeef',
        gasPrice: '5',
        baseGas: '2000000000000',
        gasToken: TOKEN,
        refundReceiver: SPENDER,
      });
      expect(row(review, 'Type')).toBe('Delegate call');
      expect(row(review, 'Call data')).toBe('0xdeadbeef');
      expect(row(review, 'Gas refund to')).toBe(SPENDER);
      expect(row(review, 'Fixed gas refund')).toBe(
        `10000000000000 of ${TOKEN}`,
      );
      const text = review.reasons.join(' ');
      expect(text).toMatch(/full control over the Safe/);
      expect(text).toMatch(/gas refund out of the Safe/);
      expect(text).toMatch(/could not be decoded/);
    });
  });

  describe('swap orders', () => {
    const ZERO = '0x0000000000000000000000000000000000000000';
    const review = (message, walletAddress = OWNER) =>
      reviewEvmTypedData(typed('Order', message, {name: 'Order book'}), {
        chainId: 'eip155:1',
        walletAddress,
      });
    const oneInch = {
      salt: '1',
      maker: OWNER,
      receiver: ZERO,
      makerAsset: TOKEN,
      takerAsset: SPENDER,
      makingAmount: '1000',
      takingAmount: '2000',
      // Filled whole or not at all.
      makerTraits: (2n ** 255n).toString(),
    };
    const cow = {
      sellToken: TOKEN,
      buyToken: SPENDER,
      receiver: OWNER,
      sellAmount: '1000',
      buyAmount: '2000',
      validTo: DEADLINE,
      appData: '0x00',
      feeAmount: '5',
      kind: 'sell',
      partiallyFillable: false,
      sellTokenBalance: 'erc20',
      buyTokenBalance: 'erc20',
    };

    it('shows a 1inch order: what is given, received and who is paid', () => {
      const result = review(oneInch);
      expect(result.kind).toBe('order');
      expect(result.level).toBe('danger');
      expect(result.rows).toEqual([
        {
          label: 'You give',
          value: `1000 of ${TOKEN}`,
          asset: {contract: TOKEN, amount: '1000'},
        },
        {
          label: 'You get at least',
          value: `2000 of ${SPENDER}`,
          asset: {contract: SPENDER, amount: '2000'},
        },
        {label: 'Paid to', value: 'This wallet'},
      ]);
    });

    it('says when an order can be filled in parts', () => {
      const parts = message => row(review(message), 'Can be filled in parts');
      expect(parts(cow)).toBeUndefined();
      expect(parts({...cow, partiallyFillable: true})).toBe('Yes');
      // The signer reads any text here as yes.
      expect(parts({...cow, partiallyFillable: 'false'})).toBe('Yes');
      expect(parts(oneInch)).toBeUndefined();
      expect(parts({...oneInch, makerTraits: '0'})).toBe('Yes');
    });

    it('does not promise an amount a contract can change', () => {
      const changed = {
        ...oneInch,
        makerTraits: (2n ** 255n + 2n ** 249n).toString(),
      };
      const {makerTraits, ...older} = oneInch;
      [changed, older].forEach(message => {
        const result = review(message);
        expect(row(result, 'You get at least')).toBeUndefined();
        expect(row(result, 'You get')).toBe(`2000 of ${SPENDER}`);
        expect(row(result, 'What you get can change')).toMatch(/^Yes/);
      });
      expect(row(review(oneInch), 'What you get can change')).toBeUndefined();
    });

    it('shows a CoW order with its fee and end time', () => {
      const result = review(cow);
      expect(row(result, 'You give')).toBe(`1005 of ${TOKEN}`);
      expect(row(result, 'Paid to')).toBe('This wallet');
      expect(row(result, 'Valid until')).toMatch(/^2027-01-01/);
    });

    it('says so when someone else is paid or all can be taken', () => {
      const paid = review({...cow, receiver: SPENDER});
      expect(row(paid, 'Paid to')).toBe(SPENDER);
      expect(paid.reasons.join(' ')).toMatch(/not paid to this wallet/);
      const all = review({...oneInch, makingAmount: MAX_UINT256});
      expect(row(all, 'You give')).toBe(`Unlimited of ${TOKEN}`);
      expect(all.reasons.join(' ')).toMatch(/can take all of this token/);
    });

    it('shows an order of another account as that', () => {
      const result = review({...oneInch, maker: SPENDER});
      expect(row(result, 'Order of')).toBe(SPENDER);
      expect(row(result, 'Paid to')).toBe(SPENDER);
      expect(result.reasons.join(' ')).toMatch(/not paid to this wallet/);
    });
  });

  it('lists the order behind a Permit2 witness transfer', () => {
    const data = {
      types: {
        EIP712Domain: DOMAIN,
        TokenPermissions: [
          {name: 'token', type: 'address'},
          {name: 'amount', type: 'uint256'},
        ],
        Witness: [{name: 'recipient', type: 'address'}],
        PermitWitnessTransferFrom: [
          {name: 'permitted', type: 'TokenPermissions'},
          {name: 'spender', type: 'address'},
          {name: 'nonce', type: 'uint256'},
          {name: 'deadline', type: 'uint256'},
          {name: 'witness', type: 'Witness'},
        ],
      },
      primaryType: 'PermitWitnessTransferFrom',
      domain: {chainId: 1, name: 'Permit2', verifyingContract: PERMIT2},
      message: {
        permitted: {token: TOKEN, amount: '5'},
        spender: SPENDER,
        nonce: '0',
        deadline: DEADLINE,
        witness: {recipient: SPENDER},
      },
    };
    const review = reviewEvmTypedData(JSON.stringify(data), {
      chainId: 'eip155:1',
    });
    expect(row(review, 'witness.recipient')).toBe(SPENDER);
  });

  it('flags a domain chain that differs from the session chain', () => {
    const review = reviewEvmTypedData(
      typed('Login', {contents: 'x'}, {chainId: 137}),
      {chainId: 'eip155:1'},
    );
    expect(review.level).toBe('danger');
    expect(review.reasons.join(' ')).toMatch(/chain 137/);
    expect(row(review, 'Signature chain')).toBe('137');
  });

  describe('a permit that does not say everything', () => {
    const PERMIT = {
      owner: OWNER,
      spender: SPENDER,
      value: '1000',
      nonce: 0,
      deadline: DEADLINE,
    };
    const permit2 = {
      details: {token: TOKEN, amount: '1000', expiration: DEADLINE, nonce: 0},
      spender: SPENDER,
      sigDeadline: DEADLINE,
    };
    const once = {
      permitted: {token: TOKEN, amount: '1000'},
      spender: SPENDER,
      nonce: 0,
      deadline: DEADLINE,
    };
    const authorization = {
      from: OWNER,
      to: SPENDER,
      value: '1000',
      validAfter: 0,
      validBefore: DEADLINE,
      nonce: '0x01',
    };
    // Declares only the fields of `domain` that are in `declared`.
    const reviewWith = (primaryType, message, domain, declared) => {
      const data = JSON.parse(typed(primaryType, message, domain));
      data.types.EIP712Domain = declared.map(name => ({
        name,
        type: {chainId: 'uint256', salt: 'bytes32'}[name] ?? 'address',
      }));
      return reviewEvmTypedData(JSON.stringify(data), {chainId: 'eip155:1'});
    };
    const saltOf = chain => `0x${chain.toString(16).padStart(64, '0')}`;
    const KINDS = [
      ['Permit', PERMIT],
      ['PermitSingle', permit2],
      ['PermitTransferFrom', once],
      ['TransferWithAuthorization', authorization],
    ];

    it.each(KINDS)('is a warning when %s says everything', (type, message) => {
      const review = reviewWith(type, message, {verifyingContract: TOKEN}, [
        'chainId',
        'verifyingContract',
      ]);
      expect(review.level).toBe('warn');
      expect(row(review, 'Signature chain')).toBeUndefined();
    });

    it.each(KINDS)('is danger when %s names no network', (type, message) => {
      const cases = [
        [{chainId: undefined}, ['verifyingContract']],
        [
          {chainId: undefined, salt: `0x${'ab'.repeat(32)}`},
          ['verifyingContract', 'salt'],
        ],
        [{chainId: undefined, salt: saltOf(0)}, ['verifyingContract', 'salt']],
        [{chainId: undefined, salt: saltOf(1)}, ['verifyingContract']],
        // Given, but not among the signed fields.
        [{chainId: 1}, ['verifyingContract']],
        [{chainId: 137}, ['verifyingContract']],
      ];
      for (const [domain, declared] of cases) {
        const review = reviewWith(
          type,
          message,
          {verifyingContract: TOKEN, ...domain},
          declared,
        );
        expect(review.level).toBe('danger');
        expect(row(review, 'Signature chain')).toBe('not named');
        expect(review.reasons).toContain(
          'This signature does not name its network, so it can count on another one too.',
        );
      }
    });

    // As the bridged tokens of Polygon do it.
    it.each(KINDS)('reads the network of %s from the salt', (type, message) => {
      const reviewOf = chain =>
        reviewWith(
          type,
          message,
          {verifyingContract: TOKEN, chainId: undefined, salt: saltOf(chain)},
          ['verifyingContract', 'salt'],
        );
      expect(reviewOf(1).level).toBe('warn');
      expect(row(reviewOf(1), 'Signature chain')).toBeUndefined();
      expect(reviewOf(137).level).toBe('danger');
      expect(row(reviewOf(137), 'Signature chain')).toBe('137');
      expect(reviewOf(137).reasons).toContain(
        'This signature is for chain 137, but the site is connected on chain 1.',
      );
    });

    it('does not name a token contract that is not signed', () => {
      for (const [type, message] of [KINDS[0], KINDS[3]]) {
        const review = reviewWith(type, message, {verifyingContract: TOKEN}, [
          'chainId',
        ]);
        expect(review.level).toBe('danger');
        expect(row(review, 'Token')).toBe('contract not named');
        expect(review.reasons.join(' ')).toMatch(/not name the contract/);
      }
    });

    it('says it also for a type without a domain, or no domain at all', () => {
      const data = JSON.parse(typed('Permit', PERMIT));
      delete data.types.EIP712Domain;
      for (const domain of [{chainId: 1, verifyingContract: TOKEN}, null]) {
        const review = reviewEvmTypedData(JSON.stringify({...data, domain}), {
          chainId: 'eip155:1',
        });
        expect(review.level).toBe('danger');
        expect(row(review, 'Signature chain')).toBe('not named');
      }
    });

    it('shows the missing network of a login, without another warning', () => {
      const review = reviewEvmTypedData(
        typed('Login', {contents: 'x'}, {chainId: undefined, name: 'Site'}),
        {chainId: 'eip155:1'},
      );
      expect(row(review, 'Signature chain')).toBe('not named');
      expect(row(review, 'For')).toBe('Site (contract not named)');
      expect(review.reasons).toHaveLength(1);
    });
  });

  it.each([
    ['a hex string', '0x1'],
    ['a decimal string', '1'],
    ['a number', 1],
  ])('accepts a matching domain chain id given as %s', (_l, chainId) => {
    const review = reviewEvmTypedData(
      typed('Login', {contents: 'x'}, {chainId}),
      {chainId: 'eip155:1'},
    );
    // No chain warning; only the "kind not known" one of a Login type.
    expect(review.reasons).toHaveLength(1);
    expect(row(review, 'Signature chain')).toBeUndefined();
    expect(review.reasons.join(' ')).not.toMatch(/chain/);
  });

  it('marks an unlimited EIP-2612 permit as danger with its details', () => {
    const review = reviewEvmTypedData(
      typed(
        'Permit',
        {
          owner: OWNER,
          spender: SPENDER,
          value: MAX_UINT256,
          nonce: 0,
          deadline: DEADLINE,
        },
        {name: 'USD Coin', verifyingContract: TOKEN},
      ),
      {chainId: 'eip155:1'},
    );
    expect(review.level).toBe('danger');
    expect(review.kind).toBe('permit');
    expect(row(review, 'Spender')).toBe(SPENDER);
    expect(row(review, 'Token')).toBe(`USD Coin (${TOKEN})`);
    expect(row(review, 'Amount')).toBe('Unlimited');
    // The deadline only limits when the signature can be used; the
    // allowance itself stays until it is revoked.
    expect(row(review, 'Signature valid until')).toBe('2027-01-01 00:00 UTC');
    expect(review.reasons.join(' ')).toMatch(/until you revoke it/);
  });

  it('ignores an allowed field the Permit schema does not declare', () => {
    const review = reviewEvmTypedData(
      JSON.stringify({
        types: {
          EIP712Domain: DOMAIN,
          Permit: [
            {name: 'owner', type: 'address'},
            {name: 'spender', type: 'address'},
            {name: 'value', type: 'uint256'},
            {name: 'nonce', type: 'uint256'},
            {name: 'deadline', type: 'uint256'},
          ],
        },
        primaryType: 'Permit',
        domain: {chainId: 1, verifyingContract: TOKEN},
        message: {
          owner: OWNER,
          spender: SPENDER,
          value: MAX_UINT256,
          nonce: 0,
          deadline: DEADLINE,
          allowed: false,
        },
      }),
      {chainId: 'eip155:1'},
    );
    expect(review.kind).toBe('permit');
    expect(review.level).toBe('danger');
    expect(row(review, 'Amount')).toBe('Unlimited');
  });

  // A Permit whose type declares only `declared`; the message may carry
  // more, and only the declared fields are signed.
  const PERMIT_BASE = ['owner', 'spender', 'nonce', 'deadline'];
  const reviewPermit = (declared, fields) =>
    reviewEvmTypedData(
      JSON.stringify({
        types: {
          EIP712Domain: DOMAIN,
          Permit: declared.map(name => ({name, type: 'uint256'})),
        },
        primaryType: 'Permit',
        domain: {chainId: 1, verifyingContract: TOKEN},
        message: {
          owner: OWNER,
          spender: SPENDER,
          nonce: 0,
          deadline: DEADLINE,
          ...fields,
        },
      }),
      {chainId: 'eip155:1'},
    );

  it('ignores a value field the Permit schema does not declare', () => {
    const review = reviewPermit([...PERMIT_BASE, 'amount'], {
      amount: MAX_UINT256,
      value: '1000',
    });
    expect(review.level).toBe('danger');
    expect(row(review, 'Amount')).toBe('Unlimited');
  });

  it('reads the amount of a permit whose type names it amount', () => {
    const review = reviewPermit([...PERMIT_BASE, 'amount'], {amount: '250'});
    expect(review.level).toBe('warn');
    expect(row(review, 'Amount')).toBe('250');
  });

  it('treats a permit amount the type does not declare as unreadable', () => {
    const review = reviewPermit(PERMIT_BASE, {value: '1000'});
    expect(review.level).toBe('danger');
    expect(row(review, 'Amount')).toMatch(/could not be read/);
  });

  it('marks a bounded EIP-2612 permit as a warning only', () => {
    const review = reviewEvmTypedData(
      typed(
        'Permit',
        {
          owner: OWNER,
          spender: SPENDER,
          value: '1000000',
          nonce: 0,
          deadline: DEADLINE,
        },
        {verifyingContract: TOKEN},
      ),
      {chainId: 'eip155:1'},
    );
    expect(review.level).toBe('warn');
    expect(row(review, 'Amount')).toBe('1000000');
  });

  it('marks a DAI-style permit with allowed=true as unlimited', () => {
    const review = reviewEvmTypedData(
      typed(
        'Permit',
        {
          holder: OWNER,
          spender: SPENDER,
          nonce: 0,
          expiry: DEADLINE,
          allowed: true,
        },
        {name: 'Dai Stablecoin', verifyingContract: TOKEN},
      ),
      {chainId: 'eip155:1'},
    );
    expect(review.level).toBe('danger');
    expect(row(review, 'Amount')).toBe('Unlimited');
  });

  it('reads a Permit2 PermitSingle (Uniswap) and flags an unlimited amount', () => {
    const review = reviewEvmTypedData(
      typed(
        'PermitSingle',
        {
          details: {
            token: TOKEN,
            amount: MAX_UINT160,
            expiration: DEADLINE,
            nonce: 0,
          },
          spender: SPENDER,
          sigDeadline: DEADLINE,
        },
        {name: 'Permit2', verifyingContract: PERMIT2},
      ),
      {chainId: 'eip155:1'},
    );
    expect(review.level).toBe('danger');
    expect(row(review, 'Spender')).toBe(SPENDER);
    expect(row(review, 'Token')).toBe(TOKEN);
    expect(row(review, 'Amount')).toBe('Unlimited');
  });

  it('reads a Permit2 PermitBatch, one row per token', () => {
    const review = reviewEvmTypedData(
      typed('PermitBatch', {
        details: [
          {token: TOKEN, amount: '5', expiration: DEADLINE, nonce: 0},
          {token: OWNER, amount: '7', expiration: DEADLINE, nonce: 0},
        ],
        spender: SPENDER,
        sigDeadline: DEADLINE,
      }),
      {chainId: 'eip155:1'},
    );
    expect(review.level).toBe('warn');
    expect(row(review, 'Token 1')).toBe(`${TOKEN}: 5`);
    expect(row(review, 'Token 2')).toBe(`${OWNER}: 7`);
  });

  it('shows when each Permit2 allowance and the signature expire', () => {
    const batch = reviewEvmTypedData(
      typed('PermitBatch', {
        details: [
          {token: TOKEN, amount: '5', expiration: DEADLINE, nonce: 0},
          {token: OWNER, amount: '7', expiration: 2 ** 48 - 1, nonce: 0},
          {token: SPENDER, amount: '9', expiration: 0, nonce: 0},
        ],
        spender: SPENDER,
        sigDeadline: DEADLINE,
      }),
      {chainId: 'eip155:1'},
    );
    expect(row(batch, 'Token 1 allowance expires')).toBe(
      '2027-01-01 00:00 UTC',
    );
    expect(row(batch, 'Token 2 allowance expires')).toBe('No expiry');
    // Permit2 stores 0 as the current block's time.
    expect(row(batch, 'Token 3 allowance expires')).toBe(
      'When it is used (same block)',
    );
    expect(row(batch, 'Signature valid until')).toBe('2027-01-01 00:00 UTC');

    const single = reviewEvmTypedData(
      typed('PermitSingle', {
        details: {token: TOKEN, amount: '5', expiration: DEADLINE, nonce: 0},
        spender: SPENDER,
        sigDeadline: DEADLINE,
      }),
      {chainId: 'eip155:1'},
    );
    expect(row(single, 'Allowance expires')).toBe('2027-01-01 00:00 UTC');
    expect(row(single, 'Signature valid until')).toBe('2027-01-01 00:00 UTC');
  });

  it('shows a DAI permit with expiry 0 as having no expiry', () => {
    const review = reviewEvmTypedData(
      typed(
        'Permit',
        {
          holder: OWNER,
          spender: SPENDER,
          nonce: 0,
          expiry: 0,
          allowed: true,
        },
        {name: 'Dai Stablecoin', verifyingContract: TOKEN},
      ),
      {chainId: 'eip155:1'},
    );
    expect(row(review, 'Signature valid until')).toBe('No expiry');
  });

  it('reads a Permit2 PermitTransferFrom (one-time transfer)', () => {
    const review = reviewEvmTypedData(
      typed('PermitTransferFrom', {
        permitted: {token: TOKEN, amount: '42'},
        spender: SPENDER,
        nonce: 1,
        deadline: DEADLINE,
      }),
      {chainId: 'eip155:1'},
    );
    expect(review.level).toBe('warn');
    expect(row(review, 'Amount')).toBe('42');
  });

  // A dApp can send an amount as a JSON number. String(1e60) is "1e+60",
  // which BigInt rejects, but the signer still signs it as 10^60.
  it('marks a permit whose value is a huge JSON number as unlimited', () => {
    const review = reviewEvmTypedData(
      typed(
        'Permit',
        {
          owner: OWNER,
          spender: SPENDER,
          value: 1e60,
          nonce: 0,
          deadline: DEADLINE,
        },
        {verifyingContract: TOKEN},
      ),
      {chainId: 'eip155:1'},
    );
    expect(review.level).toBe('danger');
    expect(row(review, 'Amount')).toBe('Unlimited');
  });

  it('keeps a bounded permit value sent as a JSON number a warning', () => {
    const review = reviewEvmTypedData(
      typed(
        'Permit',
        {
          owner: OWNER,
          spender: SPENDER,
          value: 1000000,
          nonce: 0,
          deadline: DEADLINE,
        },
        {verifyingContract: TOKEN},
      ),
      {chainId: 'eip155:1'},
    );
    expect(review.level).toBe('warn');
    expect(row(review, 'Amount')).toBe('1000000');
  });

  it('marks Permit2 amounts that are huge JSON numbers as unlimited', () => {
    const single = reviewEvmTypedData(
      typed('PermitSingle', {
        details: {token: TOKEN, amount: 1e60, expiration: DEADLINE, nonce: 0},
        spender: SPENDER,
        sigDeadline: DEADLINE,
      }),
      {chainId: 'eip155:1'},
    );
    expect(single.level).toBe('danger');
    expect(row(single, 'Amount')).toBe('Unlimited');

    const transfer = reviewEvmTypedData(
      typed('PermitTransferFrom', {
        permitted: {token: TOKEN, amount: 1e60},
        spender: SPENDER,
        nonce: 1,
        deadline: DEADLINE,
      }),
      {chainId: 'eip155:1'},
    );
    expect(transfer.level).toBe('danger');
    expect(row(transfer, 'Amount')).toBe('Unlimited');
  });

  it('treats an amount that cannot be read as unlimited', () => {
    for (const value of ['lots', '1.5', -1]) {
      const review = reviewEvmTypedData(
        typed(
          'Permit',
          {
            owner: OWNER,
            spender: SPENDER,
            value,
            nonce: 0,
            deadline: DEADLINE,
          },
          {verifyingContract: TOKEN},
        ),
        {chainId: 'eip155:1'},
      );
      expect(review.level).toBe('danger');
      expect(row(review, 'Amount')).toBe(`${value} (could not be read)`);
    }
  });

  it('marks a Seaport order as danger and lists what is paid to the signer', () => {
    const review = reviewEvmTypedData(
      typed(
        'OrderComponents',
        {
          offerer: OWNER,
          offer: [
            {
              itemType: 2,
              token: TOKEN,
              identifierOrCriteria: '7',
              startAmount: '1',
              endAmount: '1',
            },
          ],
          consideration: [
            {
              itemType: 0,
              token: '0x0000000000000000000000000000000000000000',
              identifierOrCriteria: '0',
              startAmount: '1',
              endAmount: '1',
              recipient: OWNER,
            },
            {
              itemType: 0,
              token: '0x0000000000000000000000000000000000000000',
              identifierOrCriteria: '0',
              startAmount: '9',
              endAmount: '9',
              recipient: SPENDER,
            },
          ],
        },
        {name: 'Seaport'},
      ),
      {chainId: 'eip155:1'},
    );
    expect(review.level).toBe('danger');
    expect(review.kind).toBe('order');
    expect(row(review, 'You give')).toBe(`NFT ${TOKEN} #7`);
    expect(row(review, 'Paid to you')).toBe(
      "0.000000000000000001 of the network's coin",
    );
    expect(row(review, 'Paid to others')).toBe(
      `0.000000000000000009 of the network's coin to ${SPENDER}`,
    );
  });

  describe('a Seaport bulk listing', () => {
    const COIN = '0x0000000000000000000000000000000000000000';
    const orderOf = (number, recipient = OWNER) => ({
      offerer: OWNER,
      offer: [
        {
          itemType: 2,
          token: TOKEN,
          identifierOrCriteria: String(number),
          startAmount: '1',
          endAmount: '1',
        },
      ],
      consideration: [
        {
          itemType: 0,
          token: COIN,
          identifierOrCriteria: '0',
          startAmount: '1000000000000000000',
          endAmount: '1000000000000000000',
          recipient,
        },
      ],
      endTime: '1893456000',
    });
    const EMPTY = {offerer: COIN, offer: [], consideration: [], endTime: '0'};
    const ITEM = [
      {name: 'itemType', type: 'uint8'},
      {name: 'token', type: 'address'},
      {name: 'identifierOrCriteria', type: 'uint256'},
      {name: 'startAmount', type: 'uint256'},
      {name: 'endAmount', type: 'uint256'},
    ];
    const bulk = (tree, type = 'OrderComponents[2][2]') =>
      reviewEvmTypedData(
        {
          domain: {name: 'Seaport', chainId: 1},
          primaryType: 'BulkOrder',
          types: {
            BulkOrder: [{name: 'tree', type}],
            OrderComponents: [
              {name: 'offerer', type: 'address'},
              {name: 'offer', type: 'OfferItem[]'},
              {name: 'consideration', type: 'ConsiderationItem[]'},
              {name: 'endTime', type: 'uint256'},
            ],
            OfferItem: ITEM,
            ConsiderationItem: [...ITEM, {name: 'recipient', type: 'address'}],
          },
          message: {tree},
        },
        {chainId: 'eip155:1'},
      );

    it('shows every order of the tree, without its empty places', () => {
      const review = bulk([
        [orderOf(7), orderOf(8, SPENDER)],
        [EMPTY, EMPTY],
      ]);
      expect(review.level).toBe('danger');
      expect(review.kind).toBe('order');
      expect(row(review, 'Order 1: You give')).toBe(`NFT ${TOKEN} #7`);
      expect(row(review, 'Order 1: Paid to you')).toBe(
        "1 of the network's coin",
      );
      expect(row(review, 'Order 2: You give')).toBe(`NFT ${TOKEN} #8`);
      expect(row(review, 'Order 2: Paid to you')).toBe('Nothing');
      expect(row(review, 'Order 2: Paid to others')).toBe(
        `1 of the network's coin to ${SPENDER}`,
      );
      expect(row(review, 'Order 3: You give')).toBeUndefined();
      expect(review.reasons).toHaveLength(2);
      expect(review.reasons[1]).toMatch(/Nothing is paid to this wallet/);
    });

    it('says how many orders are left out', () => {
      const review = bulk(
        Array.from({length: 53}, (_, number) => orderOf(number)),
        'OrderComponents[]',
      );
      expect(row(review, 'Order 50: You give')).toBe(`NFT ${TOKEN} #49`);
      expect(row(review, 'More orders')).toBe('3 more, see the raw data');
      expect(review.reasons.join(' ')).toMatch(/signs 53 orders, and only 50/);
    });

    it('checks also the orders it has no place for', () => {
      const review = bulk(
        Array.from({length: 53}, (_, number) =>
          orderOf(number, number === 52 ? SPENDER : undefined),
        ),
        'OrderComponents[]',
      );
      // The order that pays nothing to this wallet comes first.
      expect(review.rows[1].label).toMatch(/^Order 53: /);
      expect(row(review, 'Order 53: Paid to you')).toBe('Nothing');
      expect(row(review, 'Order 50: You give')).toBeUndefined();
      expect(review.reasons.join(' ')).toMatch(
        /Nothing is paid to this wallet/,
      );
    });

    it('shows the plain fields when the tree holds something else', () => {
      const review = bulk([[orderOf(7)]], 'OfferItem[1][1]');
      expect(row(review, 'Type')).toBe('BulkOrder');
      expect(review.level).toBe('danger');
    });
  });

  it('shows both amounts and the order period when a Seaport price changes over time', () => {
    const review = reviewEvmTypedData(
      typed(
        'OrderComponents',
        {
          offerer: OWNER,
          startTime: 1798761600,
          endTime: 1798848000,
          offer: [
            {itemType: 2, token: TOKEN, startAmount: '1', endAmount: '1'},
          ],
          consideration: [
            {
              itemType: 0,
              token: '0x0000000000000000000000000000000000000000',
              startAmount: '1000',
              endAmount: '1',
              recipient: OWNER,
            },
          ],
        },
        {name: 'Seaport'},
      ),
      {chainId: 'eip155:1'},
    );
    expect(row(review, 'Paid to you')).toBe(
      "0.000000000000001 of the network's coin → 0.000000000000000001 of the network's coin",
    );
    expect(row(review, 'Order period')).toBe(
      '2027-01-01 00:00 UTC to 2027-01-02 00:00 UTC',
    );
  });

  describe('marketplace orders', () => {
    const ZERO = `0x${'0'.repeat(40)}`;
    const rows = (review, label) =>
      review.rows.filter(r => r.label === label).map(r => r.value);
    const item = (itemType, fields) => ({
      itemType,
      token: TOKEN,
      identifierOrCriteria: '0',
      startAmount: '1',
      endAmount: '1',
      ...fields,
    });
    const seaport = (message, walletAddress = OWNER) =>
      reviewEvmTypedData(
        typed(
          'OrderComponents',
          {
            offerer: OWNER,
            startTime: DEADLINE - 86400,
            endTime: DEADLINE,
            ...message,
          },
          {name: 'Seaport'},
        ),
        {chainId: 'eip155:1', walletAddress},
      );

    it('lists every item the wallet gives', () => {
      const review = seaport({
        offer: [
          item(2, {identifierOrCriteria: '7'}),
          item(3, {
            identifierOrCriteria: '9',
            startAmount: '4',
            endAmount: '4',
          }),
          item(1, {startAmount: '5000000', endAmount: '5000000'}),
          item(4),
          item(5, {
            identifierOrCriteria: '12345',
            startAmount: '2',
            endAmount: '2',
          }),
        ],
        consideration: [item(0, {token: ZERO, recipient: OWNER})],
      });
      expect(rows(review, 'You give')).toEqual([
        `NFT ${TOKEN} #7`,
        `4 × NFT ${TOKEN} #9`,
        `5000000 of ${TOKEN}`,
        `Any NFT of ${TOKEN}`,
        `2 × One of a list of NFTs of ${TOKEN}`,
      ]);
      // The screen turns this into the token's name and decimals.
      expect(review.rows.find(r => r.asset)?.asset).toEqual({
        contract: TOKEN,
        amount: '5000000',
      });
      expect(row(review, 'Valid until')).toBe('2027-01-01 00:00 UTC');
    });

    it('says when nothing is paid for what the wallet gives', () => {
      const review = seaport({
        offer: [item(2)],
        consideration: [item(0, {token: ZERO, recipient: SPENDER})],
      });
      expect(row(review, 'Paid to you')).toBe('Nothing');
      expect(review.reasons).toContain(
        'Nothing is paid to this wallet for what it gives.',
      );
    });

    it('goes by the signing wallet, not by the offerer the site names', () => {
      const review = seaport({
        offerer: SPENDER,
        offer: [item(2)],
        consideration: [item(0, {token: ZERO, recipient: SPENDER})],
      });
      expect(row(review, 'Order of')).toBe(SPENDER);
      expect(row(review, 'Paid to you')).toBe('Nothing');
    });

    it('says how many items it leaves out', () => {
      const review = seaport({
        offer: Array(60)
          .fill()
          .map((_, i) => item(2, {identifierOrCriteria: String(i)})),
        consideration: [],
      });
      const shown = rows(review, 'You give').length;
      expect(shown).toBeLessThan(60);
      expect(row(review, 'More fields')).toBe(
        `${60 - shown} more, see the raw data`,
      );
    });

    const blur = (message, walletAddress = OWNER) =>
      reviewEvmTypedData(
        typed(
          'Order',
          {
            trader: OWNER,
            side: 1,
            collection: TOKEN,
            tokenId: '7',
            amount: '1',
            paymentToken: ZERO,
            price: '1500000000000000000',
            expirationTime: DEADLINE,
            fees: [],
            salt: '99',
            extraParams: '0x01',
            ...message,
          },
          {name: 'Blur Exchange'},
        ),
        {chainId: 'eip155:1', walletAddress},
      );

    it('shows price, item and every other field of a Blur order', () => {
      const review = blur({});
      expect(review.level).toBe('danger');
      expect(row(review, 'Order')).toBe('Sell');
      expect(row(review, 'Item')).toBe(`NFT ${TOKEN} #7`);
      expect(row(review, 'Price')).toBe("1.5 of the network's coin");
      expect(row(review, 'Valid until')).toBe('2027-01-01 00:00 UTC');
      expect(review.rows.map(({value}) => value)).toEqual(
        expect.arrayContaining(['99', '0x01']),
      );
      expect(review.reasons.join(' ')).not.toMatch(/goes to somebody else/);
    });

    it('says who gets a large part of the price', () => {
      const review = blur({fees: [{rate: 9500, recipient: SPENDER}]});
      expect(row(review, 'Fee')).toBe(`95 % to ${SPENDER}`);
      expect(review.reasons.join(' ')).toMatch(
        /95 % of the price goes to somebody else/,
      );
      // A usual market fee needs no line of its own.
      expect(
        blur({fees: [{rate: 50, recipient: SPENDER}]}).reasons.join(' '),
      ).not.toMatch(/somebody else/);
      expect(
        blur({fees: [{rate: 'all', recipient: SPENDER}]}).reasons.join(' '),
      ).toMatch(/somebody else/);
    });

    it('says when the order names only a code for its items', () => {
      const review = reviewEvmTypedData(
        typed(
          'Order',
          {
            trader: OWNER,
            collection: TOKEN,
            listingsRoot: `0x${'ab'.repeat(32)}`,
            numberOfListings: '3',
            expirationTime: DEADLINE,
          },
          {name: 'Blur Exchange'},
        ),
        {chainId: 'eip155:1', walletAddress: OWNER},
      );
      expect(row(review, 'Price')).toBe('Not in this request');
      expect(review.rows.map(({value}) => value)).toContain(
        `0x${'ab'.repeat(32)}`,
      );
      expect(review.reasons.join(' ')).toMatch(/only a code/);
    });
  });

  it('reads the permit of an NFT collection as an NFT, not an amount', () => {
    const review = reviewEvmTypedData(
      typed(
        'Permit',
        {spender: SPENDER, tokenId: '4242', nonce: '0', deadline: DEADLINE},
        {verifyingContract: TOKEN},
      ),
      {chainId: 'eip155:1', walletAddress: OWNER},
    );
    expect(review.level).toBe('danger');
    expect(row(review, 'NFT number')).toBe('4242');
    expect(row(review, 'NFT collection')).toContain(TOKEN);
    expect(row(review, 'Amount')).toBeUndefined();
    expect(review.reasons.join(' ')).toMatch(/take NFT number 4242/);
  });

  it.each([
    // The Ethereum Vault Connector: `data` is a call on the account.
    [{signer: OWNER, sender: SPENDER, value: '0', data: '0x12345678'}, 'data'],
    // ERC-7604: an amount of one token number.
    [{spender: SPENDER, tokenId: '12', value: '900000'}, 'value'],
  ])('does not read another Permit as a token approval', (message, name) => {
    const review = reviewEvmTypedData(
      typed('Permit', message, {verifyingContract: TOKEN}),
      {chainId: 'eip155:1'},
    );
    expect(review.kind).toBe('typedData');
    expect(review.level).toBe('danger');
    expect(row(review, name)).toBe(message[name]);
  });

  it('does not name a payee for an old 1inch order without a maker', () => {
    const review = reviewEvmTypedData(
      typed('Order', {
        makerAsset: TOKEN,
        takerAsset: TOKEN,
        takerAssetData: '0x12345678',
      }),
      {chainId: 'eip155:1', walletAddress: OWNER},
    );
    expect(row(review, 'Paid to')).toBeUndefined();
    expect(row(review, 'takerAssetData')).toBe('0x12345678');
  });

  it('shows every field of a permit that names neither amount nor NFT', () => {
    const review = reviewEvmTypedData(
      typed(
        'Permit',
        {spender: SPENDER, everything: 'yes', deadline: DEADLINE},
        {verifyingContract: TOKEN},
      ),
      {chainId: 'eip155:1', walletAddress: OWNER},
    );
    expect(review.level).toBe('danger');
    expect(row(review, 'spender')).toBe(SPENDER);
    expect(row(review, 'everything')).toBe('yes');
  });

  it('blocks input it cannot read, without throwing', () => {
    for (const input of ['{not json', undefined, null, 7, '"text"', '{}']) {
      const review = reviewEvmTypedData(input, {chainId: 'eip155:1'});
      expect(review.level).toBe('danger');
      expect(review.blocked).toBe(true);
      expect(review.rows).toEqual([]);
    }
  });

  // The signer reads the param through the same parser, so a param wrapped
  // in a list is refused by both instead of being read by only one of them.
  it('blocks a permit wrapped in a list instead of leaving it unreviewed', () => {
    const permit = typed(
      'Permit',
      {owner: OWNER, spender: SPENDER, value: MAX_UINT256, deadline: DEADLINE},
      {name: 'Token', verifyingContract: TOKEN},
    );
    expect(reviewEvmTypedData(permit, {chainId: 'eip155:1'}).level).toBe(
      'danger',
    );
    for (const wrapped of [[permit], [[permit]], [JSON.parse(permit)]]) {
      const review = reviewEvmTypedData(wrapped, {chainId: 'eip155:1'});
      expect(review.blocked).toBe(true);
      expect(review.level).toBe('danger');
      expect(parseEvmTypedDataParam(wrapped)).toBeNull();
    }
  });

  it('reads a permit sent as an object exactly like the same JSON text', () => {
    const permit = typed(
      'Permit',
      {owner: OWNER, spender: SPENDER, value: MAX_UINT256, deadline: DEADLINE},
      {name: 'Token', verifyingContract: TOKEN},
    );
    expect(
      reviewEvmTypedData(JSON.parse(permit), {chainId: 'eip155:1'}),
    ).toEqual(reviewEvmTypedData(permit, {chainId: 'eip155:1'}));
  });

  it('shows the values of the older list format as a warning', () => {
    const legacy = JSON.stringify([
      {type: 'string', name: 'Message', value: 'Hi, Alice!'},
      {type: 'uint32', name: 'A number', value: 1337},
    ]);
    const review = reviewEvmTypedData(legacy, {chainId: 'eip155:1'});
    expect(review.level).toBe('warn');
    expect(row(review, 'Message')).toBe('Hi, Alice!');
    expect(row(review, 'A number')).toBe('1337');
    expect(parseEvmTypedDataParam(legacy).version).toBe('V1');
    // The list itself as the param, or a list of other things, is not read.
    expect(parseEvmTypedDataParam(JSON.parse(legacy))).toBeNull();
    for (const [type, value] of [
      ['bool', 'false'],
      ['uint256', '0b1'],
      ['string', [72, 105]],
    ]) {
      const item = {type, name: 'x', value};
      expect(parseEvmTypedDataParam(JSON.stringify([item]))).toBeNull();
    }
    // The signers read V1 bytes without 0x as plain text.
    const bytes = value => JSON.stringify([{type: 'bytes', name: 'x', value}]);
    expect(parseEvmTypedDataParam(bytes('hello')).version).toBe('V1');
    ['0x123', '0xzz', [9, 94], 5].forEach(value =>
      expect(parseEvmTypedDataParam(bytes(value))).toBeNull(),
    );
    expect(parseEvmTypedDataParam('[]')).toBeNull();
    expect(parseEvmTypedDataParam('["a"]')).toBeNull();
  });

  it('reads an ERC-3009 transfer authorization like a one-time transfer', () => {
    const message = {
      from: OWNER,
      to: SPENDER,
      value: '5000000',
      validAfter: 0,
      validBefore: DEADLINE,
      nonce: `0x${'ab'.repeat(32)}`,
    };
    const bounded = reviewEvmTypedData(
      typed('TransferWithAuthorization', message, {
        name: 'USD Coin',
        verifyingContract: TOKEN,
      }),
      {chainId: 'eip155:1'},
    );
    expect(bounded.kind).toBe('permitTransfer');
    expect(bounded.level).toBe('warn');
    expect(row(bounded, 'To')).toBe(SPENDER);
    expect(row(bounded, 'Amount')).toBe('5000000');
    expect(row(bounded, 'Token')).toBe(`USD Coin (${TOKEN})`);
    expect(row(bounded, 'Signature valid until')).toBe('2027-01-01 00:00 UTC');

    const unlimited = reviewEvmTypedData(
      typed('ReceiveWithAuthorization', {...message, value: MAX_UINT256}),
      {chainId: 'eip155:1'},
    );
    expect(unlimited.level).toBe('danger');
    expect(row(unlimited, 'Amount')).toBe('Unlimited');
  });

  // Payloads with real nested types: only what each struct declares is read.
  const PERMIT_DETAILS = ['token', 'amount', 'expiration', 'nonce'];
  const reviewPermit2 = (primaryType, detailsType, detailFields, details) =>
    reviewEvmTypedData(
      JSON.stringify({
        types: {
          EIP712Domain: DOMAIN,
          [primaryType]: [
            {name: 'details', type: detailsType},
            {name: 'spender', type: 'address'},
            {name: 'sigDeadline', type: 'uint256'},
          ],
          PermitDetails: detailFields.map(name => ({name, type: 'uint160'})),
        },
        primaryType,
        domain: {chainId: 1, name: 'Permit2', verifyingContract: PERMIT2},
        message: {details, spender: SPENDER, sigDeadline: DEADLINE},
      }),
      {chainId: 'eip155:1'},
    );
  const detail = amount => ({
    token: TOKEN,
    amount,
    expiration: DEADLINE,
    nonce: 0,
  });

  it('reads nested Permit2 fields their struct type declares', () => {
    const single = reviewPermit2(
      'PermitSingle',
      'PermitDetails',
      PERMIT_DETAILS,
      detail('5'),
    );
    expect(single.level).toBe('warn');
    expect(row(single, 'Amount')).toBe('5');
    const batch = reviewPermit2(
      'PermitBatch',
      'PermitDetails[]',
      PERMIT_DETAILS,
      [detail('5'), detail('7')],
    );
    expect(batch.level).toBe('warn');
    expect(row(batch, 'Token 2')).toBe(`${TOKEN}: 7`);
  });

  it('ignores a nested amount its struct type does not declare', () => {
    const declared = PERMIT_DETAILS.filter(name => name !== 'amount');
    const single = reviewPermit2(
      'PermitSingle',
      'PermitDetails',
      declared,
      detail('5'),
    );
    expect(single.level).toBe('danger');
    expect(row(single, 'Amount')).toMatch(/could not be read/);
    const batch = reviewPermit2('PermitBatch', 'PermitDetails[]', declared, [
      detail('5'),
    ]);
    expect(batch.level).toBe('danger');
    expect(row(batch, 'Token 1')).toMatch(/could not be read/);
  });

  it('treats a declared field named __proto__ as a plain field', () => {
    // Raw JSON: an object literal would set the prototype instead.
    const review = reviewEvmTypedData(
      `{"types":{"EIP712Domain":${JSON.stringify(
        DOMAIN,
      )},"Permit":[{"name":"spender","type":"address"},{"name":"__proto__","type":"Meta"}],"Meta":[{"name":"nonce","type":"uint256"}]},"primaryType":"Permit","domain":{"chainId":1,"verifyingContract":"${TOKEN}"},"message":{"spender":"${SPENDER}","__proto__":{"nonce":0,"amount":"1","value":"1"}}}`,
      {chainId: 'eip155:1'},
    );
    expect(review.level).toBe('danger');
    expect(row(review, '__proto__.nonce')).toBe('0');
    expect(row(review, '__proto__.value')).toBeUndefined();
  });

  it('never throws when a permit message is not an object', () => {
    for (const message of ['x', 7, true]) {
      expect(() =>
        reviewEvmTypedData(typed('Permit', message), {chainId: 'eip155:1'}),
      ).not.toThrow();
    }
  });
});

// Only spellings that the review and both signers read the same are signed.
describe('types and values the signers read differently', () => {
  const UINT = name => ({name, type: 'uint256'});
  const ADDRESS = name => ({name, type: 'address'});
  const permit = (message, domain) =>
    JSON.stringify({
      types: {
        EIP712Domain: [UINT('chainId'), ADDRESS('verifyingContract')],
        Permit: [
          ADDRESS('owner'),
          ADDRESS('spender'),
          UINT('value'),
          UINT('nonce'),
          UINT('deadline'),
        ],
      },
      primaryType: 'Permit',
      domain: {chainId: 1, verifyingContract: TOKEN, ...domain},
      message: {
        owner: OWNER,
        spender: SPENDER,
        value: '5',
        nonce: 0,
        deadline: DEADLINE,
        ...message,
      },
    });
  const permit2 = amount =>
    JSON.stringify({
      types: {
        EIP712Domain: [UINT('chainId')],
        PermitBatch: [
          {name: 'details', type: 'PermitDetails[]'},
          ADDRESS('spender'),
        ],
        PermitDetails: [
          ADDRESS('token'),
          {name: 'amount', type: 'uint160'},
          {name: 'expiration', type: 'uint48'},
        ],
      },
      primaryType: 'PermitBatch',
      domain: {chainId: 1},
      message: {
        details: [{token: TOKEN, amount, expiration: DEADLINE}],
        spender: SPENDER,
      },
    });
  const ODD = [
    `0b${'0'.repeat(74)}1`,
    '0o71',
    '0X10',
    '12h',
    ' 12',
    '1e3',
    '+5',
    '0x',
    '',
    1.5,
    true,
    ['5'],
  ];

  it.each(ODD)('refuses a permit amount written as %j', value => {
    expect(parseEvmTypedDataParam(permit({value}))).toBeNull();
    const review = reviewEvmTypedData(permit({value}), {chainId: 'eip155:1'});
    expect(review.level).toBe('danger');
    expect(review.blocked).toBe(true);
  });

  it.each(ODD)('refuses a domain chain written as %j', chainId => {
    expect(parseEvmTypedDataParam(permit({}, {chainId}))).toBeNull();
  });

  const request = (types, message, domain) => ({
    types: {
      EIP712Domain: [UINT('chainId'), ADDRESS('verifyingContract')],
      ...types,
    },
    primaryType: Object.keys(types)[0],
    domain: {chainId: 1, verifyingContract: TOKEN, ...domain},
    message,
  });
  const BYTES = {name: 'data', type: 'bytes'};
  const BOOL = {name: 'approved', type: 'bool'};
  const SALT = {name: 'salt', type: 'bytes32'};
  const NOTE = {name: 'note', type: 'string'};

  // The signers would sign these fields, and the screen cannot show them.
  it('refuses a field whose name or type is not plain text', () => {
    for (const field of [
      {name: ['receiver'], type: 'address'},
      {name: 'receiver', type: ['address']},
      {name: 'receiver'},
      null,
      // Spells out further fields and structs of the real contract.
      {name: 'receiver,uint256 amount', type: 'address'},
      {name: 'receiver)Item(uint256 amount', type: 'address'},
    ]) {
      const order = request(
        {Order: [ADDRESS('sellToken'), field]},
        {sellToken: TOKEN, receiver: SPENDER},
      );
      expect(parseEvmTypedDataParam(order)).toBeNull();
    }
  });

  it.each([
    'Order[2]',
    'address',
    'uint256',
    'bytes32',
    'Order ',
    'Order,Item',
    'Order(',
  ])('refuses a struct named %j', name => {
    const order = request(
      {Order: [UINT('id')], [name]: [UINT('id')]},
      {id: '1'},
    );
    expect(parseEvmTypedDataParam(order)).toBeNull();
  });

  it('refuses a type that is not declared or not written plainly', () => {
    for (const type of [
      'Item',
      'address[ ]',
      'address payable',
      'uint256 ',
      'constructor',
    ]) {
      const order = request({Order: [{name: 'x', type}]}, {x: [SPENDER]});
      expect(parseEvmTypedDataParam(order)).toBeNull();
    }
  });

  it('refuses types hidden under __proto__', () => {
    const raw = permit2('0b1').replace(
      /"PermitDetails":(\[[^\]]*\])/,
      '"__proto__":{"PermitDetails":$1}',
    );
    expect(raw).toContain('__proto__');
    expect(parseEvmTypedDataParam(raw)).toBeNull();
  });

  it.each(['false', '0', '', 'TRUE', 2, []])(
    'refuses a yes or no written as %j',
    approved => {
      const order = request({Order: [BOOL]}, {approved});
      expect(parseEvmTypedDataParam(order)).toBeNull();
    },
  );

  it.each(['0x123', '0X1234', '0x12zz', 'hello', [9, 94], 5])(
    'refuses bytes written as %j',
    data => {
      const order = request({Order: [BYTES]}, {data});
      expect(parseEvmTypedDataParam(order)).toBeNull();
    },
  );

  it.each([`0x${'0'.repeat(61)}89`, `0x${'00'.repeat(33)}`, 137, [137]])(
    'refuses a bytes32 written as %j',
    salt => {
      const order = request({Order: [SALT]}, {salt});
      expect(parseEvmTypedDataParam(order)).toBeNull();
    },
  );

  it.each([959459376, true, [48, 120], {x: 1}])(
    'refuses a text written as %j',
    note => {
      const order = request({Order: [NOTE]}, {note});
      expect(parseEvmTypedDataParam(order)).toBeNull();
    },
  );

  it('answers at once for a very long type', () => {
    const type = `uint8${'[1]'.repeat(40000)}x`;
    const started = Date.now();
    const order = request({Order: [{name: 'x', type}]}, {});
    expect(parseEvmTypedDataParam(order)).toBeNull();
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('still reads what real sites send', () => {
    for (const order of [
      request({'HyperliquidTransaction:UsdSend': [UINT('time')]}, {time: 1}),
      request({Order: [BOOL]}, {approved: false}),
      request({Order: [BOOL]}, {approved: 1}),
      request({Order: [BYTES]}, {data: '0x'}),
      request({Order: [BYTES]}, {data: '0x1234'}),
      request({Order: [BYTES]}, {data: ''}),
      request({Order: [SALT]}, {salt: '0x12'}),
      request({Order: [SALT]}, {salt: `0x${'12'.repeat(32)}`}),
      request({Order: [NOTE]}, {note: ''}),
      request(
        {
          Order: [{name: 'items', type: 'Item[][2]'}],
          Item: [ADDRESS('token')],
        },
        {items: [[{token: TOKEN}], []]},
      ),
      request({Order: [UINT('id')]}, {id: 1}, {verifyingContract: 'cosmos'}),
      request({Order: [UINT('id')]}, {id: 1}, {verifyingContract: ''}),
    ]) {
      expect(parseEvmTypedDataParam(order)).not.toBeNull();
    }
  });

  it('refuses one inside a list of structs', () => {
    expect(parseEvmTypedDataParam(permit2('0b1'))).toBeNull();
    expect(parseEvmTypedDataParam(permit2('1'))).not.toBeNull();
  });

  it.each(['5', '0x5', '0xfF', '007', 5, 1e60, '-5'])(
    'still reads an integer written as %j',
    value => {
      expect(parseEvmTypedDataParam(permit({value}))).not.toBeNull();
    },
  );

  // The signers turn such text into an address of their own: blanks before the
  // shown address can spell another one.
  const ODD_ADDRESSES = [
    `${'\u2003'.repeat(63)}${SPENDER}`,
    ` ${SPENDER}`,
    `${SPENDER} `,
    SPENDER.slice(2),
    `0x${'0'.repeat(40)}${SPENDER.slice(2)}`,
    SPENDER.slice(0, -1),
    `0x${'Z'.repeat(40)}`,
    '',
    5,
    [SPENDER],
  ];

  it.each(ODD_ADDRESSES)('refuses a spender written as %j', spender => {
    expect(parseEvmTypedDataParam(permit({spender}))).toBeNull();
    const review = reviewEvmTypedData(permit({spender}), {chainId: 'eip155:1'});
    expect(review.blocked).toBe(true);
  });

  it('refuses such an address in the domain and in a list', () => {
    const [verifyingContract] = ODD_ADDRESSES;
    expect(parseEvmTypedDataParam(permit({}, {verifyingContract}))).toBeNull();
    expect(
      parseEvmTypedDataParam({
        types: {EIP712Domain: [], List: [{name: 'to', type: 'address[]'}]},
        primaryType: 'List',
        domain: {},
        message: {to: [SPENDER, verifyingContract]},
      }),
    ).toBeNull();
  });

  it('leaves text fields and missing values alone', () => {
    const data = {
      types: {
        EIP712Domain: DOMAIN,
        Login: [{name: 'note', type: 'string'}, UINT('id')],
      },
      primaryType: 'Login',
      domain: {},
      message: {note: '0b1 12h'},
    };
    expect(parseEvmTypedDataParam(data)).not.toBeNull();
  });
});
