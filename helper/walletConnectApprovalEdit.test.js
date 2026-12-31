/**
 * Editing the amount of a WalletConnect approval (EVM approve, EIP-2612
 * Permit, Permit2 PermitSingle, Tron TRC-20 approve): which requests can be
 * edited, and that an edit changes the amount and nothing else.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/walletConnectApprovalEdit.test.js
 */
import {ethers} from 'ethers';
import {toTronAddress} from 'dok-wallet-blockchain-networks/helper/tronTxReview';
import {
  UINT160_MAX,
  UINT256_MAX,
  cleanApprovalAmountText,
  describeApprovalAmount,
  findEditableApproval,
  formatApprovalAmount,
  parseApprovalAmount,
  validateWalletConnectApprovalAmount,
  withApprovalAmount,
  isSameReviewedRequest,
} from 'dok-wallet-blockchain-networks/helper/walletConnectApprovalEdit';

const FROM = '0x2222222222222222222222222222222222222222';
const TOKEN = '0xdAC17F958D2ee523a2206206994597C13D831ec7';
const SPENDER = '0x000000000022D473030F116dDEE9F6B43aC78BA3';
const erc20 = new ethers.Interface([
  'function approve(address spender, uint256 amount)',
  'function transfer(address to, uint256 amount)',
]);
const approveData = (spender, amount) =>
  erc20.encodeFunctionData('approve', [spender, amount]);

const evmTx = (data = approveData(SPENDER, ethers.MaxUint256)) => ({
  from: FROM,
  to: TOKEN,
  data,
  value: '0x0',
  gasLimit: '0xea60',
  gasPrice: '0x1',
  chainId: '0x1',
});
const evmRequest = (tx = evmTx(), method = 'eth_sendTransaction') => ({
  method,
  tx,
});

const PERMIT = {
  types: {
    EIP712Domain: [
      {name: 'name', type: 'string'},
      {name: 'version', type: 'string'},
      {name: 'chainId', type: 'uint256'},
      {name: 'verifyingContract', type: 'address'},
    ],
    Permit: [
      {name: 'owner', type: 'address'},
      {name: 'spender', type: 'address'},
      {name: 'value', type: 'uint256'},
      {name: 'nonce', type: 'uint256'},
      {name: 'deadline', type: 'uint256'},
    ],
  },
  primaryType: 'Permit',
  domain: {
    name: 'USD Coin',
    version: '2',
    chainId: 1,
    verifyingContract: TOKEN,
  },
  message: {
    owner: FROM,
    spender: SPENDER,
    value: UINT256_MAX.toString(),
    nonce: 0,
    deadline: 1900000000,
  },
};

const PERMIT_SINGLE = {
  types: {
    EIP712Domain: [
      {name: 'name', type: 'string'},
      {name: 'chainId', type: 'uint256'},
      {name: 'verifyingContract', type: 'address'},
    ],
    PermitSingle: [
      {name: 'details', type: 'PermitDetails'},
      {name: 'spender', type: 'address'},
      {name: 'sigDeadline', type: 'uint256'},
    ],
    PermitDetails: [
      {name: 'token', type: 'address'},
      {name: 'amount', type: 'uint160'},
      {name: 'expiration', type: 'uint48'},
      {name: 'nonce', type: 'uint48'},
    ],
  },
  primaryType: 'PermitSingle',
  domain: {name: 'Permit2', chainId: 1, verifyingContract: SPENDER},
  message: {
    details: {
      token: TOKEN,
      amount: UINT160_MAX.toString(),
      expiration: 1900000000,
      nonce: 3,
    },
    spender: '0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD',
    sigDeadline: 1900000000,
  },
};

const typedRequest = (signTypeData, method = 'eth_signTypedData_v4') => ({
  method,
  signTypeData,
});

const TRON_TOKEN = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const TRON_TOKEN_HEX = '41a614f803b6fd780986a42c78ec9c7f77e6ded13c';
const TRON_SPENDER_WORD =
  '000000000000000000000000ad0d8b54b3b8a1b6c3f3d0b9e0e7c0f1a2b3c4d5';
