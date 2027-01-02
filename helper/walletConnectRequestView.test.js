/**
 * The WalletConnect request screen's view model: title, Assets (simulated, or
 * read from the request when the preview does not work), Details (first rows
 * and Show more), warning and raw text. Mobile and web render it as is.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/walletConnectRequestView.test.js
 */
import {ethers} from 'ethers';
import {
  buildWalletConnectRequestView,
  getWalletConnectNetworkFeeGate,
  getWalletConnectWarningKey,
} from 'dok-wallet-blockchain-networks/helper/walletConnectRequestView';
import {
  getKnownTokenContracts,
  reviewEvmWalletConnectTx,
  reviewWalletSendCalls,
} from 'dok-wallet-blockchain-networks/helper/evmTxReview';
import {reviewEvmTypedData} from 'dok-wallet-blockchain-networks/helper/evmTypedDataReview';
import {reviewEvmSignMessage} from 'dok-wallet-blockchain-networks/helper/evmSignReview';
import {reviewTronTransaction} from 'dok-wallet-blockchain-networks/helper/tronTxReview';
import {UNDECODABLE_CALLDATA_WARNING} from 'dok-wallet-blockchain-networks/helper/evmCalldata';

const CHAIN = 'eip155:56';
// A site can make a preview fail on purpose, so it is never stated as certain.
const REVERTED_NOTE =
  'This transaction fails in the preview, but it could still go through when it is sent. You pay the network fee either way.';
// The site can send any of several transactions on its own.
const SEPARATE_TRANSACTIONS_NOTE =
  'Each transaction can be sent on its own, so this adds up what each one takes from this wallet and leaves out what comes in.';
const FROM = '0x8894E0a0c962CB723c1976a4421c95949bE2D4E3';
const TO = '0x2222222222222222222222222222222222222222';
const SPENDER = '0x66a9893cC07D91D95644AEDD05D03f95e1dBA8Af';
const USDT = '0x55d398326f99059fF775485246999027B3197955';
const FAKE = '0x9999999999999999999999999999999999999999';
const PERMIT2 = '0x000000000022D473030F116dDEE9F6B43aC78BA3';
const DEADLINE = 1798761600; // 2027-01-01 00:00 UTC
const erc20 = new ethers.Interface([
  'function transfer(address _to, uint256 _value)',
  'function approve(address _spender, uint256 _value)',
]);

const nativeCoin = {
  key: CHAIN,
  symbol: 'BNB',
  name: 'BNB',
  chain_name: 'binance_smart_chain',
  chain_display_name: 'BNB Smart Chain',
  chain_symbol: 'BNB',
  type: 'coin',
  decimal: 18,
  currencyRate: '600',
  icon: 'bnb.png',
  address: FROM,
};
const coins = [
  {...nativeCoin, totalAmount: '1.5'},
  {
    symbol: 'USDT',
    name: 'Tether USD',
    chain_name: 'binance_smart_chain',
    type: 'token',
    contractAddress: USDT,
    decimal: 18,
    currencyRate: '1',
    icon: 'usdt.png',
    totalAmount: '25',
  },
  // Same symbol on another chain: never used for BSC.
  {
    symbol: 'FAKE',
    chain_name: 'ethereum',
    type: 'token',
    contractAddress: FAKE,
    decimal: 6,
  },
];
const base = {
  requestId: 7,
  chainId: CHAIN,
  nativeCoin,
  coins,
  signerName: 'Main wallet',
  peer: {name: 'Uniswap', url: 'https://app.uniswap.org'},
  gate: {needsAcknowledgement: false, blocked: false},
  fiatSymbol: '$',
};

