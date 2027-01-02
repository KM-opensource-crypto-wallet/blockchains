/**
 * The request screen for values of a kind nobody expects.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/walletConnectRequestView.unreadable.test.js
 */
import {
  UNREADABLE_REQUEST_REASON,
  buildWalletConnectRequestView,
} from 'dok-wallet-blockchain-networks/helper/walletConnectRequestView';
import {reviewWalletConnectRequest} from 'dok-wallet-blockchain-networks/helper/walletConnectRequestReview';
import {getWalletConnectParamsError} from 'dok-wallet-blockchain-networks/helper/walletConnectParams';

// Ships untranspiled ESM; no Solana transaction is read here.
jest.mock('@solana/web3.js', () => ({
  PublicKey: class {},
  VersionedTransaction: {deserialize: jest.fn()},
}));

const CHAIN = 'eip155:56';
const FROM = '0x8894E0a0c962CB723c1976a4421c95949bE2D4E3';
const TO = '0x2222222222222222222222222222222222222222';
const SPENDER = '0x66a9893cC07D91D95644AEDD05D03f95e1dBA8Af';
const USDT = '0x55d398326f99059fF775485246999027B3197955';
const DEADLINE = 1798761600; // 2027-01-01 00:00 UTC
const METHOD = 'eth_signTypedData_v4';
const nativeCoin = {
  chain_name: 'binance_smart_chain',
  chain_display_name: 'BNB Smart Chain',
  chain_symbol: 'BNB',
  symbol: 'BNB',
  type: 'coin',
  decimal: 18,
  address: FROM,
};
const base = {
  requestId: 7,
  chainId: CHAIN,
  nativeCoin,
  coins: [
    nativeCoin,
    {...nativeCoin, symbol: 'USDT', type: 'token', contractAddress: USDT},
  ],
  signerName: 'Main wallet',
  peer: {name: 'Swap', url: 'https://swap.example'},
  gate: {},
};

// A site decides what is in a request, so a field can be anything. The windows
// build the view while they render: an error there closes the whole page.
describe('a request with values of another kind', () => {
  const OTHER_KINDS = [
    null,
    1,
    true,
    '',
    [1],
    {x: 1},
    // Has no form as a text.
    {toString: 1, valueOf: 1},
  ];
  const fields = (...names) => names.map(name => ({name, type: 'uint256'}));
  const domain = {chainId: 56, verifyingContract: USDT};
  const typed = (primaryType, message, types = {}) => ({
    types: {
      EIP712Domain: [
        {name: 'chainId', type: 'uint256'},
        {name: 'verifyingContract', type: 'address'},
      ],
      [primaryType]: fields(...Object.keys(message)),
      ...types,
    },
    primaryType,
    domain,
    message,
  });
  const token = {token: USDT, amount: '5', expiration: DEADLINE, nonce: '0'};
  const REQUESTS = {
    Permit: typed('Permit', {
      owner: FROM,
      spender: SPENDER,
      value: '5',
      nonce: 0,
      deadline: DEADLINE,
    }),
    PermitSingle: typed('PermitSingle', {
      details: token,
      spender: SPENDER,
      sigDeadline: DEADLINE,
    }),
    PermitBatch: typed('PermitBatch', {
      details: [token],
      spender: SPENDER,
      sigDeadline: DEADLINE,
    }),
    PermitTransferFrom: typed('PermitTransferFrom', {
      permitted: {token: USDT, amount: '5'},
      spender: SPENDER,
      nonce: '1',
      deadline: DEADLINE,
    }),
    TransferWithAuthorization: typed('TransferWithAuthorization', {
      from: FROM,
      to: TO,
      value: '5',
      validAfter: 0,
      validBefore: DEADLINE,
      nonce: `0x${'11'.repeat(32)}`,
    }),
    Mail: typed('Mail', {to: TO, text: 'hi', list: [1, 2]}),
  };
  const pathsOf = (value, path = []) =>
    value && typeof value === 'object'
      ? [
          ...(path.length ? [path] : []),
          ...Object.keys(value).flatMap(key =>
            pathsOf(value[key], [...path, key]),
          ),
        ]
      : [path];
  const withValue = (data, path, value) => {
    const copy = JSON.parse(JSON.stringify(data));
    const parent = path.slice(0, -1).reduce((at, key) => at[key], copy);
    parent[path[path.length - 1]] = value;
    return JSON.stringify(copy);
  };

  // The windows review a request like this too.
  const shownView = signTypeData => {
    const request = {
      method: METHOD,
      signTypeData,
      chainId: CHAIN,
      walletAddress: FROM,
    };
    return buildWalletConnectRequestView({
      ...base,
      ...request,
      requestReview: reviewWalletConnectRequest(request),
    });
  };

  // Some are refused before there is a screen.
  const hasScreen = data => !getWalletConnectParamsError(METHOD, [FROM, data]);

  it.each(Object.entries(REQUESTS))('%s is still shown', (_name, request) => {
    const hidden = [];
    let shown = 0;
    for (const path of pathsOf(request)) {
      for (const value of OTHER_KINDS) {
        const data = withValue(request, path, value);
        if (hasScreen(data)) {
          shown++;
          if (shownView(data).isUnreadable) {
            hidden.push(`${path.join('.')} = ${JSON.stringify(value)}`);
          }
        }
      }
    }
    expect(shown).toBeGreaterThan(10);
    expect(hidden).toEqual([]);
  });

  it('takes a token only from a text', () => {
    const data = REQUESTS.Permit;
    data.types.Any = fields('x');
    const view = shownView(
      JSON.stringify({
        ...data,
        types: {
          ...data.types,
          EIP712Domain: [
            {name: 'chainId', type: 'uint256'},
            {name: 'verifyingContract', type: 'Any'},
          ],
        },
        domain: {...domain, verifyingContract: {x: 1}},
      }),
    );
    expect(view.warning.level).toBe('danger');
    expect(JSON.stringify(view.details)).not.toContain('USDT');
  });

  it('is blocked when it cannot be shown at all', () => {
    const input = {
      ...base,
      method: 'personal_sign',
      signReview: {readable: true, text: 'hi'},
      peer: {name: 'Swap', url: {toString: 1, valueOf: 1}},
      gate: {},
    };
    const view = buildWalletConnectRequestView(input);
    expect(view).toMatchObject({
      isUnreadable: true,
      blocked: true,
      needsAcknowledgement: false,
      canEditFees: false,
      networkFee: null,
      calls: [],
      warning: {level: 'danger', reasons: [UNREADABLE_REQUEST_REASON]},
    });
    expect(view.details.first.map(row => row.label)).toEqual([
      'From',
      'Network',
    ]);
    expect(typeof view.raw).toBe('string');
    expect(buildWalletConnectRequestView(undefined).blocked).toBe(true);
  });
});