const TRON_SPENDER = '41ad0d8b54b3b8a1b6c3f3d0b9e0e7c0f1a2b3c4d5';
const word = amount => amount.toString(16).padStart(64, '0');
const tronTx = (data = `095ea7b3${TRON_SPENDER_WORD}${word(UINT256_MAX)}`) => ({
  visible: false,
  txID: 'ab'.repeat(32),
  raw_data_hex: '0a02',
  raw_data: {
    contract: [
      {
        type: 'TriggerSmartContract',
        parameter: {
          type_url: 'type.googleapis.com/protocol.TriggerSmartContract',
          value: {
            owner_address: '41ad0d8b54b3b8a1b6c3f3d0b9e0e7c0f1a2b3c4d6',
            contract_address: TRON_TOKEN_HEX,
            data,
          },
        },
      },
    ],
    ref_block_bytes: '1234',
    ref_block_hash: '0123456789abcdef',
    expiration: 1900000000000,
    fee_limit: 100000000,
    timestamp: 1899999940000,
  },
});
const tronRequest = (tx = tronTx(), method = 'tron_signTransaction') => ({
  method,
  tronTx: tx,
});

describe('findEditableApproval', () => {
  it('finds an EVM approve: token, spender, amount and the uint256 bound', () => {
    expect(findEditableApproval(evmRequest())).toEqual({
      kind: 'evmApprove',
      token: TOKEN,
      spender: SPENDER,
      amount: UINT256_MAX,
      max: UINT256_MAX,
    });
    expect(
      findEditableApproval(evmRequest(evmTx(), 'eth_signTransaction'))?.kind,
    ).toBe('evmApprove');
  });

  it.each([
    ['a revoke (amount 0)', evmTx(approveData(SPENDER, 0n))],
    ['extra bytes after the arguments', evmTx(`${approveData(SPENDER, 5n)}00`)],
    [
      'a spender word with high bits set',
      evmTx(`0x095ea7b3${'f'.repeat(24)}${SPENDER.slice(2)}${word(5n)}`),
    ],
    ['a transfer', evmTx(erc20.encodeFunctionData('transfer', [SPENDER, 5n]))],
    ['a contract creation', {...evmTx(), to: null}],
    ['no data', {...evmTx(), data: '0x'}],
  ])('does not offer an edit for %s', (_, tx) => {
    expect(findEditableApproval(evmRequest(tx))).toBeNull();
  });

  it('does not offer an edit for a call inside a batch', () => {
    expect(findEditableApproval(evmRequest(evmTx(), 'wallet_sendCalls'))).toBe(
      null,
    );
  });

  it('finds an EIP-2612 Permit, as an object or a JSON string', () => {
    const expected = {
      kind: 'permit',
      token: TOKEN,
      spender: SPENDER,
      amount: UINT256_MAX,
      max: UINT256_MAX,
    };
    expect(findEditableApproval(typedRequest(PERMIT))).toEqual(expected);
    expect(
      findEditableApproval(
        typedRequest(JSON.stringify(PERMIT), 'eth_signTypedData_v3'),
      ),
    ).toEqual(expected);
  });

  it('offers no edit for a Permit whose token contract is not signed', () => {
    const {types} = PERMIT;
    const signTypeData = {
      ...PERMIT,
      types: {
        ...types,
        EIP712Domain: types.EIP712Domain.filter(
          ({name}) => name !== 'verifyingContract',
        ),
      },
    };
    expect(
      findEditableApproval({method: 'eth_signTypedData_v4', signTypeData}),
    ).toBeNull();
  });

  it('finds a Permit2 PermitSingle with the uint160 bound', () => {
    expect(findEditableApproval(typedRequest(PERMIT_SINGLE))).toEqual({
      kind: 'permit2',
      token: TOKEN,
      spender: PERMIT_SINGLE.message.spender,
      amount: UINT160_MAX,
      max: UINT160_MAX,
    });
  });

  it.each([
    [
      'a DAI permit (allowed, no amount)',
      {
        ...PERMIT,
        types: {
          ...PERMIT.types,
          Permit: [
            {name: 'holder', type: 'address'},
            {name: 'spender', type: 'address'},
            {name: 'nonce', type: 'uint256'},
            {name: 'expiry', type: 'uint256'},
            {name: 'allowed', type: 'bool'},
          ],
        },
        message: {
          holder: FROM,
          spender: SPENDER,
          nonce: 0,
          expiry: 0,
          allowed: true,
        },
      },
    ],
    [
      'a Permit whose value is not declared uint256',
      {
        ...PERMIT,
        types: {
          ...PERMIT.types,
          Permit: PERMIT.types.Permit.map(field =>
            field.name === 'value' ? {...field, type: 'uint128'} : field,
          ),
        },
      },
    ],
    ['a Permit for 0', {...PERMIT, message: {...PERMIT.message, value: '0'}}],
    [
      'a Permit whose amount is a number too large to read exactly',
      {...PERMIT, message: {...PERMIT.message, value: 1e30}},
    ],
    [
      'a Permit2 PermitBatch (several tokens)',
      {
        ...PERMIT_SINGLE,
        primaryType: 'PermitBatch',
        types: {
          ...PERMIT_SINGLE.types,
          PermitBatch: [
            {name: 'details', type: 'PermitDetails[]'},
            {name: 'spender', type: 'address'},
            {name: 'sigDeadline', type: 'uint256'},
          ],
        },
        message: {
          ...PERMIT_SINGLE.message,
          details: [PERMIT_SINGLE.message.details],
        },
      },
    ],
    [
      'a Permit2 transfer permit',
      {...PERMIT_SINGLE, primaryType: 'PermitTransferFrom'},
    ],
  ])('does not offer an edit for %s', (_, data) => {
    expect(findEditableApproval(typedRequest(data))).toBeNull();
  });

  it('finds a Tron TRC-20 approve with base58 addresses', () => {
    expect(findEditableApproval(tronRequest())).toEqual({
      kind: 'tronApprove',
      token: TRON_TOKEN,
      spender: toTronAddress(TRON_SPENDER),
      amount: UINT256_MAX,
      max: UINT256_MAX,
    });
    expect(toTronAddress(TRON_SPENDER)).toMatch(/^T[1-9A-HJ-NP-Za-km-z]{33}$/);
    expect(
      findEditableApproval(tronRequest(tronTx(), 'tron_sendTransaction'))?.kind,
    ).toBe('tronApprove');
  });

  it.each([
    ['a signed transaction', {...tronTx(), signature: ['00']}],
    [
      'two contracts',
      {
        ...tronTx(),
        raw_data: {
          ...tronTx().raw_data,
          contract: [
            tronTx().raw_data.contract[0],
            tronTx().raw_data.contract[0],
          ],
        },
      },
    ],
    ['a transfer call', tronTx(`a9059cbb${TRON_SPENDER_WORD}${word(5n)}`)],
    ['a revoke', tronTx(`095ea7b3${TRON_SPENDER_WORD}${word(0n)}`)],
    ['no raw_data_hex', {...tronTx(), raw_data_hex: undefined}],
  ])('does not offer a Tron edit for %s', (_, tx) => {
    expect(findEditableApproval(tronRequest(tx))).toBeNull();
  });

  it('never throws on junk', () => {
    expect(findEditableApproval(undefined)).toBeNull();
    expect(findEditableApproval({method: 'eth_sendTransaction'})).toBeNull();
    expect(
      findEditableApproval(typedRequest('{not json', 'eth_signTypedData_v4')),
    ).toBeNull();
    expect(
      findEditableApproval({method: 'tron_signTransaction', tronTx: 5}),
    ).toBeNull();
  });
});