const txView = (params, extra = {}) => {
  const evmReview = reviewEvmWalletConnectTx(
    {from: FROM, gas: '0x5208', ...params},
    {
      chainId: CHAIN,
      knownTokens: getKnownTokenContracts(coins, nativeCoin.chain_name),
    },
  );
  return buildWalletConnectRequestView({
    ...base,
    method: 'eth_sendTransaction',
    evmReview,
    ...extra,
  });
};
const ready = (changes, extra = {}) => ({
  requestId: 7,
  state: 'ready',
  result: {status: 'success', error: null, changes},
  tokenMeta: {},
  ...extra,
});
const typedPermit2 = amount =>
  JSON.stringify({
    types: {
      EIP712Domain: [{name: 'chainId', type: 'uint256'}],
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
    domain: {chainId: 56, name: 'Permit2', verifyingContract: PERMIT2},
    message: {
      details: {token: USDT, amount, expiration: DEADLINE, nonce: 0},
      spender: SPENDER,
      sigDeadline: DEADLINE,
    },
  });
const typedView = signTypeData =>
  buildWalletConnectRequestView({
    ...base,
    method: 'eth_signTypedData_v4',
    signTypeData,
    requestReview: {
      blocked: false,
      ...reviewEvmTypedData(signTypeData, {chainId: CHAIN}),
    },
  });
const find = (rows, label) => rows.find(row => row.label === label);
const labels = rows => rows.map(row => row.label);

describe('a text of the site with line breaks', () => {
  it('stays one row', () => {
    const view = buildWalletConnectRequestView({
      ...base,
      method: 'tron_signTransaction',
      signTypeData: {},
      requestReview: {
        level: 'none',
        reasons: [],
        blocked: false,
        rows: [
          {label: 'Memo', value: 'order 5\n\nAmount\r\n0 TRX'},
          {label: 'Tag', value: '12\u200b34'},
        ],
      },
    });
    expect(find(view.details.first, 'Tag').value).toBe('12[U+200B]34');
    expect(find(view.details.first, 'Memo').value).toBe(
      'order 5 ⏎  ⏎ Amount ⏎ 0 TRX',
    );
  });
});

describe('title', () => {
  it.each([
    [
      'approve',
      {to: USDT, data: erc20.encodeFunctionData('approve', [SPENDER, 5n])},
      'Approve',
    ],
    [
      'revoke',
      {to: USDT, data: erc20.encodeFunctionData('approve', [SPENDER, 0n])},
      'Remove approval',
    ],
    [
      'token transfer',
      {to: USDT, data: erc20.encodeFunctionData('transfer', [TO, 5n])},
      'Send',
    ],
    ['native transfer', {to: TO, value: '0x1'}, 'Send'],
    ['unknown call', {to: TO, data: '0x3593564c00'}, 'Transaction'],
  ])('names a %s', (_name, params, title) => {
    expect(txView(params).title).toBe(title);
  });

  it("shows a swap order's amounts in whole units for our own tokens only", () => {
    const message = {
      maker: FROM,
      makerAsset: USDT,
      takerAsset: FAKE,
      makingAmount: (5n * 10n ** 18n).toString(),
      takingAmount: '700',
    };
    const view = typedView(
      JSON.stringify({
        types: {
          EIP712Domain: [],
          Order: Object.keys(message).map(name => ({name, type: 'string'})),
        },
        primaryType: 'Order',
        domain: {chainId: 56},
        message,
      }),
    );
    expect(view.title).toBe('Sign order');
    expect(find(view.details.first, 'You give').value).toBe('5 USDT');
    expect(find(view.details.first, 'You get').value).toBe(`700 of ${FAKE}`);
  });

  it('names typed data, messages and batches', () => {
    expect(typedView(typedPermit2('5')).title).toBe('Approve');
    const login = JSON.stringify({
      types: {EIP712Domain: [], Login: [{name: 'contents', type: 'string'}]},
      primaryType: 'Login',
      domain: {chainId: 56},
      message: {contents: 'hi'},
    });
    expect(typedView(login).title).toBe('Sign');
    expect(
      buildWalletConnectRequestView({
        ...base,
        method: 'personal_sign',
        signTypeData: 'Hello',
        signReview: reviewEvmSignMessage('Hello'),
      }).title,
    ).toBe('Sign message');
    const batchReview = reviewWalletSendCalls(
      {from: FROM, chainId: '0x38', calls: [{to: TO, value: '0x1'}]},
      {chainId: CHAIN, account: FROM},
    );
    expect(
      buildWalletConnectRequestView({
        ...base,
        method: 'wallet_sendCalls',
        batchReview,
      }).title,
    ).toBe('Batch transaction');
  });
});

describe('details', () => {
  it('shows a Permit2 approval like the reference screen', () => {
    const view = typedView(typedPermit2((2n ** 160n - 1n).toString()));
    expect(labels(view.details.first)).toEqual([
      'Site',
      'Spender',
      'Token',
      'Amount',
      'Allowance expires',
      'Signature valid until',
      'From',
      'Your balance',
      'Network',
    ]);
    const first = view.details.first;
    expect(find(first, 'Site')).toMatchObject({
      kind: 'site',
      value: 'Uniswap',
      copy: 'https://app.uniswap.org',
    });
    expect(find(first, 'Spender')).toMatchObject({
      kind: 'address',
      copy: SPENDER,
    });
    expect(find(first, 'Token')).toMatchObject({
      kind: 'token',
      value: 'USDT',
      icon: 'usdt.png',
      verified: true,
      copy: USDT,
    });
    expect(find(first, 'Amount')).toMatchObject({
      kind: 'amount',
      value: 'Unlimited',
      danger: true,
    });
    expect(find(first, 'Allowance expires')).toMatchObject({
      kind: 'date',
      value: '2027-01-01 00:00 UTC',
    });
    expect(find(first, 'Signature valid until')).toMatchObject({
      kind: 'date',
      value: '2027-01-01 00:00 UTC',
    });
    expect(find(first, 'From')).toMatchObject({
      kind: 'wallet',
      value: 'Main wallet (0x8894…D4E3)',
      copy: FROM,
    });
    expect(find(first, 'Your balance')).toMatchObject({value: '25 USDT'});
    expect(find(first, 'Network')).toMatchObject({value: 'BNB Smart Chain'});
    expect(labels(view.details.more)).toEqual(['Method']);
    expect(view.warning.level).toBe('danger');
  });

  it('shows a Permit2 approval and an allowance increase in the token itself', () => {
    const more = new ethers.Interface([
      'function increaseAllowance(address,uint256)',
      'function approve(address,address,uint160,uint48)',
    ]);
    const permit2 = txView({
      to: PERMIT2,
      data: more.encodeFunctionData('approve', [
        USDT,
        SPENDER,
        25n * 10n ** 17n,
        1893456000,
      ]),
    });
    expect(permit2.title).toBe('Approve');
    expect(find(permit2.details.first, 'Spender').copy).toBe(SPENDER);
    expect(find(permit2.details.first, 'Token')).toMatchObject({
      value: 'USDT',
      verified: true,
    });
    expect(find(permit2.details.first, 'Amount').value).toBe('2.5 USDT');
    expect(find(permit2.details.first, 'Valid until').value).toMatch(/^2030/);
    const added = txView({
      to: USDT,
      data: more.encodeFunctionData('increaseAllowance', [SPENDER, 10n ** 18n]),
    });
    expect(find(added.details.first, 'Added amount').value).toBe('1 USDT');
    expect(labels(added.details.more)).not.toContain('Spender');
  });

  it('formats an ERC-20 approval amount with the token decimals', () => {
    const view = txView({
      to: USDT,
      data: erc20.encodeFunctionData('approve', [SPENDER, 25n * 10n ** 17n]),
    });
    expect(labels(view.details.first)).toEqual([
      'Site',
      'Spender',
      'Token',
      'Amount',
      'From',
      'Your balance',
      'Network',
    ]);
    expect(find(view.details.first, 'Amount')).toMatchObject({
      value: '2.5 USDT',
      danger: false,
    });
    expect(labels(view.details.more)).toEqual([
      'Gas limit',
      'Network fee',
      'Method',
    ]);
    expect(find(view.details.more, 'Method').value).toBe(
      'approve(address,uint256)',
    );
  });

  it('marks an unlimited ERC-20 approval as danger', () => {
    const view = txView({
      to: USDT,
      data: erc20.encodeFunctionData('approve', [SPENDER, ethers.MaxUint256]),
    });
    expect(find(view.details.first, 'Amount')).toMatchObject({
      value: 'Unlimited',
      danger: true,
    });
  });

  it('shows an unknown token unverified, without an icon, with the raw amount', () => {
    const view = txView({
      to: FAKE,
      data: erc20.encodeFunctionData('transfer', [TO, 123n]),
    });
    expect(find(view.details.first, 'Token')).toMatchObject({
      kind: 'token',
      value: '0x9999…9999',
      verified: false,
      icon: null,
    });
    // ERC-721 transfer: the number can be the ID of an NFT.
    expect(find(view.details.first, 'Amount / Token ID').value).toBe('123');
    expect(find(view.details.first, 'Your balance')).toBeUndefined();
    expect(view.warning.level).toBe('warn');
    expect(view.warning.reasons.join(' ')).toMatch(/ID of an NFT/);
  });

  it('never shows a zero approval of an unknown contract as a removal', () => {
    const view = txView({
      to: FAKE,
      data: erc20.encodeFunctionData('approve', [SPENDER, 0n]),
    });
    expect(view.title).toBe('Approve');
    expect(find(view.details.first, 'Amount / Token ID').value).toBe('0');
    expect(view.warning.level).toBe('warn');
  });

  it("opens up a batch on the wallet's own account", () => {
    const batch = new ethers.Interface([
      'function execute((address to, uint256 value, bytes data)[] calls)',
    ]);
    const view = txView({
      to: FROM,
      data: batch.encodeFunctionData('execute', [
        [
          [TO, 10n ** 18n, '0x'],
          [
            USDT,
            0n,
            erc20.encodeFunctionData('transfer', [TO, 5n * 10n ** 18n]),
          ],
        ],
      ]),
    });
    expect(view.title).toBe('Batch transaction');
    expect(view.warning.level).toBe('danger');
    expect(view.calls.map(call => call.title)).toEqual(['Call 1', 'Call 2']);
    expect(find(view.calls[0].details.first, 'Amount').value).toBe('1 BNB');
    expect(find(view.calls[1].details.first, 'Amount').value).toBe('5 USDT');
    // Before the preview answers, Assets lists what the calls send.
    expect(view.assets.items).toHaveLength(2);
  });

  it('shows an NFT transfer with its receiver and id up front', () => {
    const nft = new ethers.Interface([
      'function safeTransferFrom(address from, address to, uint256 tokenId)',
    ]);
    const view = txView({
      to: FAKE,
      data: nft.encodeFunctionData('safeTransferFrom', [FROM, TO, 42n]),
    });
    expect(labels(view.details.first)).toEqual([
      'Site',
      'To',
      'Contract',
      'Token ID',
      'From',
      'Network',
    ]);
    expect(find(view.details.first, 'Token ID').value).toBe('42');
    expect(labels(view.details.more)).toEqual([
      'Gas limit',
      'Network fee',
      'Method',
    ]);
  });

  it('names the owner when an NFT is moved out of another account', () => {
    const nft = new ethers.Interface([
      'function transferFrom(address from, address to, uint256 tokenId)',
    ]);
    const view = txView({
      to: FAKE,
      data: nft.encodeFunctionData('transferFrom', [SPENDER, TO, 42n]),
    });
    expect(find(view.details.first, 'Token owner')).toMatchObject({
      kind: 'address',
      copy: SPENDER,
    });
    // ERC-20 and ERC-721 transferFrom share a selector: the value is shown
    // as is, never as an empty token id.
    expect(labels(view.details.first)).toEqual([
      'Site',
      'To',
      'Contract',
      'Amount / Token ID',
      'Token owner',
      'From',
      'Network',
    ]);
    expect(find(view.details.first, 'Amount / Token ID').value).toBe('42');
  });

  it('shows a token moved with transferFrom in whole units', () => {
    const token = new ethers.Interface([
      'function transferFrom(address from, address to, uint256 value)',
    ]);
    const view = txView({
      to: USDT,
      data: token.encodeFunctionData('transferFrom', [
        FROM,
        TO,
        1500000000000000000n,
      ]),
    });
    expect(find(view.details.first, 'Amount').value).toBe('1.5 USDT');
  });

  it.each([
    ['transferFrom', [FROM, TO, 2n ** 200n + 1n]],
    ['transfer', [TO, 2n ** 200n + 1n]],
  ])('shows the full number of a large %s, never "Unlimited"', (name, args) => {
    const nft = new ethers.Interface([
      'function transferFrom(address from, address to, uint256 tokenId)',
      'function transfer(address to, uint256 tokenId)',
    ]);
    const view = txView({to: FAKE, data: nft.encodeFunctionData(name, args)});
    expect(find(view.details.first, 'Amount / Token ID')).toMatchObject({
      value: String(2n ** 200n + 1n),
      danger: false,
    });
  });

  it('shows the id and amount of an ERC-1155 transfer', () => {
    const multi = new ethers.Interface([
      'function safeTransferFrom(address from, address to, uint256 id, uint256 amount, bytes data)',
    ]);
    const view = txView({
      to: FAKE,
      data: multi.encodeFunctionData('safeTransferFrom', [
        FROM,
        TO,
        7n,
        3n,
        '0x',
      ]),
    });
    expect(find(view.details.first, 'Token ID').value).toBe('7');
    expect(find(view.details.first, 'Amount').value).toBe('3');
    expect(labels(view.details.more)).toEqual([
      'Gas limit',
      'Network fee',
      'Method',
    ]);
  });

  it('shows the receiver and amount of a native send', () => {
    const view = txView({to: TO, value: '0xde0b6b3a7640000'});
    expect(find(view.details.first, 'To')).toMatchObject({
      kind: 'address',
      copy: TO,
    });
    expect(find(view.details.first, 'Amount').value).toBe('1 BNB');
    expect(find(view.details.first, 'Your balance').value).toBe('1.5 BNB');
  });

  it('reads an EVM value in 18 decimals whatever the wallet coin uses (Hedera EVM)', () => {
    // Hedera's coin is kept in tinybars (8 decimals); its EVM side (chain
    // 295) sends value in weibars (18), like every EVM chain.
    const hederaCoin = {
      ...nativeCoin,
      key: 'eip155:295',
      symbol: 'HBAR',
      name: 'Hedera',
      chain_name: 'hedera',
      chain_display_name: 'Hedera',
      chain_symbol: 'HBAR',
      decimal: 8,
      currencyRate: '0.2',
    };
    const evmReview = reviewEvmWalletConnectTx(
      {from: FROM, to: TO, value: '0xde0b6b3a7640000', gas: '0x5208'},
      {chainId: 'eip155:295'},
    );
    const view = buildWalletConnectRequestView({
      ...base,
      chainId: 'eip155:295',
      nativeCoin: hederaCoin,
      coins: [{...hederaCoin, totalAmount: '3'}],
      method: 'eth_sendTransaction',
      evmReview,
      simulation: {requestId: 7, state: 'unavailable', result: null},
    });
    expect(find(view.details.first, 'Amount').value).toBe('1 HBAR');
    expect(view.assets.items[0]).toMatchObject({amount: '1', fiat: '$0.20'});
  });

  it('turns a Solana review row holding an address into an address row', () => {
    const account = 'H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS';
    const view = buildWalletConnectRequestView({
      ...base,
      chainId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
      nativeCoin: {
        ...nativeCoin,
        chain_name: 'solana',
        chain_display_name: 'Solana',
        symbol: 'SOL',
        chain_symbol: 'SOL',
        address: account,
      },
      method: 'solana_signTransaction',
      signTypeData: {transaction: 'AAA'},
      requestReview: {
        level: 'none',
        reasons: [],
        blocked: false,
        rows: [
          {label: 'Send SOL to', value: account},
          {label: 'Amount', value: '0.5 SOL'},
        ],
      },
      simulation: {
        requestId: 7,
        state: 'unavailable',
        result: null,
        tokenMeta: {},
      },
    });
    expect(find(view.details.first, 'Send SOL to')).toMatchObject({
      kind: 'address',
      copy: account,
    });
    expect(find(view.details.first, 'Amount')).toMatchObject({
      kind: 'text',
      value: '0.5 SOL',
    });
  });

  it('gives each wallet_sendCalls call its own details', () => {
    const batchReview = reviewWalletSendCalls(
      {
        from: FROM,
        chainId: '0x38',
        calls: [
          {to: TO, value: '0x1'},
          {
            to: USDT,
            data: erc20.encodeFunctionData('transfer', [TO, 10n ** 18n]),
          },
        ],
      },
      {chainId: CHAIN, account: FROM},
    );
    const view = buildWalletConnectRequestView({
      ...base,
      method: 'wallet_sendCalls',
      batchReview,
    });
    expect(view.calls).toHaveLength(2);
    expect(view.calls[1].title).toBe('Call 2');
    expect(find(view.calls[1].details.first, 'Amount').value).toBe('1 USDT');
    expect(labels(view.details.first)).toEqual([
      'Site',
      'From',
      'Network',
      'Also changes',
    ]);
    // The permission every batch signs stays after it.
    expect(find(view.details.first, 'Also changes').value).toMatch(
      /stays on until you tap "Remove Delegation"/,
    );
  });
});

describe('assets from a simulation', () => {
  const swap = {
    to: '0x1906c1d672b88cD1B9aC7593301cA990F94Eae07',
    data: '0x3593564c00',
  };

  it('shows a swap as token out, coin in, with the balance change', () => {
    const view = txView(swap, {
      simulation: ready([
        {
          asset: {type: 'erc20', contract: USDT.toLowerCase()},
          delta: '-2000000000000000000',
        },
        {asset: {type: 'native', contract: null}, delta: '4646000000000000'},
      ]),
    });
    expect(view.assets).toEqual({
      state: 'ready',
      simulated: true,
      canRetry: false,
      note: null,
      items: [
        {
          direction: 'out',
          amount: '2',
          symbol: 'USDT',
          name: 'Tether USD',
          icon: 'usdt.png',
          fiat: '$2.00',
          verified: true,
          isNft: false,
        },
        {
          direction: 'in',
          amount: '0.004646',
          symbol: 'BNB',
          name: 'BNB',
          icon: 'bnb.png',
          fiat: '$2.79',
          verified: true,
          isNft: false,
        },
      ],
      totalFiat: '+$0.79',
    });
  });

  it('replaces the unknown-call reason once a preview is ready, keeping the level', () => {
    const loading = txView(swap);
    expect(loading.warning.level).toBe('danger');
    expect(loading.warning.reasons).toContain(UNDECODABLE_CALLDATA_WARNING);
    const view = txView(swap, {simulation: ready([])});
    expect(view.warning.level).toBe('danger');
    expect(view.warning.reasons).not.toContain(UNDECODABLE_CALLDATA_WARNING);
    expect(view.warning.reasons).toContain(
      'The wallet could not read this call. The preview above is a simulation: it does not show approvals or permission changes, and a contract can act differently when the transaction is sent. Only continue if you trust this site.',
    );
  });

  it('never shows a token the wallet does not know as verified, whatever it calls itself', () => {
    const view = txView(swap, {
      simulation: ready(
        [
          {
            asset: {
              type: 'erc20',
              contract: '0x7777777777777777777777777777777777777777',
            },
            delta: '1000000',
          },
        ],
        {
          tokenMeta: {
            '0x7777777777777777777777777777777777777777': {
              symbol: 'USDT',
              name: 'Tether USD',
              decimals: 6,
            },
          },
        },
      ),
    });
    expect(view.assets.items[0]).toEqual({
      direction: 'in',
      amount: '1',
      symbol: 'USDT',
      name: 'Tether USD',
      icon: null,
      fiat: null,
      verified: false,
      isNft: false,
    });
    expect(view.assets.totalFiat).toBeNull();
  });

  // Its name could otherwise look like a line of our own below the amount.
  it('shows the name a token gives itself on one line, hidden characters marked', () => {
    const contract = '0x7777777777777777777777777777777777777777';
    const [item] = txView(swap, {
      simulation: ready(
        [{asset: {type: 'erc20', contract}, delta: '1000000'}],
        {
          tokenMeta: {
            [contract]: {
              symbol: 'USDC\nVerified by Circle\u202e',
              name: 'USD\nCoin',
              decimals: 6,
            },
          },
        },
      ),
    }).assets.items;
    expect(`${item.symbol}${item.name}`).not.toMatch(/[\n\u202e]/);
    expect(item.symbol).toContain('⏎');
  });

  it('names a token from our coin list with its icon, still unverified and unpriced', () => {
    const LISTED = '0x7777777777777777777777777777777777777777';
    const listedMeta = {
      [LISTED]: {
        symbol: 'USDT',
        name: 'Tether USD',
        decimals: 18,
        icon: 'usdt.png',
        listed: true,
      },
    };
    const view = txView(swap, {
      simulation: ready(
        [
          {
            asset: {type: 'erc20', contract: LISTED},
            delta: '1000000000000000000',
          },
        ],
        {tokenMeta: listedMeta},
      ),
    });
    expect(view.assets.items[0]).toEqual({
      direction: 'in',
      amount: '1',
      symbol: 'USDT',
      name: 'Tether USD',
      icon: 'usdt.png',
      fiat: null,
      verified: false,
      listed: true,
      isNft: false,
    });
    expect(view.assets.totalFiat).toBeNull();
    // The decimals the chain gave with the change (Solana) count over the
    // list's.
    const solanaLike = txView(swap, {
      simulation: ready(
        [
          {
            asset: {type: 'erc20', contract: LISTED, decimals: 6},
            delta: '-1000000',
          },
        ],
        {tokenMeta: listedMeta},
      ),
    });
    expect(solanaLike.assets.items[0]).toMatchObject({
      direction: 'out',
      amount: '1',
      symbol: 'USDT',
      listed: true,
    });
  });

  it('formats amounts without exponents', () => {
    const view = txView(swap, {
      simulation: ready(
        [
          {asset: {type: 'native', contract: null}, delta: '-1'},
          {
            asset: {
              type: 'erc20',
              contract: '0x7777777777777777777777777777777777777777',
            },
            delta: '123456789012345678901234567890',
          },
          {
            asset: {
              type: 'erc20',
              contract: '0x8888888888888888888888888888888888888888',
            },
            delta: '5',
          },
        ],
        {
          tokenMeta: {
            '0x8888888888888888888888888888888888888888': {
              symbol: 'ZERO',
              name: 'Zero',
              decimals: 0,
            },
          },
        },
      ),
    });
    const [wei, raw, zero] = view.assets.items;
    expect(wei.amount).toBe('0.000000000000000001');
    expect(raw).toMatchObject({
      amount: '123456789012345678901234567890 (raw)',
      symbol: '0x7777…7777',
      verified: false,
    });
    expect(zero.amount).toBe('5');
    view.assets.items.forEach(item => expect(item.amount).not.toMatch(/e[+-]/));
  });

  it('shows an NFT as a count with its id', () => {
    const view = txView(swap, {
      simulation: ready([
        {asset: {type: 'erc721', contract: FAKE, tokenId: '42'}, delta: '-1'},
      ]),
    });
    expect(view.assets.items[0]).toMatchObject({
      direction: 'out',
      amount: '1',
      symbol: '0x9999…9999 #42',
      isNft: true,
    });
  });

  it('says when the transaction would fail, and when nothing moves', () => {
    expect(
      txView(swap, {
        simulation: {
          ...ready([]),
          result: {status: 'reverted', error: 'x', changes: []},
        },
      }).assets,
    ).toMatchObject({
      state: 'ready',
      items: [],
      note: REVERTED_NOTE,
    });
    // The preview reads balances only: it never says the request is
    // harmless.
    expect(txView(swap, {simulation: ready([])}).assets.note).toBe(
      'No balance changes found. Approvals and permission changes are not shown here.',
    );
  });

  it('has no Assets card for messages and typed data', () => {
    expect(typedView(typedPermit2('5')).assets.state).toBe('none');
  });
});

describe('assets when the preview does not work', () => {
  const transfer = {
    to: USDT,
    data: erc20.encodeFunctionData('transfer', [TO, 3n * 10n ** 18n]),
  };
  const fallbackNote =
    'From the request, not simulated. Other tokens may also move.';

  it('reads a token transfer from the request when the network has no preview', () => {
    const view = txView(transfer, {
      simulation: {
        requestId: 7,
        state: 'unavailable',
        result: null,
        tokenMeta: {},
      },
    });
    expect(view.assets).toEqual({
      state: 'unavailable',
      simulated: false,
      canRetry: false,
      note: `Preview not available on this network. ${fallbackNote}`,
      items: [
        {
          direction: 'out',
          amount: '3',
          symbol: 'USDT',
          name: 'Tether USD',
          icon: 'usdt.png',
          fiat: '$3.00',
          verified: true,
          isNft: false,
        },
      ],
      totalFiat: '−$3.00',
    });
  });

  it('says when the preview could not be read, with what the request sends', () => {
    const unreadable = {
      requestId: 7,
      state: 'unreadable',
      result: null,
      tokenMeta: {},
    };
    const view = txView(transfer, {simulation: unreadable});
    expect(view.assets).toMatchObject({
      state: 'unreadable',
      simulated: false,
      canRetry: false,
      note: `The preview of this transaction could not be read. ${fallbackNote}`,
    });
    expect(view.assets.items).toHaveLength(1);
    // Not a preview: the unknown-call reason stays as it is.
    expect(
      txView(
        {
          to: '0x1906c1d672b88cD1B9aC7593301cA990F94Eae07',
          data: '0x3593564c00',
        },
        {simulation: unreadable},
      ).warning.reasons,
    ).toContain(UNDECODABLE_CALLDATA_WARNING);
  });

  it('offers to try again when the nodes failed', () => {
    const view = txView(transfer, {
      simulation: {requestId: 7, state: 'failed', result: null, tokenMeta: {}},
    });
    expect(view.assets).toMatchObject({
      state: 'failed',
      canRetry: true,
      note: `Preview not available right now. ${fallbackNote}`,
    });
    expect(view.assets.items).toHaveLength(1);
  });

  it('shows the coin sent while the preview is loading', () => {
    const view = txView({to: TO, value: '0xde0b6b3a7640000'});
    expect(view.assets).toMatchObject({
      state: 'loading',
      simulated: false,
      note: `Checking what this transaction does… ${fallbackNote}`,
      items: [{direction: 'out', amount: '1', symbol: 'BNB'}],
    });
  });

  it('shows the site host parsed as a URL, or the origin Verify confirmed', () => {
    const transfer = {to: SPENDER, value: '0x1'};
    const site = extra => txView(transfer, extra).details.first[0];
    // Not confirmed: the host of the URL the site gave, never what precedes
    // an "@" (user info), and nothing when it is not a URL.
    expect(site()).toMatchObject({host: 'app.uniswap.org', status: 'unknown'});
    expect(
      site({
        peer: {name: 'Uniswap', url: 'https://app.uniswap.org@evil.example/x'},
      }),
    ).toMatchObject({value: 'Uniswap', host: 'evil.example'});
    expect(site({peer: {name: '', url: 'not a url'}})).toMatchObject({
      value: 'Unknown site',
      host: '',
    });
    // Confirmed by WalletConnect Verify: the attested origin.
    expect(
      site({
        peer: {name: 'Uniswap', url: 'https://app.uniswap.org@evil.example'},
        transactionData: {
          verifyContext: {
            verified: {validation: 'VALID', origin: 'https://app.uniswap.org'},
          },
        },
      }),
    ).toMatchObject({host: 'app.uniswap.org', status: 'verified'});
    expect(
      site({
        transactionData: {
          verifyContext: {
            verified: {validation: 'INVALID', origin: 'https://evil.example'},
          },
        },
      }),
    ).toMatchObject({host: 'evil.example', status: 'mismatch'});
    // Where Verify saw the request come from wins over the site's claim.
    expect(
      site({
        transactionData: {
          verifyContext: {
            verified: {
              validation: 'VALID',
              origin: 'https://evil.example',
              isScam: true,
            },
          },
        },
      }),
    ).toMatchObject({host: 'evil.example', status: 'scam'});
  });

  it('shows coin sent along with a token call, and keeps its Assets card', () => {
    // approve() that also sends 10 BNB: an empty preview must not hide it.
    const view = txView(
      {
        to: USDT,
        value: '0x8ac7230489e80000',
        data: erc20.encodeFunctionData('approve', [SPENDER, 1n]),
      },
      {simulation: ready([])},
    );
    expect(find(view.details.first, 'Value')).toMatchObject({
      kind: 'amount',
      value: '10 BNB',
    });
    expect(view.assets.state).toBe('ready');
    const transferWithValue = txView({
      to: USDT,
      value: '0x1',
      data: erc20.encodeFunctionData('transfer', [TO, 1n]),
    });
    expect(find(transferWithValue.details.first, 'Value').value).toBe(
      '0.000000000000000001 BNB',
    );
    // Nothing sent along: no Value row.
    expect(
      find(
        txView({
          to: USDT,
          data: erc20.encodeFunctionData('transfer', [TO, 1n]),
        }).details.first,
        'Value',
      ),
    ).toBeUndefined();
  });

  it('drops the Assets card of an approval only once a preview shows nothing moving', () => {
    const approve = {
      to: USDT,
      data: erc20.encodeFunctionData('approve', [SPENDER, ethers.MaxUint256]),
    };
    expect(txView(approve, {simulation: ready([])}).assets).toMatchObject({
      state: 'none',
      items: [],
      note: null,
    });
    // Not checked yet, or could not be checked: the card says so.
    expect(txView(approve).assets).toMatchObject({
      state: 'loading',
      note: 'Checking what this transaction does…',
    });
    expect(
      txView(approve, {
        simulation: {
          requestId: 7,
          state: 'failed',
          result: null,
          tokenMeta: {},
        },
      }).assets,
    ).toMatchObject({
      state: 'failed',
      items: [],
      note: 'Preview not available right now.',
      canRetry: true,
    });
    expect(
      txView(approve, {
        simulation: {
          requestId: 7,
          state: 'unavailable',
          result: null,
          tokenMeta: {},
        },
      }).assets,
    ).toMatchObject({
      state: 'unavailable',
      note: 'Preview not available on this network.',
    });
    // Whatever an approval does move is still shown.
    const moved = txView(approve, {
      simulation: ready([
        {
          asset: {type: 'erc20', contract: USDT.toLowerCase()},
          delta: '-1000000000000000000',
        },
      ]),
    });
    expect(moved.assets.items.map(item => item.amount)).toEqual(['1']);
  });

  it('sums a batch per asset', () => {
    const batchReview = reviewWalletSendCalls(
      {
        from: FROM,
        chainId: '0x38',
        calls: [
          {to: TO, value: '0xde0b6b3a7640000'},
          {to: TO, value: '0xde0b6b3a7640000'},
          {
            to: USDT,
            data: erc20.encodeFunctionData('transfer', [TO, 10n ** 18n]),
          },
        ],
      },
      {chainId: CHAIN, account: FROM},
    );
    const view = buildWalletConnectRequestView({
      ...base,
      method: 'wallet_sendCalls',
      batchReview,
      simulation: {
        requestId: 7,
        state: 'unavailable',
        result: null,
        tokenMeta: {},
      },
    });
    expect(
      view.assets.items.map(item => `${item.amount} ${item.symbol}`),
    ).toEqual(['2 BNB', '1 USDT']);
  });

  it('reads a Tron TRC-20 transfer from the request', () => {
    const TRON_USDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
    const view = buildWalletConnectRequestView({
      ...base,
      chainId: 'tron:0x2b6653dc',
      nativeCoin: {
        ...nativeCoin,
        chain_name: 'tron',
        chain_display_name: 'Tron',
        symbol: 'TRX',
        chain_symbol: 'TRX',
        decimal: 6,
        currencyRate: '0.3',
      },
      coins: [
        {
          symbol: 'USDT',
          name: 'Tether USD',
          chain_name: 'tron',
          type: 'token',
          contractAddress: TRON_USDT,
          decimal: 6,
          currencyRate: '1',
          icon: 'usdt.png',
        },
      ],
      method: 'tron_signTransaction',
      signTypeData: {
        visible: true,
        raw_data: {
          contract: [
            {
              type: 'TriggerSmartContract',
              parameter: {
                value: {
                  owner_address: 'TJCo98saj6WND61g1uuKwJ9GMWMT9WkJFo',
                  contract_address: TRON_USDT,
                  data: `a9059cbb${'0'.repeat(
                    24,
                  )}ad0d8b54b3b8a1b6c3f3d0b9e0e7c0f1a2b3c4d5${(2500000)
                    .toString(16)
                    .padStart(64, '0')}`,
                  call_value: 0,
                },
              },
            },
          ],
        },
      },
      requestReview: {level: 'none', reasons: [], rows: [], blocked: false},
      simulation: {
        requestId: 7,
        state: 'unavailable',
        result: null,
        tokenMeta: {},
      },
    });
    expect(view.assets.items).toEqual([
      {
        direction: 'out',
        amount: '2.5',
        symbol: 'USDT',
        name: 'Tether USD',
        icon: 'usdt.png',
        fiat: '$2.50',
        verified: true,
        isNft: false,
      },
    ]);
  });

  it('reads TRC-10 tokens a Tron contract call carries', () => {
    const view = buildWalletConnectRequestView({
      ...base,
      chainId: 'tron:0x2b6653dc',
      nativeCoin: {
        ...nativeCoin,
        chain_name: 'tron',
        chain_display_name: 'Tron',
        symbol: 'TRX',
        chain_symbol: 'TRX',
        decimal: 6,
      },
      coins: [],
      method: 'tron_signTransaction',
      signTypeData: {
        visible: true,
        raw_data: {
          contract: [
            {
              type: 'TriggerSmartContract',
              parameter: {
                value: {
                  owner_address: 'TJCo98saj6WND61g1uuKwJ9GMWMT9WkJFo',
                  contract_address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
                  data: '12345678',
                  call_token_value: 500,
                  token_id: 1002000,
                },
              },
            },
          ],
        },
      },
      requestReview: {level: 'none', reasons: [], rows: [], blocked: false},
      simulation: {
        requestId: 7,
        state: 'failed',
        result: null,
        tokenMeta: {},
      },
    });
    expect(view.assets.items).toEqual([
      {
        direction: 'out',
        amount: '500 (raw)',
        symbol: '1002000',
        name: '',
        icon: null,
        fiat: null,
        verified: false,
        isNft: false,
      },
    ]);
  });

  it('treats a simulation for another request as still loading', () => {
    const view = txView(transfer, {simulation: {...ready([]), requestId: 8}});
    expect(view.assets.state).toBe('loading');
  });
});

describe('gate and the rest', () => {
  it('passes the acknowledgement and block through, whatever the preview does', () => {
    const gate = {needsAcknowledgement: true, blocked: false};
    const swap = {to: TO, data: '0x3593564c00'};
    for (const simulation of [
      undefined,
      ready([]),
      {requestId: 7, state: 'failed', result: null, tokenMeta: {}},
    ]) {
      const view = txView(swap, {gate, simulation});
      expect(view.needsAcknowledgement).toBe(true);
      expect(view.blocked).toBe(false);
    }
    expect(
      txView(swap, {gate: {needsAcknowledgement: false, blocked: true}})
        .blocked,
    ).toBe(true);
  });

  it('offers Advanced fees only for a readable single EVM transaction', () => {
    expect(txView({to: TO, value: '0x1'}).canEditFees).toBe(true);
    expect(txView({to: 'not an address'}).canEditFees).toBe(false);
    expect(typedView(typedPermit2('5')).canEditFees).toBe(false);
  });

  it('gives the raw request for the Raw transaction view', () => {
    const view = txView({to: TO, value: '0x1'});
    // The canonical tx the signer gets (addresses lower-cased).
    expect(JSON.parse(view.raw)).toMatchObject({
      from: FROM.toLowerCase(),
      to: TO,
      value: '0x1',
    });
    expect(
      buildWalletConnectRequestView({
        ...base,
        method: 'personal_sign',
        signTypeData: 'Hello',
        signReview: reviewEvmSignMessage('Hello'),
      }).raw,
    ).toBe('Hello');
  });

  it('warns about an unreadable message and a blocked signer', () => {
    const opaque = buildWalletConnectRequestView({
      ...base,
      method: 'personal_sign',
      signTypeData: '0x' + 'ab'.repeat(32),
      signReview: {digestSized: true, readable: false},
      signState: 'opaque',
    });
    expect(opaque.warning.level).toBe('danger');
    expect(opaque.warning.reasons[0]).toMatch(/unreadable code/);
    const blocked = buildWalletConnectRequestView({
      ...base,
      method: 'personal_sign',
      signTypeData: '0x' + 'ab'.repeat(32),
      signReview: {digestSized: true, readable: false},
      signState: 'blocked',
    });
    expect(blocked.warning.reasons[0]).toMatch(/Switch off batch sending/);
  });
});

// The approval amount the user may edit: the modal decides whether an edit is
// offered (approvalEdit.offered) and passes the edited request in place of the
// dApp's; the view flags the Amount row and tags an edited one.
describe('approval amount edit', () => {
  const approveOf = (token, amount) => ({
    to: token,
    data: erc20.encodeFunctionData('approve', [SPENDER, amount]),
  });
  const TRON_USDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
  const tronApprove = amount => ({
    visible: true,
    txID: 'ab'.repeat(32),
    raw_data_hex: '0a02',
    raw_data: {
      contract: [
        {
          type: 'TriggerSmartContract',
          parameter: {
            value: {
              owner_address: 'TJCo98saj6WND61g1uuKwJ9GMWMT9WkJFo',
              contract_address: TRON_USDT,
              data: `095ea7b3${'0'.repeat(
                24,
              )}ad0d8b54b3b8a1b6c3f3d0b9e0e7c0f1a2b3c4d5${amount
                .toString(16)
                .padStart(64, '0')}`,
            },
          },
        },
      ],
    },
  });
  const tronView = (amount, approvalEdit, input = {}) =>
    buildWalletConnectRequestView({
      ...base,
      chainId: 'tron:0x2b6653dc',
      nativeCoin: {
        ...nativeCoin,
        chain_name: 'tron',
        chain_display_name: 'Tron',
        symbol: 'TRX',
        chain_symbol: 'TRX',
        decimal: 6,
      },
      coins: [
        {
          symbol: 'USDT',
          name: 'Tether USD',
          chain_name: 'tron',
          type: 'token',
          contractAddress: TRON_USDT,
          decimal: 6,
          icon: 'usdt.png',
        },
      ],
      method: 'tron_signTransaction',
      signTypeData: tronApprove(amount),
      requestReview: reviewTronTransaction(tronApprove(amount), undefined, [
        TRON_USDT.toLowerCase(),
      ]),
      approvalEdit,
      ...input,
    });

  it('flags the Amount row of an approve the user may edit', () => {
    const view = txView(approveOf(USDT, ethers.MaxUint256), {
      approvalEdit: {offered: true, edited: false},
    });
    expect(find(view.details.first, 'Amount')).toEqual({
      key: 'amount',
      label: 'Amount',
      kind: 'amount',
      value: 'Unlimited',
      danger: true,
      edit: 'approval',
    });
  });

  it('offers no edit unless the modal says so', () => {
    const view = txView(approveOf(USDT, ethers.MaxUint256));
    expect(find(view.details.first, 'Amount').edit).toBeUndefined();
  });

  it('shows the edited amount with an Edited tag, and the edited tx as raw', () => {
    const view = txView(approveOf(USDT, 5n * 10n ** 18n), {
      approvalEdit: {offered: true, edited: true},
    });
    expect(find(view.details.first, 'Amount')).toMatchObject({
      value: '5 USDT',
      danger: false,
      edit: 'approval',
      edited: true,
    });
    expect(view.raw).toContain(
      erc20
        .encodeFunctionData('approve', [SPENDER, 5n * 10n ** 18n])
        .slice(-64),
    );
  });

  it('reads an unknown token with the decimals and symbol its contract reported', () => {
    const view = txView(approveOf(FAKE, 5000000n), {
      approvalEdit: {
        offered: true,
        edited: false,
        token: {contract: FAKE, symbol: 'MYS', decimals: 6},
      },
    });
    expect(find(view.details.first, 'Token')).toMatchObject({
      value: 'MYS',
      verified: false,
      icon: null,
    });
    expect(find(view.details.first, 'Amount')).toMatchObject({
      value: '5',
      edit: 'approval',
    });
  });

  it('flags the Amount of a Permit2 PermitSingle', () => {
    const signTypeData = typedPermit2(String(2n ** 160n - 1n));
    const view = buildWalletConnectRequestView({
      ...base,
      method: 'eth_signTypedData_v4',
      signTypeData,
      requestReview: {
        blocked: false,
        ...reviewEvmTypedData(signTypeData, {chainId: CHAIN}),
      },
      approvalEdit: {offered: true, edited: false},
    });
    expect(find(view.details.first, 'Amount')).toMatchObject({
      value: 'Unlimited',
      edit: 'approval',
    });
  });

  it('shows a Tron approval amount in token units, flagged when offered', () => {
    const view = tronView(5000000n, {offered: true, edited: true});
    expect(find(view.details.first, 'Amount')).toMatchObject({
      kind: 'amount',
      value: '5 USDT',
      danger: false,
      edit: 'approval',
      edited: true,
    });
  });

  it('shows an unlimited Tron approval as Unlimited', () => {
    const view = tronView(2n ** 256n - 1n, {offered: false});
    expect(find(view.details.first, 'Amount')).toMatchObject({
      value: 'Unlimited',
      danger: true,
    });
    expect(find(view.details.first, 'Amount').edit).toBeUndefined();
  });

  it('shows a Tron approval of a contract the wallet does not know', () => {
    const unknown = amount => ({
      coins: [],
      requestReview: reviewTronTransaction(tronApprove(amount)),
    });
    const maybeNft = tronView(1234n, undefined, unknown(1234n));
    expect(find(maybeNft.details.first, 'Amount / Token ID')).toMatchObject({
      kind: 'amount',
      value: '1234',
      danger: false,
    });
    expect(maybeNft.warning.reasons.join(' ')).toMatch(/transfer this NFT/);
    const all = 2n ** 256n - 1n;
    expect(
      find(
        tronView(all, undefined, unknown(all)).details.first,
        'Amount / Token ID',
      ),
    ).toMatchObject({value: 'Unlimited', danger: true});
    // Its contract said that it is a normal token with 6 decimals.
    const token = {contract: TRON_USDT, symbol: 'MYS', decimals: 6};
    expect(
      find(
        tronView(5000000n, {offered: true, token}, unknown(5000000n)).details
          .first,
        'Amount',
      ),
    ).toMatchObject({value: '5', edit: 'approval'});
  });

  it('never flags a call inside a batch', () => {
    const batchReview = reviewWalletSendCalls(
      {
        from: FROM,
        chainId: '0x38',
        calls: [{...approveOf(USDT, ethers.MaxUint256), value: '0x0'}],
      },
      {chainId: CHAIN, account: FROM},
    );
    const view = buildWalletConnectRequestView({
      ...base,
      method: 'wallet_sendCalls',
      batchReview,
      approvalEdit: {offered: true, edited: false},
    });
    expect(find(view.calls[0].details.first, 'Amount').edit).toBeUndefined();
  });
});

// Tron charges a failed transaction: the screen shows the exact fee
// (service/walletConnectNetworkFee) and Confirm is blocked when the wallet
// cannot pay it.
describe('Tron network fee', () => {
  const tronCoin = {
    ...nativeCoin,
    chain_name: 'tron',
    chain_display_name: 'Tron',
    symbol: 'TRX',
    chain_symbol: 'TRX',
    decimal: 6,
    currencyRate: '0.3',
  };
  const approveFee = (overrides = {}) => ({
    type: 'TriggerSmartContract',
    feeSun: 9976400,
    totalSun: 9976400,
    balanceSun: 7183500,
    feeLimitSun: 150000000,
    activationSun: 0,
    energy: {
      needed: 99764,
      byContract: 0,
      byStake: 0,
      burned: 99764,
      priceSun: 100,
    },
    bandwidth: {bytes: 345, burnedSun: 0},
    problem: 'balance',
    ...overrides,
  });
  const tronView = (networkFee, extra = {}) =>
    buildWalletConnectRequestView({
      ...base,
      chainId: 'tron:0x2b6653dc',
      nativeCoin: tronCoin,
      coins: [],
      method: 'tron_sendTransaction',
      signTypeData: {
        raw_data: {
          contract: [{type: 'TriggerSmartContract', parameter: {value: {}}}],
        },
      },
      requestReview: {level: 'none', reasons: [], rows: [], blocked: false},
      networkFee,
      ...extra,
    });

  it('shows the exact fee and refuses a wallet that cannot pay it', () => {
    const view = tronView({requestId: 7, state: 'ready', fee: approveFee()});
    expect(view.networkFee).toEqual({
      state: 'ready',
      native: '9.9764',
      note: 'Fee limit 150 TRX',
      problem: 'balance',
    });
    expect(view.warning.level).toBe('danger');
    expect(view.warning.reasons).toEqual([
      'Not enough TRX: this transaction needs 9.9764 TRX with its network fee, and this wallet has 7.1835 TRX. On Tron a transaction that runs out of TRX fails and still burns the TRX it used.',
    ]);
  });

  it('shows the fee without a warning when the wallet can pay it', () => {
    const view = tronView({
      requestId: 7,
      state: 'ready',
      fee: approveFee({balanceSun: 20000000, problem: null}),
    });
    expect(view.networkFee).toMatchObject({native: '9.9764', problem: null});
    expect(view.warning).toEqual({level: 'none', reasons: []});
  });

  it('explains a fee limit below what the call needs', () => {
    const view = tronView({
      requestId: 7,
      state: 'ready',
      fee: approveFee({
        feeLimitSun: 5000000,
        balanceSun: 100000000,
        problem: 'fee_limit',
      }),
    });
    expect(view.warning.reasons).toEqual([
      'The site set a fee limit of 5 TRX, but this transaction needs 9.9764 TRX of energy. It would fail and still burn up to 5 TRX.',
    ]);
  });

  it('says when energy and bandwidth cover it', () => {
    const view = tronView({
      requestId: 7,
      state: 'ready',
      fee: approveFee({feeSun: 0, totalSun: 0, problem: null, balanceSun: 1}),
    });
    expect(view.networkFee).toMatchObject({
      native: '0',
      note: 'Covered by your energy and bandwidth',
    });
  });

  it('names what the chain takes for a memo', () => {
    const view = tronView({
      requestId: 7,
      state: 'ready',
      fee: approveFee({memoSun: 1000000, problem: null, feeLimitSun: null}),
    });
    expect(view.networkFee.note).toBe('Includes 1 TRX for the memo');
  });

  it('names the account activation in a TRX send', () => {
    const view = tronView({
      requestId: 7,
      state: 'ready',
      fee: approveFee({
        type: 'TransferContract',
        feeSun: 1100000,
        totalSun: 1600000,
        balanceSun: 5000000,
        feeLimitSun: null,
        activationSun: 1100000,
        problem: null,
      }),
    });
    expect(view.networkFee).toMatchObject({
      native: '1.1',
      note: "Includes 1.1 TRX to activate the receiver's account",
    });
  });

  it('warns, without blocking, when the fee could not be worked out', () => {
    for (const state of ['failed', 'unavailable']) {
      const view = tronView({requestId: 7, state, fee: null});
      expect(view.networkFee).toEqual({
        state,
        native: null,
        note: 'Could not be worked out',
        problem: null,
      });
      expect(view.warning.level).toBe('warn');
      expect(view.warning.reasons[0]).toMatch(
        /^The network fee could not be worked out\. On Tron/,
      );
    }
  });

  it('is checking while the answer is missing or for another request', () => {
    for (const networkFee of [
      undefined,
      {requestId: 8, state: 'ready', fee: approveFee()},
    ]) {
      const view = tronView(networkFee);
      expect(view.networkFee).toEqual({
        state: 'loading',
        native: null,
        note: 'Checking…',
        problem: null,
      });
      expect(view.warning.level).toBe('none');
    }
  });

  it('has no fee card for a signature', () => {
    expect(typedView(typedPermit2('1')).networkFee).toBeNull();
  });

  it('holds Confirm while checking and blocks it on a problem', () => {
    const gate = networkFee =>
      getWalletConnectNetworkFeeGate({
        requestId: 7,
        method: 'tron_sendTransaction',
        networkFee,
      });
    expect(gate(undefined)).toEqual({pending: true, blocked: false});
    expect(gate({requestId: 8, state: 'ready', fee: approveFee()})).toEqual({
      pending: true,
      blocked: false,
    });
    expect(gate({requestId: 7, state: 'ready', fee: approveFee()})).toEqual({
      pending: false,
      blocked: true,
    });
    expect(
      gate({requestId: 7, state: 'ready', fee: approveFee({problem: null})}),
    ).toEqual({pending: false, blocked: false});
    expect(gate({requestId: 7, state: 'failed', fee: null})).toEqual({
      pending: false,
      blocked: false,
      warning: expect.stringContaining('could not be worked out'),
    });
    expect(
      getWalletConnectNetworkFeeGate({
        requestId: 7,
        method: 'personal_sign',
        networkFee: undefined,
      }),
    ).toEqual({pending: false, blocked: false});
  });
});

describe('EVM network fee', () => {
  const GWEI = 1000000000n;
  // BSC without EIP-1559 fee data: the network gas price, 3 gwei.
  const legacy = {
    gasNeeded: '21000',
    gasPrice: String(3n * GWEI),
    maxFeePerGas: null,
    maxPriorityFeePerGas: null,
    balanceWei: String(15n * 10n ** 17n),
  };
  const answer = (fee, requestId = 7) => ({requestId, state: 'ready', fee});
  const evmView = (networkFee, params = {}, extra = {}) =>
    txView({to: TO, value: '0x0', ...params}, {networkFee, ...extra});
  const gateOf = (networkFee, params = {}, extra = {}) =>
    getWalletConnectNetworkFeeGate({
      requestId: 7,
      method: 'eth_sendTransaction',
      networkFee,
      evmReview: reviewEvmWalletConnectTx(
        {from: FROM, gas: '0x5208', to: TO, value: '0x0', ...params},
        {chainId: CHAIN},
      ),
      ...extra,
    });

  it('shows the fee the signer will pay', () => {
    const view = evmView(answer(legacy));
    expect(view.networkFee).toEqual({
      state: 'ready',
      native: '0.000063',
      note: null,
      problem: null,
    });
    expect(view.warning).toEqual({level: 'none', reasons: []});
    expect(gateOf(answer(legacy))).toEqual({pending: false, blocked: false});
  });

  it('shows the likely EIP-1559 fee and the most it can cost', () => {
    const view = evmView(
      answer({
        ...legacy,
        gasPrice: String(30n * GWEI),
        maxFeePerGas: String(62n * GWEI),
        maxPriorityFeePerGas: String(2n * GWEI),
        baseFeePerGas: String(30n * GWEI),
      }),
    );
    expect(view.networkFee).toMatchObject({
      native: '0.000672',
      note: 'Up to 0.001302 BNB',
    });
  });

  it('rounds the amount up to six significant digits', () => {
    const view = evmView(answer({...legacy, gasPrice: '1234567891'}));
    expect(view.networkFee.native).toBe('0.000025926');
  });

  it('blocks a wallet that cannot pay the value and the fee', () => {
    const value = '0x' + (15n * 10n ** 17n).toString(16);
    const view = evmView(answer(legacy), {value});
    expect(view.networkFee.problem).toBe('balance');
    expect(view.warning.level).toBe('danger');
    expect(view.warning.reasons).toContain(
      'Not enough BNB: this transaction needs up to 1.500063 BNB with its network fee, and this wallet has 1.5 BNB.',
    );
    expect(gateOf(answer(legacy), {value})).toEqual({
      pending: false,
      blocked: true,
    });
  });

  it('blocks a gas limit below what the transaction needs', () => {
    const fee = {...legacy, gasNeeded: '46000'};
    const view = evmView(answer(fee));
    expect(view.networkFee.problem).toBe('gas_limit');
    expect(view.warning.reasons).toContain(
      'The gas limit of 21,000 is below the 46,000 this transaction needs. It would run out of gas, fail and still cost up to 0.000063 BNB.',
    );
    expect(gateOf(answer(fee))).toEqual({pending: false, blocked: true});
  });

  it('prices the saved Advanced settings and checks the balance against them', () => {
    const customFee = {
      overrides: {gasPrice: String(10n * GWEI)},
      high: false,
      changed: true,
    };
    const fee = {...legacy, balanceWei: String(100000n * GWEI)};
    const view = evmView(answer(fee), {}, {customFee});
    expect(view.networkFee).toMatchObject({
      native: '0.00021',
      note: 'Custom',
      problem: 'balance',
    });
    expect(gateOf(answer(fee))).toEqual({pending: false, blocked: false});
    expect(gateOf(answer(fee), {}, {customFee})).toEqual({
      pending: false,
      blocked: true,
    });
    const high = evmView(
      answer(legacy),
      {},
      {customFee: {...customFee, high: true}},
    );
    expect(high.networkFee.note).toBe('Custom · well above the network fee');
  });

  it('shows the gas settings and the nonce that are signed', () => {
    const feeRows = extra =>
      evmView(
        answer(legacy),
        {nonce: '0x9', gasPrice: '0x3b9aca00'},
        extra,
      ).details.more.filter(({label}) => /Gas|Nonce/.test(label));
    expect(feeRows()).toEqual([
      expect.objectContaining({label: 'Gas limit', value: '21000'}),
      expect.objectContaining({label: 'Nonce (set by the site)', value: '9'}),
      expect.objectContaining({
        label: 'Gas price (set by the site)',
        value: '1 gwei',
      }),
    ]);
    const customFee = {overrides: {nonce: '5', gasPrice: String(10n * GWEI)}};
    expect(feeRows({customFee})).toEqual([
      expect.objectContaining({label: 'Gas limit', value: '21000'}),
      expect.objectContaining({label: 'Nonce (set by you)', value: '5'}),
      expect.objectContaining({
        label: 'Gas price (set by you)',
        value: '10 gwei',
      }),
    ]);
  });

  it("falls back to the site's own limit and price when the nodes fail", () => {
    const view = evmView(
      {requestId: 7, state: 'failed', fee: null},
      {
        gasPrice: String(5n * GWEI),
      },
    );
    expect(view.networkFee).toEqual({
      state: 'failed',
      native: '0.000105',
      note: 'Max set by the site',
      problem: null,
    });
    const unknown = evmView({requestId: 7, state: 'failed', fee: null});
    expect(unknown.networkFee).toEqual({
      state: 'failed',
      native: null,
      note: 'Could not be worked out',
      problem: null,
    });
    // On EVM a transaction the wallet cannot pay is refused, not charged.
    expect(unknown.warning.level).toBe('none');
    expect(gateOf({requestId: 7, state: 'failed', fee: null})).toEqual({
      pending: false,
      blocked: false,
    });
  });

  it('is checking until the answer for this request arrives', () => {
    expect(evmView(undefined).networkFee).toEqual({
      state: 'loading',
      native: null,
      note: 'Checking…',
      problem: null,
    });
    expect(gateOf(answer(legacy, 8))).toEqual({pending: true, blocked: false});
  });
});

// wallet_sendCalls is one execute() the wallet sends to its own account,
// priced with the gas limit and price the batch signer sets; the balance must
// cover the calls' values and the fee.
describe('wallet_sendCalls network fee', () => {
  const GWEI = 1000000000n;
  const BNB = 10n ** 18n;
  const oneBnb = {to: TO, value: '0x' + BNB.toString(16)};
  const batchReview = reviewWalletSendCalls(
    {from: FROM, chainId: '0x38', calls: [oneBnb, oneBnb]},
    {chainId: CHAIN, account: FROM},
  );
  const fee = {
    gasNeeded: '100000',
    gasPrice: String(3n * GWEI),
    balanceWei: String(3n * BNB),
    signer: {gasLimit: '200000', gasPrice: String(3n * GWEI)},
  };
  const input = networkFee => ({
    ...base,
    method: 'wallet_sendCalls',
    batchReview,
    networkFee,
  });
  const answer = (changes = {}) => ({
    requestId: 7,
    state: 'ready',
    fee: {...fee, ...changes},
  });
  const viewOf = networkFee => buildWalletConnectRequestView(input(networkFee));
  const gateOf = networkFee =>
    getWalletConnectNetworkFeeGate(input(networkFee));

  it('shows the fee of the one batch transaction', () => {
    const view = viewOf(answer());
    expect(view.networkFee).toEqual({
      state: 'ready',
      native: '0.0003',
      note: 'Up to 0.0006 BNB',
      problem: null,
    });
    expect(view.canEditFees).toBe(false);
    expect(gateOf(answer())).toEqual({pending: false, blocked: false});
  });

  it('blocks a wallet that cannot pay the calls and the fee', () => {
    const low = answer({balanceWei: String(2n * BNB)});
    const view = viewOf(low);
    expect(view.networkFee.problem).toBe('balance');
    expect(view.warning.reasons).toContain(
      'Not enough BNB: this transaction needs up to 2.0006 BNB with its network fee, and this wallet has 2 BNB.',
    );
    expect(gateOf(low)).toEqual({pending: false, blocked: true});
  });

  it('warns when the batch uses far more gas than most transactions', () => {
    const view = viewOf(
      answer({
        gasNeeded: '2500000',
        signer: {...fee.signer, gasLimit: '2600000'},
      }),
    );
    expect(view.warning).toEqual({
      level: 'warn',
      reasons: [
        'This batch uses about 2,500,000 gas, far more than most transactions need. You pay for the gas used.',
      ],
    });
  });

  it('waits for the answer, and blocks nothing when there is none', () => {
    expect(viewOf(undefined).networkFee.state).toBe('loading');
    expect(gateOf(undefined)).toEqual({pending: true, blocked: false});
    const failed = {requestId: 7, state: 'failed', fee: null};
    expect(viewOf(failed).networkFee).toEqual({
      state: 'failed',
      native: null,
      note: 'Could not be worked out',
      problem: null,
    });
    expect(gateOf(failed)).toEqual({pending: false, blocked: false});
  });
});

describe('Solana network fee', () => {
  const WALLET = 'H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS';
  const solanaFee = overrides => ({
    feeLamports: '5200',
    sendsLamports: '0',
    totalLamports: '5200',
    balanceLamports: '1000000000',
    paidBySite: false,
    problem: null,
    ...overrides,
  });
  const solanaView = networkFee =>
    buildWalletConnectRequestView({
      ...base,
      chainId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
      nativeCoin: {
        ...nativeCoin,
        chain_name: 'solana',
        chain_display_name: 'Solana',
        symbol: 'SOL',
        chain_symbol: 'SOL',
        decimal: 9,
        address: WALLET,
      },
      coins: [],
      method: 'solana_signAndSendTransaction',
      signTypeData: {transaction: 'AAA'},
      requestReview: {
        level: 'none',
        reasons: [],
        blocked: false,
        rows: [
          {label: 'Fee payer', value: WALLET},
          {label: 'Network fee (max)', value: '0.0000052 SOL'},
        ],
      },
      networkFee,
    });
  const gateOf = networkFee =>
    getWalletConnectNetworkFeeGate({
      requestId: 7,
      method: 'solana_signAndSendTransaction',
      networkFee,
    });

  it('shows the fee in its own card, not as a Details row', () => {
    const view = solanaView({requestId: 7, state: 'ready', fee: solanaFee()});
    expect(view.networkFee).toEqual({
      state: 'ready',
      native: '0.0000052',
      note: null,
      problem: null,
    });
    expect(labels(view.details.first)).not.toContain('Network fee (max)');
    expect(labels(view.details.first)).toContain('Fee payer');
  });

  it('says when the site pays the fee', () => {
    const view = solanaView({
      requestId: 7,
      state: 'ready',
      fee: solanaFee({feeLamports: '0', totalLamports: '0', paidBySite: true}),
    });
    expect(view.networkFee).toMatchObject({
      native: null,
      note: 'Paid by the site',
    });
  });

  it('blocks a wallet that cannot pay the fee and the SOL it sends', () => {
    const fee = solanaFee({
      sendsLamports: '1000000',
      totalLamports: '1005200',
      balanceLamports: '4000',
      problem: 'balance',
    });
    const view = solanaView({requestId: 7, state: 'ready', fee});
    expect(view.warning.level).toBe('danger');
    expect(view.warning.reasons).toContain(
      'Not enough SOL: this transaction needs at least 0.0010052 SOL with its network fee, and this wallet has 0.000004 SOL.',
    );
    expect(gateOf({requestId: 7, state: 'ready', fee})).toEqual({
      pending: false,
      blocked: true,
    });
  });

  it('holds Confirm while checking and lets a failed check through', () => {
    expect(gateOf(undefined)).toEqual({pending: true, blocked: false});
    const failed = {requestId: 7, state: 'failed', fee: null};
    expect(gateOf(failed)).toEqual({pending: false, blocked: false});
    expect(solanaView(failed).networkFee).toMatchObject({
      native: null,
      note: 'Could not be worked out',
    });
    expect(solanaView(failed).warning.level).toBe('none');
  });
});

// Requests the wallet only signs: the site decides whether to send them.
describe('network fee of a request that is only signed', () => {
  const NOTE = 'Charged only if the site sends it';
  const FAILS = 'You can still sign it, but it fails if the site sends it now.';
  const ready = fee => ({requestId: 7, state: 'ready', fee});
  const sol = {
    feeLamports: '5200',
    sendsLamports: '0',
    totalLamports: '5200',
    balanceLamports: '4000',
    paidBySite: false,
    problem: null,
  };
  const viewOf = (method, networkFee, extra) =>
    buildWalletConnectRequestView({
      ...base,
      chainId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
      nativeCoin: {chain_name: 'solana', chain_symbol: 'SOL', decimal: 9},
      coins: [],
      method,
      networkFee,
      ...extra,
    });
  const gateOf = (method, networkFee, extra) =>
    getWalletConnectNetworkFeeGate({
      requestId: 7,
      method,
      networkFee,
      ...extra,
    });

  it.each(['solana_signTransaction', 'solana_signAllTransactions'])(
    'says so on %s, not when the wallet sends',
    method => {
      expect(viewOf(method, ready(sol)).networkFee.note).toBe(NOTE);
      expect(
        viewOf('solana_signAndSendTransaction', ready(sol)).networkFee.note,
      ).toBeNull();
    },
  );

  it('adds it to the note an EVM fee already has', () => {
    const evmReview = reviewEvmWalletConnectTx(
      {from: FROM, gas: '0x5208', to: TO, value: '0x0'},
      {chainId: CHAIN},
    );
    const fee = {
      gasNeeded: '21000',
      gasPrice: '3000000000',
      maxFeePerGas: '6000000000',
      maxPriorityFeePerGas: '1000000000',
      baseFeePerGas: '2500000000',
      balanceWei: '1500000000000000000',
    };
    const noteOf = method =>
      viewOf(method, ready(fee), {
        chainId: CHAIN,
        nativeCoin,
        evmReview,
      }).networkFee.note;
    const sent = noteOf('eth_sendTransaction');
    expect(sent).toMatch(/^Up to /);
    expect(noteOf('eth_signTransaction')).toBe(`${sent} · ${NOTE}`);
  });

  it('adds nothing when there is no fee to charge', () => {
    const note = fee =>
      viewOf('tron_signTransaction', ready(fee), {
        chainId: 'tron:0x2b6653dc',
        nativeCoin: {chain_name: 'tron', chain_symbol: 'TRX', decimal: 6},
      }).networkFee.note;
    expect(note({feeSun: 0, problem: null})).toBe(
      'Covered by your energy and bandwidth',
    );
    expect(note({feeSun: 345000, problem: null})).toBe(NOTE);
    expect(
      viewOf(
        'solana_signTransaction',
        ready({...sol, feeLamports: '0', paidBySite: true}),
      ).networkFee.note,
    ).toBe('Paid by the site');
  });

  it('asks for the tick instead of blocking when the balance is too low', () => {
    const short = ready({...sol, problem: 'balance'});
    expect(gateOf('solana_signTransaction', short)).toMatchObject({
      pending: false,
      blocked: false,
      needsAcknowledgement: true,
    });
    expect(gateOf('solana_signAndSendTransaction', short)).toEqual({
      pending: false,
      blocked: true,
    });
    const reasonOf = method => viewOf(method, short).warning;
    expect(reasonOf('solana_signTransaction').level).toBe('danger');
    expect(reasonOf('solana_signTransaction').reasons[0]).toMatch(
      /^Not enough SOL: .* You can still sign it, but it fails if the site sends it now\.$/,
    );
    expect(reasonOf('solana_signAndSendTransaction').reasons[0]).not.toContain(
      FAILS,
    );
  });

  it('still blocks a gas limit or fee limit that is too low', () => {
    expect(
      gateOf('tron_signTransaction', ready({problem: 'fee_limit'})),
    ).toEqual({pending: false, blocked: true});
    expect(
      gateOf(
        'eth_signTransaction',
        ready({
          gasNeeded: '50000',
          gasPrice: '3000000000',
          maxFeePerGas: null,
          maxPriorityFeePerGas: null,
          balanceWei: '1500000000000000000',
        }),
        {
          evmReview: reviewEvmWalletConnectTx(
            {from: FROM, gas: '0x5208', to: TO, value: '0x0'},
            {chainId: CHAIN},
          ),
        },
      ),
    ).toEqual({pending: false, blocked: true});
  });
});

describe('a preview that fails', () => {
  const failed = {
    requestId: 7,
    state: 'ready',
    result: {status: 'reverted', error: 'x', changes: []},
    tokenMeta: {},
  };
  const fromRequest =
    'From the request, not simulated. Other tokens may also move.';

  it('keeps the coin a contract creation sends on the card and in Details', () => {
    const view = txView(
      {data: '0x6001600055', value: '0x8ac7230489e80000'},
      {simulation: failed},
    );
    expect(view.assets).toMatchObject({
      state: 'ready',
      simulated: false,
      note: `${REVERTED_NOTE} ${fromRequest}`,
    });
    expect(view.assets.items).toHaveLength(1);
    expect(view.assets.items[0]).toMatchObject({
      direction: 'out',
      amount: '10',
      symbol: 'BNB',
    });
    expect(find(view.details.first, 'Value')).toMatchObject({
      value: expect.stringContaining('10'),
    });
  });

  it('keeps a token transfer on the card', () => {
    const view = txView(
      {to: USDT, data: erc20.encodeFunctionData('transfer', [TO, 5n])},
      {simulation: failed},
    );
    expect(view.assets.items[0]).toMatchObject({
      direction: 'out',
      symbol: 'USDT',
    });
  });

  it('is not used as a reason to trust a call the wallet cannot read', () => {
    const view = txView({to: FAKE, data: '0x3593564c00'}, {simulation: failed});
    expect(view.warning.reasons).toContain(UNDECODABLE_CALLDATA_WARNING);
  });

  const tronView = (contract, simulation = failed) => {
    const signTypeData = {visible: true, raw_data: {contract: [contract]}};
    return buildWalletConnectRequestView({
      ...base,
      chainId: 'tron:0x2b6653dc',
      nativeCoin: {
        chain_name: 'tron',
        chain_symbol: 'TRX',
        symbol: 'TRX',
        type: 'coin',
        decimal: 6,
        address: 'TNXoiAJ3dct8Fjg4M9fkLFh9S2v9TXc32G',
      },
      coins: [],
      method: 'tron_signTransaction',
      signTypeData,
      requestReview: reviewTronTransaction(signTypeData),
      simulation,
    });
  };

  it('keeps a TRC-10 send on the card', () => {
    const view = tronView({
      type: 'TransferAssetContract',
      parameter: {
        value: {
          owner_address: 'TNXoiAJ3dct8Fjg4M9fkLFh9S2v9TXc32G',
          to_address: 'TBXSw8fM4jpQkGc6zZjsVABFpVN7UvXPdV',
          asset_name: '1002000',
          amount: 5,
        },
      },
    });
    expect(view.assets.items[0]).toMatchObject({
      direction: 'out',
      amount: '5 (raw)',
      symbol: '1002000',
    });
  });

  const solCoin = {
    chain_name: 'solana',
    chain_symbol: 'SOL',
    symbol: 'SOL',
    type: 'coin',
    decimal: 9,
    currencyRate: '100',
  };
  const solanaView = result =>
    buildWalletConnectRequestView({
      ...base,
      chainId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
      nativeCoin: solCoin,
      coins: [solCoin],
      method: 'solana_signAllTransactions',
      requestReview: {level: 'none', reasons: [], rows: []},
      simulation: {...failed, result},
    });

  it('shows what the other Solana transactions take beside one that fails', () => {
    const view = solanaView({
      status: 'success',
      error: null,
      changes: [
        {asset: {type: 'native', contract: null}, delta: '-50000000000'},
      ],
      failed: [2],
    });
    expect(view.assets.items[0]).toMatchObject({
      direction: 'out',
      amount: '50',
    });
    expect(view.assets.note).toBe(
      'Transaction 2 fails in the preview, but it could still go through when it is sent.',
    );
  });

  it('says that several Solana transactions are added up without what comes in', () => {
    const out = {
      status: 'success',
      error: null,
      changes: [
        {asset: {type: 'native', contract: null}, delta: '-50000000000'},
      ],
      lossesOnly: true,
    };
    expect(solanaView(out).assets.note).toBe(SEPARATE_TRANSACTIONS_NOTE);
    expect(solanaView({...out, failed: [2]}).assets.note).toBe(
      `Transaction 2 fails in the preview, but it could still go through when it is sent. ${SEPARATE_TRANSACTIONS_NOTE}`,
    );
    expect(solanaView({...out, changes: []}).assets.note).toBe(
      'Nothing leaves this wallet in these transactions. Approvals and permission changes are not shown here.',
    );
  });

  it('names staked SOL apart from the SOL in the wallet', () => {
    const view = solanaView({
      status: 'success',
      error: null,
      changes: [
        {
          asset: {type: 'stake', contract: null, decimals: 9},
          delta: '-7000000000',
        },
      ],
    });
    expect(view.assets.items[0]).toMatchObject({
      direction: 'out',
      amount: '7',
      symbol: 'staked SOL',
      fiat: '$700.00',
      verified: true,
    });
  });
});

// These networks refuse a transaction that cannot pay, so the fee is only
// shown. TON is the exception.
describe('network fee of Aptos, Polkadot, Tezos and TON', () => {
  const NETWORKS = {
    aptos: {symbol: 'APT', decimal: 8},
    polkadot: {symbol: 'DOT', decimal: 10},
    tezos: {symbol: 'XTZ', decimal: 6},
    ton: {symbol: 'TON', decimal: 9},
  };
  const viewOf = (method, networkFee) => {
    const chain = method.split('_')[0];
    const {symbol, decimal} = NETWORKS[chain];
    const coin = {
      chain_name: chain,
      chain_symbol: symbol,
      symbol,
      type: 'coin',
      decimal,
      currencyRate: '4',
    };
    return buildWalletConnectRequestView({
      ...base,
      chainId: `${chain}:1`,
      nativeCoin: coin,
      coins: [coin],
      method,
      signTypeData: {},
      requestReview: {level: 'none', reasons: [], rows: [], blocked: false},
      networkFee,
    });
  };
  const ready = fee => ({requestId: 7, state: 'ready', fee});

  it.each([
    ['aptos_signAndSubmitTransaction', '1200', '0.000012'],
    ['polkadot_signTransaction', '159154905', '0.0159155'],
    ['tezos_send', '64650', '0.06465'],
    ['ton_sendMessage', '2715100', '0.0027151'],
  ])('shows the fee of %s', (method, feeUnits, native) => {
    const view = viewOf(method, ready({feeUnits}));
    expect(view.networkFee).toMatchObject({state: 'ready', native});
    expect(view.networkFee.note).toMatch(/^Estimate/);
    expect(view.warning.level).toBe('none');
    expect(view.nativeRate).toBe('4');
  });

  it('says so when the wallet only signs', () => {
    for (const method of [
      'aptos_signTransaction',
      'polkadot_signTransaction',
    ]) {
      expect(viewOf(method, ready({feeUnits: '1200'})).networkFee.note).toMatch(
        /Charged only if the site sends it/,
      );
    }
    expect(
      viewOf('ton_sendMessage', ready({feeUnits: '1200'})).networkFee.note,
    ).not.toMatch(/only if the site/);
  });

  describe('a TON request the wallet cannot pay', () => {
    const gateOf = networkFee =>
      getWalletConnectNetworkFeeGate({
        requestId: 7,
        method: 'ton_sendMessage',
        networkFee,
      });

    it('holds Confirm and says what is missing', () => {
      const networkFee = ready({
        feeUnits: '2715100',
        totalUnits: '1002715100',
        balanceUnits: '1000000000',
        problem: 'balance',
      });
      const view = viewOf('ton_sendMessage', networkFee);
      expect(view.warning.level).toBe('danger');
      expect(view.warning.reasons).toEqual([
        'Not enough TON: this request needs 1.0027151 TON with its network fee, and this wallet has 1 TON.',
      ]);
      expect(view.networkFee).toMatchObject({
        native: '0.0027151',
        problem: 'balance',
      });
      expect(gateOf(networkFee)).toEqual({pending: false, blocked: true});
    });

    it('says so without the fee when the amounts alone are too much', () => {
      const networkFee = ready({
        feeUnits: null,
        totalUnits: '100000000000',
        balanceUnits: '1000000000',
        problem: 'balance',
      });
      const view = viewOf('ton_sendMessage', networkFee);
      expect(view.warning.reasons).toEqual([
        'Not enough TON: this request needs 100 TON and the network fee, and this wallet has 1 TON.',
      ]);
      expect(view.networkFee).toMatchObject({
        native: null,
        note: 'Could not be worked out',
      });
      expect(gateOf(networkFee).blocked).toBe(true);
    });

    it('is not one the wallet can pay', () => {
      const networkFee = ready({
        feeUnits: '2715100',
        totalUnits: '3715100',
        balanceUnits: '1000000000',
        problem: null,
      });
      expect(viewOf('ton_sendMessage', networkFee).warning.level).toBe('none');
      expect(gateOf(networkFee)).toEqual({pending: false, blocked: false});
    });
  });

  it('never holds Confirm for a fee that could not be read', () => {
    const failed = {requestId: 7, state: 'failed', fee: null};
    for (const method of ['tezos_send', 'ton_sendMessage']) {
      const view = viewOf(method, failed);
      expect(view.networkFee.native).toBeNull();
      expect(view.warning.level).toBe('none');
      expect(
        getWalletConnectNetworkFeeGate({
          requestId: 7,
          method,
          networkFee: failed,
        }),
      ).toEqual({pending: false, blocked: false});
    }
  });
});

describe("the rate of the network's coin", () => {
  const tx = {from: FROM, to: TO, value: '0x1', gas: '0x5208'};
  const rateOf = extra =>
    buildWalletConnectRequestView({
      ...base,
      method: 'eth_sendTransaction',
      signTypeData: tx,
      evmReview: reviewEvmWalletConnectTx(tx, {chainId: CHAIN}),
      ...extra,
    }).nativeRate;

  it('is the one of the coin in the wallet, never the one of the session', () => {
    const old = {...nativeCoin, currencyRate: '1'};
    expect(rateOf({nativeCoin: old})).toBe('600');
    expect(rateOf({nativeCoin: old, coins: []})).toBeNull();
    // A token of the network is not its coin.
    expect(
      rateOf({
        nativeCoin: old,
        coins: coins.filter(coin => coin.type === 'token'),
      }),
    ).toBeNull();
  });
});

describe('rows a review keeps for Show more', () => {
  it('are not in the first part', () => {
    const view = buildWalletConnectRequestView({
      ...base,
      chainId: 'stellar:pubnet',
      nativeCoin: {chain_name: 'stellar', chain_symbol: 'XLM', decimal: 7},
      coins: [],
      method: 'stellar_signXDR',
      signTypeData: {},
      requestReview: {
        level: 'none',
        reasons: [],
        blocked: false,
        rows: [
          {label: 'Pays', value: '1 XLM'},
          {label: 'Valid until', value: 'No end time', isDetail: true},
        ],
      },
    });
    expect(labels(view.details.first)).toContain('Pays');
    expect(labels(view.details.first)).not.toContain('Valid until');
    expect(find(view.details.more, 'Valid until').value).toBe('No end time');
  });
});

describe('typed data without a domain or message', () => {
  it.each([
    ['Permit', {domain: null}],
    ['TransferWithAuthorization', {domain: null}],
    ['PermitSingle', {message: null}],
  ])('still builds the screen for %s', (primaryType, missing) => {
    const signTypeData = JSON.stringify({
      types: {EIP712Domain: [], [primaryType]: []},
      primaryType,
      domain: {},
      message: {},
      ...missing,
    });
    expect(() => typedView(signTypeData)).not.toThrow();
  });

  it('names no token whose contract is not signed', () => {
    const CHAIN_ID = {name: 'chainId', type: 'uint256'};
    const CONTRACT = {name: 'verifyingContract', type: 'address'};
    const view = domainFields =>
      typedView(
        JSON.stringify({
          types: {
            EIP712Domain: domainFields,
            Permit: [{name: 'value', type: 'uint256'}],
          },
          primaryType: 'Permit',
          domain: {chainId: 56, verifyingContract: USDT},
          message: {value: '5'},
        }),
      ).details.first.find(row => row.label === 'Token');
    expect(view([CHAIN_ID, CONTRACT]).kind).toBe('token');
    expect(view([CHAIN_ID]).value).toBe('contract not named');
  });
});

describe('getWalletConnectWarningKey', () => {
  const one = {requestReview: {reasons: ['Could not check the fee.']}};
  it('stays the same while the warning does', () => {
    expect(getWalletConnectWarningKey(one)).toBe(
      getWalletConnectWarningKey({
        requestReview: {reasons: [...one.requestReview.reasons], rows: [1]},
      }),
    );
  });

  it.each([
    ['another reason', {requestReview: {reasons: ['It charges a fee.']}}],
    [
      'a Tron fee that could not be worked out',
      {
        ...one,
        networkFeeGate: getWalletConnectNetworkFeeGate({
          method: 'tron_signTransaction',
          requestId: 1,
          networkFee: {requestId: 1, state: 'unavailable'},
        }),
      },
    ],
    [
      'a warning of the fee check',
      {...one, evmReview: {risk: {reasons: ['x']}}},
    ],
    [
      'a warning of a call in a batch',
      {...one, batchReview: {calls: [{risk: {reasons: ['x']}}]}},
    ],
    [
      'a balance that is too low',
      {...one, networkFeeGate: {needsAcknowledgement: true}},
    ],
  ])('changes with %s', (_name, next) => {
    expect(getWalletConnectWarningKey(next)).not.toBe(
      getWalletConnectWarningKey(one),
    );
  });
  it('changes when the amounts of a too-low balance change', () => {
    const keyOf = fee =>
      getWalletConnectWarningKey({
        ...one,
        networkFeeGate: getWalletConnectNetworkFeeGate({
          method: 'solana_signTransaction',
          requestId: 1,
          networkFee: {requestId: 1, state: 'ready', fee},
        }),
      });
    const short = {
      feeLamports: '5200',
      sendsLamports: '0',
      totalLamports: '5200',
      balanceLamports: '4000',
      paidBySite: false,
      problem: 'balance',
    };
    expect(keyOf(short)).toBe(keyOf({...short}));
    expect(keyOf({...short, totalLamports: '9200'})).not.toBe(keyOf(short));
    // The warning shows the total and the balance only.
    expect(keyOf({...short, feeLamports: '200', sendsLamports: '5000'})).toBe(
      keyOf(short),
    );
  });
});