describe('withApprovalAmount', () => {
  it('re-encodes an EVM approve with the same spender; the rest of the tx is kept', () => {
    const tx = evmTx();
    const edited = withApprovalAmount(evmRequest(tx), 5000000n);
    expect(edited).toEqual({...tx, data: approveData(SPENDER, 5000000n)});
    expect(tx.data).toBe(approveData(SPENDER, ethers.MaxUint256));
  });

  it('changes only message.value of a Permit object, without touching the original', () => {
    const edited = withApprovalAmount(typedRequest(PERMIT), 7n);
    expect(edited).toEqual({
      ...PERMIT,
      message: {...PERMIT.message, value: '7'},
    });
    expect(PERMIT.message.value).toBe(UINT256_MAX.toString());
  });

  it('returns a JSON string for a Permit given as a string', () => {
    const edited = withApprovalAmount(typedRequest(JSON.stringify(PERMIT)), 7n);
    expect(typeof edited).toBe('string');
    expect(JSON.parse(edited).message.value).toBe('7');
  });

  it('changes only details.amount of a PermitSingle', () => {
    const edited = withApprovalAmount(typedRequest(PERMIT_SINGLE), 9n);
    expect(edited.message.details).toEqual({
      ...PERMIT_SINGLE.message.details,
      amount: '9',
    });
    expect(edited.message.spender).toBe(PERMIT_SINGLE.message.spender);
  });

  it('changes only the amount word of a Tron approve', () => {
    const tx = tronTx();
    const edited = withApprovalAmount(tronRequest(tx), 5000000n);
    const value = edited.raw_data.contract[0].parameter.value;
    expect(value.data).toBe(`095ea7b3${TRON_SPENDER_WORD}${word(5000000n)}`);
    expect({
      ...edited.raw_data,
      contract: [],
    }).toEqual({...tx.raw_data, contract: []});
    expect(value.contract_address).toBe(TRON_TOKEN_HEX);
    expect(tx.raw_data.contract[0].parameter.value.data).toContain(
      word(UINT256_MAX),
    );
  });

  it.each([
    ['0', evmRequest(), 0n],
    ['above uint256', evmRequest(), UINT256_MAX + 1n],
    [
      'above uint160 for Permit2',
      typedRequest(PERMIT_SINGLE),
      UINT160_MAX + 1n,
    ],
    ['not a bigint', evmRequest(), '5'],
  ])('refuses the amount %s', (_, request, amount) => {
    expect(() => withApprovalAmount(request, amount)).toThrow(
      expect.objectContaining({field: 'amount'}),
    );
  });

  it('refuses a request that cannot be edited', () => {
    expect(() =>
      withApprovalAmount(evmRequest(evmTx(approveData(SPENDER, 0n))), 5n),
    ).toThrow(expect.objectContaining({field: 'request'}));
  });

  it('keeps Tron addresses as the dApp wrote them', () => {
    const edited = withApprovalAmount(tronRequest(), 1n);
    expect(edited.raw_data.contract[0].parameter.value.owner_address).toBe(
      tronTx().raw_data.contract[0].parameter.value.owner_address,
    );
  });
});

describe('parseApprovalAmount', () => {
  it.each([
    ['5', 6, 5000000n],
    [' 0.5 ', 6, 500000n],
    ['.5', 6, 500000n],
    ['5.', 6, 5000000n],
    ['12', 0, 12n],
    ['0.000001', 6, 1n],
  ])('reads %p with %p decimals', (text, decimals, expected) => {
    expect(parseApprovalAmount(text, decimals, UINT256_MAX)).toBe(expected);
  });

  it.each([
    ['', 6, 'empty'],
    ['   ', 6, 'empty'],
    ['abc', 6, 'invalid'],
    ['1e5', 6, 'invalid'],
    ['-1', 6, 'invalid'],
    ['1,000', 6, 'invalid'],
    ['.', 6, 'invalid'],
    ['0.0000001', 6, 'decimals'],
    ['1.5', 0, 'decimals'],
    ['0', 6, 'zero'],
    ['0.000', 6, 'zero'],
  ])('refuses %p with %p decimals (%s)', (text, decimals, field) => {
    expect(() => parseApprovalAmount(text, decimals, UINT256_MAX)).toThrow(
      expect.objectContaining({field}),
    );
  });

  it('refuses an amount above the bound, with a message', () => {
    let error;
    try {
      parseApprovalAmount(
        '1461501637330902918203684832716283019655932542976',
        0,
        UINT160_MAX,
      );
    } catch (e) {
      error = e;
    }
    expect(error).toEqual(
      expect.objectContaining({field: 'max', message: expect.any(String)}),
    );
  });

  it('says how many decimal places the token has', () => {
    expect(() => parseApprovalAmount('1.5', 0, UINT256_MAX)).toThrow(
      'This token has no decimal places.',
    );
    expect(() => parseApprovalAmount('1.1234567', 6, UINT256_MAX)).toThrow(
      'This token has at most 6 decimal places.',
    );
  });
});

describe('formatApprovalAmount', () => {
  it.each([
    [5000000n, 6, '5'],
    [1500000n, 6, '1.5'],
    [1n, 6, '0.000001'],
    [12n, 0, '12'],
  ])('formats %p with %p decimals as %p', (amount, decimals, expected) => {
    expect(formatApprovalAmount(amount, decimals)).toBe(expected);
  });
});

describe('validateWalletConnectApprovalAmount', () => {
  it('reads a decimal integer string', () => {
    expect(validateWalletConnectApprovalAmount('5000000')).toBe(5000000n);
  });

  it.each([
    ['a number', 5000000],
    ['hex', '0x10'],
    ['a negative', '-1'],
    ['empty', ''],
    ['zero', '0'],
    ['a fraction', '1.5'],
    ['too long', '1'.repeat(79)],
    ['above uint256', (UINT256_MAX + 1n).toString()],
    ['null', null],
  ])('refuses %s', (_, value) => {
    expect(() => validateWalletConnectApprovalAmount(value)).toThrow(
      expect.objectContaining({field: 'amount'}),
    );
  });
});

describe('describeApprovalAmount', () => {
  const usdt = {decimals: 6, symbol: 'USDT'};
  it.each([
    [2500000n, usdt, '2.5 USDT'],
    [2500000n, {decimals: 6, symbol: ''}, '2.5'],
    [2n ** 128n, usdt, 'Unlimited'],
    [UINT160_MAX, usdt, 'Unlimited'],
    [UINT256_MAX, usdt, 'Unlimited'],
  ])('describes %p as %p', (amount, token, expected) => {
    expect(describeApprovalAmount(amount, token)).toBe(expected);
  });
});

describe('cleanApprovalAmountText', () => {
  it.each([
    ['1,5', '1.5'],
    ['a 2b', '2'],
    ['1.2.3', '1.23'],
    ['.5', '.5'],
    ['', ''],
    [undefined, ''],
  ])('cleans %p to %p', (text, expected) => {
    expect(cleanApprovalAmountText(text)).toBe(expected);
  });
});

// The signing code edits its own stored copy of the request; it does so only
// when that copy is the one the user reviewed.
describe('isSameReviewedRequest', () => {
  const typed = {
    types: {
      EIP712Domain: [{name: 'verifyingContract', type: 'address'}],
      Permit: [
        {name: 'spender', type: 'address'},
        {name: 'value', type: 'uint256'},
      ],
    },
    primaryType: 'Permit',
    domain: {verifyingContract: '0x1111111111111111111111111111111111111111'},
    message: {
      spender: '0x2222222222222222222222222222222222222222',
      value: '5',
    },
  };

  it('matches the same typed data as text or object, in any key order', () => {
    const reordered = {
      message: {value: '5', spender: typed.message.spender},
      primaryType: 'Permit',
      domain: typed.domain,
      types: typed.types,
    };
    expect(
      isSameReviewedRequest('permit', JSON.stringify(typed), reordered),
    ).toBe(true);
  });

  it('does not match typed data with any other value', () => {
    const other = {
      ...typed,
      message: {
        ...typed.message,
        spender: '0x3333333333333333333333333333333333333333',
      },
    };
    expect(isSameReviewedRequest('permit2', typed, other)).toBe(false);
    expect(isSameReviewedRequest('permit', typed, '{not json')).toBe(false);
    expect(isSameReviewedRequest('permit', undefined, undefined)).toBe(false);
  });

  it('matches a Tron transaction by its hex and txID', () => {
    const tx = {raw_data_hex: 'AB01', txID: 'cd02', raw_data: {}};
    expect(
      isSameReviewedRequest('tronApprove', tx, {
        raw_data_hex: 'ab01',
        txID: '0xCD02',
      }),
    ).toBe(true);
    expect(
      isSameReviewedRequest('tronApprove', tx, {...tx, txID: 'cd03'}),
    ).toBe(false);
    expect(
      isSameReviewedRequest('tronApprove', tx, {...tx, raw_data_hex: 'ab02'}),
    ).toBe(false);
    expect(
      isSameReviewedRequest('tronApprove', {txID: 'cd02'}, {txID: 'cd02'}),
    ).toBe(false);
  });

  it('does not apply to an EVM approve, which the review digest binds', () => {
    expect(isSameReviewedRequest('evmApprove', {}, {})).toBe(false);
  });
});
