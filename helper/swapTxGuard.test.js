/**
 * In-app swaps: the transaction a provider built may spend only what the swap
 * screen shows, may not call the wallet's own account and may not give access
 * to its tokens.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/swapTxGuard.test.js
 */
import {Interface, id} from 'ethers';
import {
  PERMIT2_ADDRESS,
  refuseChangedTronSwap,
  refuseMissingPayout,
  refuseSolanaSwapOutflows,
  refuseSwapOutflows,
  refuseTronSwapOutflows,
  refuseUnpaidEvmSwap,
  refuseUnpaidTronSwap,
  refuseUnsafeEvmSwap,
  requirePermit2,
  refuseUnsafeTronRawSwap,
  refuseUnsafeTronSwapCall,
} from 'dok-wallet-blockchain-networks/helper/swapTxGuard';

const FROM = '0x1111111111111111111111111111111111111111';
const ROUTER = '0x2222222222222222222222222222222222222222';
const TOKEN = '0x3333333333333333333333333333333333333333';
const OTHER = '0x4444444444444444444444444444444444444444';
const word = value => BigInt(value).toString(16).padStart(64, '0');
const addressWord = address => address.slice(2).padStart(64, '0');
const call = (selector, ...words) => `0x${selector}${words.join('')}`;
const SWAP_CALL = call('12aa3caf', word(1), word(2));

const evm =
  (swapData, extra = {}) =>
  () =>
    refuseUnsafeEvmSwap({
      swapData: {to: ROUTER, data: SWAP_CALL, value: '0x0', ...swapData},
      from: FROM,
      amount: '1.5',
      ...extra,
    });
const ofToken = {contractAddress: TOKEN, decimal: 6};

describe('refuseUnsafeEvmSwap', () => {
  it('lets a coin swap send up to the amount shown', () => {
    expect(evm({value: '1500000000000000000'})).not.toThrow();
    expect(evm({value: '0x14d1120d7b160000'})).not.toThrow();
  });

  it('refuses a coin swap that sends more than the amount shown', () => {
    expect(evm({value: '1500000000000000001'})).toThrow(/more than the amount/);
  });

  it('refuses a token swap that also sends coins', () => {
    expect(evm({value: '0x0'}, ofToken)).not.toThrow();
    expect(evm({value: '1'}, ofToken)).toThrow(/does not show/);
  });

  it('refuses a call to the wallet’s own account, the zero address or nothing', () => {
    expect(evm({to: FROM.toUpperCase().replace('0X', '0x')})).toThrow(
      /your own account/,
    );
    expect(evm({to: `0x${'0'.repeat(40)}`})).toThrow(/zero address/);
    expect(evm({to: undefined})).toThrow(/no contract/);
  });

  it('refuses calls that give access to tokens', () => {
    const approve = call('095ea7b3', addressWord(OTHER), word(1));
    expect(evm({to: TOKEN, data: approve}, ofToken)).toThrow(/approve/);
    const forAll = call('a22cb465', addressWord(OTHER), word(1));
    expect(evm({to: OTHER, data: forAll})).toThrow(/setApprovalForAll/);
    const permit2 = call('87517c45', addressWord(TOKEN), addressWord(OTHER));
    expect(evm({data: permit2})).toThrow(/access to your tokens/);
  });

  it.each([
    ['959b8c3f', 'authorizeOperator'],
    ['62ad1b83', 'operatorSend'],
    ['3177029f', 'approveAndCall'],
    ['1296ee62', 'transferAndCall'],
    ['d8fbe994', 'transferFromAndCall'],
    ['c1d34b89', 'transferFromAndCall'],
    ['8fcbaf0c', 'permit'],
    ['ba087652', 'redeem'],
    ['b460af94', 'withdraw'],
    ['69328dec', 'withdraw'],
    ['42966c68', 'burn'],
    ['79cc6790', 'burnFrom'],
  ])('refuses %s (%s) on any contract', (selector, name) => {
    const data = call(selector, addressWord(OTHER), word(1));
    expect(evm({to: OTHER, data})).toThrow(name);
  });

  it('lets a token swap send at most the amount shown of that token', () => {
    const send = units => call('a9059cbb', addressWord(OTHER), word(units));
    expect(evm({to: TOKEN, data: send(1500000)}, ofToken)).not.toThrow();
    expect(evm({to: TOKEN, data: send(1500001)}, ofToken)).toThrow(
      /other than the one shown, or more of it/,
    );
    // Another token of the wallet, or any token on a coin swap.
    expect(evm({to: OTHER, data: send(1)}, ofToken)).toThrow(/other than/);
    expect(evm({to: TOKEN, data: send(1)})).toThrow(/other than/);
  });

  it('refuses any other call on the token being swapped', () => {
    expect(evm({to: TOKEN, data: SWAP_CALL}, ofToken)).toThrow(/other than/);
  });

  it('refuses call data or a value it cannot read', () => {
    expect(evm({data: '0xzz'})).toThrow(/cannot be read/);
    expect(evm({value: '1e18'})).toThrow(/more than the amount/);
  });

  // Selectors worked out from the signatures, not copied.
  const POSITION_CALLS = [
    ['approveDelegation(address,uint256)', /approveDelegation/],
    ['allow(address,bool)', /calls allow,/],
    [
      'allowBySig(address,address,bool,uint256,uint256,uint8,bytes32,bytes32)',
      /allowBySig/,
    ],
    ['withdrawTo(address,address,uint256)', /withdrawTo/],
    ['withdrawFrom(address,address,address,uint256)', /withdrawFrom/],
    ['setAuthorization(address,bool)', /setAuthorization/],
    [
      'borrow((address,address,address,address,uint256),uint256,uint256,address,address)',
      /calls borrow,/,
    ],
    [
      'withdraw((address,address,address,address,uint256),uint256,uint256,address,address)',
      /calls withdraw,/,
    ],
    [
      'withdrawCollateral((address,address,address,address,uint256),uint256,address,address)',
      /withdrawCollateral/,
    ],
    ['setRelayerApproval(address,address,bool)', /setRelayerApproval/],
    [
      'decreaseLiquidity((uint256,uint128,uint256,uint256,uint256))',
      /decreaseLiquidity/,
    ],
    ['collect((uint256,address,uint128,uint128))', /calls collect,/],
    // Uniswap V4 PositionManager
    ['modifyLiquidities(bytes,uint256)', /modifyLiquidities/],
    // Compound III collateral moved to another account
    ['transferAsset(address,address,uint256)', /transferAsset,/],
    ['transferAssetFrom(address,address,address,uint256)', /transferAssetFrom/],
    // Euler EVC: calls made for the wallet's accounts
    ['batch((address,address,uint256,bytes)[])', /calls batch,/],
    ['call(address,address,uint256,bytes)', /calls call,/],
  ];
  const selectorOf = signature => id(signature).slice(2, 10);

  it.each(POSITION_CALLS)(
    'refuses %s, which reaches the wallet’s positions',
    (signature, name) => {
      const data = call(selectorOf(signature), addressWord(OTHER), word(1));
      expect(evm({to: OTHER, data})).toThrow(name);
    },
  );

  describe('multicall', () => {
    const SWAP_ROUTER = new Interface([
      'function multicall(bytes[] data)',
      'function multicall(uint256 deadline, bytes[] data)',
      'function multicall(bytes32 previousBlockhash, bytes[] data)',
    ]);
    const exactInputSingle = call('04e45aaf', word(1), word(2));
    const decrease = call(
      selectorOf(
        'decreaseLiquidity((uint256,uint128,uint256,uint256,uint256))',
      ),
      word(7),
      word(1),
      word(0),
      word(0),
      word(1),
    );
    const collect = call(
      selectorOf('collect((uint256,address,uint128,uint128))'),
      word(7),
      addressWord(OTHER),
      word(1),
      word(1),
    );
    const multicall = (inner, form = 'multicall(bytes[])', ...args) =>
      SWAP_ROUTER.encodeFunctionData(form, [...args, inner]);

    it('lets a swap through a multicall of swap calls', () => {
      expect(evm({data: multicall([exactInputSingle])})).not.toThrow();
      expect(
        evm({
          data: multicall(
            [exactInputSingle, SWAP_CALL],
            'multicall(uint256,bytes[])',
            1700000000,
          ),
        }),
      ).not.toThrow();
    });

    it.each([
      ['multicall(bytes[])'],
      ['multicall(uint256,bytes[])', 1700000000],
      ['multicall(bytes32,bytes[])', `0x${'ab'.repeat(32)}`],
    ])('checks every call inside %s', (form, ...args) => {
      expect(
        evm({data: multicall([decrease, collect], form, ...args)}),
      ).toThrow(/The swap was stopped: it calls decreaseLiquidity/);
    });

    it('checks the calls of a position manager multicall', () => {
      const modify = call(
        selectorOf('modifyLiquidities(bytes,uint256)'),
        word(64),
        word(1700000000),
        word(0),
      );
      expect(evm({data: multicall([modify])})).toThrow(/modifyLiquidities/);
    });

    it('checks a multicall inside a multicall', () => {
      const nested = multicall([multicall([exactInputSingle, collect])]);
      expect(evm({data: nested})).toThrow(/calls collect,/);
      const approve = call('095ea7b3', addressWord(OTHER), word(1));
      expect(evm({data: multicall([approve])})).toThrow(/approve/);
    });

    it('refuses a token transfer or more of the token inside a multicall', () => {
      const send = units => call('a9059cbb', addressWord(OTHER), word(units));
      expect(evm({data: multicall([send(1)])}, ofToken)).toThrow(
        /other than the one shown/,
      );
      expect(evm({to: TOKEN, data: multicall([send(1)])}, ofToken)).toThrow(
        /other than the one shown/,
      );
    });

    it('refuses a multicall it cannot read', () => {
      expect(
        evm({data: `${multicall([exactInputSingle]).slice(0, 80)}`}),
      ).toThrow(/cannot be read/);
      let deep = exactInputSingle;
      for (let i = 0; i < 4; i++) {
        deep = multicall([deep]);
      }
      expect(evm({data: deep})).toThrow(/cannot be read/);
    });
  });
});

// What a node's simulation says the swap moves (SimResult changes).
describe('refuseSwapOutflows', () => {
  const COIN = {type: 'native', contract: null};
  const SHOWN_TOKEN = {type: 'erc20', contract: TOKEN.toLowerCase()};
  const OTHER_TOKEN = {type: 'erc20', contract: OTHER.toLowerCase()};
  const change = (asset, delta) => ({asset, delta: String(delta)});
  const outflows =
    (changes, extra = {}, status = 'success') =>
    () =>
      refuseSwapOutflows({
        result: {status, changes},
        amount: '1.5',
        ...extra,
      });

  it('lets the coin or token shown leave, up to the amount shown', () => {
    expect(
      outflows([change(COIN, '-1500000000000000000'), change(OTHER_TOKEN, 5)]),
    ).not.toThrow();
    expect(outflows([change(SHOWN_TOKEN, -1500000)], ofToken)).not.toThrow();
  });

  it('refuses more of it than the amount shown', () => {
    expect(outflows([change(COIN, '-1500000000000000001')])).toThrow(
      /The swap was stopped: .*more than the amount shown/,
    );
    expect(outflows([change(SHOWN_TOKEN, -1500001)], ofToken)).toThrow(
      /more than the amount shown/,
    );
  });

  it.each([
    ['another token', OTHER_TOKEN, {}],
    ['an NFT', {type: 'erc721', contract: OTHER, tokenId: '1'}, ofToken],
    ['the coin on a token swap', COIN, ofToken],
  ])('refuses %s leaving the wallet', (_, asset, extra) => {
    expect(outflows([change(asset, -1)], extra)).toThrow(
      /The swap was stopped: .*other than the one shown/,
    );
  });

  it('leaves a reverted run to the call checks', () => {
    expect(outflows([change(OTHER_TOKEN, -1)], {}, 'reverted')).not.toThrow();
  });

  it('refuses a run whose answer cannot be read', () => {
    expect(outflows([], {}, 'unreadable')).toThrow(
      /The swap was stopped: the simulation of it could not be read/,
    );
    expect(() =>
      refuseSwapOutflows({result: {status: 'success'}, amount: '1'}),
    ).toThrow(/could not be read/);
  });

  it('leaves the swap to the call checks without a run', () => {
    expect(() => refuseSwapOutflows({result: null, amount: '1'})).not.toThrow();
  });
});

// The same rules for a Tron swap: TRX has 6 decimals, tokens are TRC-20 and
// their contracts are compared in any Tron address form.
describe('what the swap pays out', () => {
  const PAYOUT = {
    address: FROM,
    symbol: 'USDT',
    amount: '100',
    slippage: 1,
    contractAddress: TOKEN,
    decimal: 6,
  };
  const erc20 = (contract, delta) => ({
    asset: {type: 'erc20', contract},
    delta,
  });
  const run = (changes, extra) => () =>
    refuseUnpaidEvmSwap({
      result: {status: 'success', changes},
      payout: {...PAYOUT, ...extra},
    });

  it.each([
    ['the amount shown', '100000000'],
    ['a little less, inside the slippage', '99200000'],
    ['less a fee the token takes itself', '90000000'],
    ['more', '101000000'],
  ])('accepts %s', (_l, delta) => {
    expect(
      run([erc20(TOKEN.toUpperCase().replace('0X', '0x'), delta)]),
    ).not.toThrow();
  });

  it('adds up what arrives in parts', () => {
    expect(
      run([erc20(TOKEN, '60000000'), erc20(TOKEN, '40000000')]),
    ).not.toThrow();
  });

  it.each([
    ['nothing arrives', []],
    ['another token arrives', [erc20(OTHER, '100000000')]],
    [
      'the coin of the network arrives',
      [{asset: {type: 'native'}, delta: '100000000'}],
    ],
    ['the token leaves', [erc20(TOKEN, '-1')]],
  ])('refuses a swap when %s', (_l, changes) => {
    expect(run(changes)).toThrow(
      `The swap was stopped: the USDT would not arrive at ${FROM}. Choose another provider.`,
    );
  });

  it('refuses less than the slippage allows, with the amounts', () => {
    expect(run([erc20(TOKEN, '89000000')])).toThrow(
      `The swap was stopped: only 89 of the 100 USDT shown would arrive at ${FROM}. Choose another provider.`,
    );
    // 50 % slippage was allowed.
    expect(run([erc20(TOKEN, '46000000')], {slippage: 50})).not.toThrow();
    expect(run([erc20(TOKEN, '44000000')], {slippage: 50})).toThrow(/only 44/);
  });

  it('checks the coin of the network', () => {
    const native = delta =>
      run([{asset: {type: 'native'}, delta}], {
        symbol: 'ETH',
        amount: '1',
        contractAddress: null,
        decimal: 18,
      });
    expect(native('1000000000000000000')).not.toThrow();
    expect(native('500000000000000000')).toThrow(/only 0.5 of the 1 ETH/);
  });

  it('asks only for its arrival without the amount or the digits', () => {
    expect(run([erc20(TOKEN, '1')], {amount: null})).not.toThrow();
    expect(run([erc20(TOKEN, '1')], {decimal: undefined})).not.toThrow();
    expect(run([], {decimal: undefined})).toThrow(/would not arrive/);
    // A token without decimals has its digits: 0.
    expect(run([erc20(TOKEN, '1')], {decimal: 0})).toThrow(/only 1 of the 100/);
  });

  it('does not judge a run that shows nothing, or a swap to another network', () => {
    const payout = PAYOUT;
    for (const result of [null, {status: 'reverted'}]) {
      expect(() => refuseUnpaidEvmSwap({result, payout})).not.toThrow();
    }
    expect(() =>
      refuseUnpaidEvmSwap({
        result: {status: 'success', changes: []},
        payout: null,
      }),
    ).not.toThrow();
  });

  // A contract can write an event of its own that names the payout address.
  it('refuses a run that cannot be read', () => {
    for (const status of ['unreadable', 'unavailable']) {
      expect(() =>
        refuseUnpaidEvmSwap({result: {status}, payout: PAYOUT}),
      ).toThrow(/could not be read/);
    }
  });

  it('works the same for Tron and for amounts read from accounts', () => {
    const contractAddress = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
    const paid = delta => () =>
      refuseUnpaidTronSwap({
        result: {
          status: 'success',
          changes: [{asset: {type: 'trc20', contract: contractAddress}, delta}],
        },
        payout: {...PAYOUT, contractAddress},
      });
    expect(paid('99000000')).not.toThrow();
    expect(paid('1')).toThrow(/only 0.000001 of the 100 USDT/);
    expect(() =>
      refuseMissingPayout({payout: PAYOUT, units: 99000000n}),
    ).not.toThrow();
    expect(() => refuseMissingPayout({payout: PAYOUT, units: 0n})).toThrow(
      /would not arrive/,
    );
  });
});

describe('refuseTronSwapOutflows', () => {
  const USDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
  const USDT_HEX = '41a614f803b6fd780986a42c78ec9c7f77e6ded13c';
  const TRX = {type: 'native', contract: null};
  const outflows =
    (changes, extra = {}, status = 'success') =>
    () =>
      refuseTronSwapOutflows({
        result: {status, changes},
        amount: '2',
        ...extra,
      });
  const ofUsdt = {contractAddress: USDT_HEX, decimal: 6};

  it('lets the TRX or token shown leave, up to the amount shown', () => {
    expect(outflows([{asset: TRX, delta: '-2000000'}])).not.toThrow();
    expect(
      outflows(
        [{asset: {type: 'trc20', contract: USDT}, delta: '-2000000'}],
        ofUsdt,
      ),
    ).not.toThrow();
  });

  it('refuses more than the amount shown, or another token', () => {
    expect(outflows([{asset: TRX, delta: '-2000001'}])).toThrow(
      /more than the amount shown/,
    );
    expect(
      outflows([{asset: {type: 'trc20', contract: USDT}, delta: '-1'}]),
    ).toThrow(/other than the one shown/);
    expect(outflows([{asset: TRX, delta: '-1'}], ofUsdt)).toThrow(
      /other than the one shown/,
    );
  });

  it('refuses an unreadable run and leaves a reverted one or none alone', () => {
    expect(outflows([], {}, 'unreadable')).toThrow(/could not be read/);
    expect(outflows([], {}, 'reverted')).not.toThrow();
    expect(() =>
      refuseTronSwapOutflows({result: null, amount: '2'}),
    ).not.toThrow();
  });
});

describe('refuseSolanaSwapOutflows', () => {
  const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  const WSOL = 'So11111111111111111111111111111111111111112';
  const sol = delta => ({asset: {type: 'native', contract: null}, delta});
  const spl = (contract, delta) => ({asset: {type: 'spl', contract}, delta});
  const outflows =
    (changes, extra = {}, status = 'success') =>
    () =>
      refuseSolanaSwapOutflows({
        results: [{status, changes}],
        allowance: 10000000n,
        amount: '1',
        ...extra,
      });
  const ofUsdc = {contractAddress: USDC, decimal: 6};

  it('lets the amount shown leave, with room for rent and tips', () => {
    expect(outflows([sol('-1010000000')])).not.toThrow();
    expect(outflows([sol('-1010000001')])).toThrow(/more than the amount/);
    expect(
      outflows([spl(USDC, '-1000000'), sol('-10000000')], ofUsdc),
    ).not.toThrow();
    expect(outflows([spl(USDC, '-1000001')], ofUsdc)).toThrow(
      /more than the amount/,
    );
    expect(outflows([sol('-10000001')], ofUsdc)).toThrow(/other than the one/);
  });

  it('counts SOL and wrapped SOL as one coin', () => {
    const unwrapped = [spl(WSOL, '-3000000000'), sol('2000000000')];
    expect(outflows(unwrapped)).not.toThrow();
    expect(
      outflows(unwrapped, {contractAddress: WSOL, decimal: 9}),
    ).not.toThrow();
    expect(outflows([spl(WSOL, '-3000000000')])).toThrow(
      /more than the amount/,
    );
  });

  it('refuses an unreadable run and leaves a reverted one alone', () => {
    expect(outflows([], {}, 'unreadable')).toThrow(/could not be read/);
    expect(outflows([sol('-9000000000')], {}, 'reverted')).not.toThrow();
  });
});

// One TriggerSmartContract entry of raw_data.contract.
const triggerContract = value => ({
  type: 'TriggerSmartContract',
  parameter: {value},
});

describe('refuseUnsafeTronSwapCall', () => {
  const WALLET = 'TJCo98saj6WND61g1uuKwJ9GMWMT9WkJFo';
  const WALLET_HEX = '415A52E96BACDABB82FD05763E25335261B270EFCB';
  const tron =
    (value, extra = {}) =>
    () =>
      refuseUnsafeTronSwapCall({
        call: {
          owner_address: WALLET_HEX,
          contract_address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
          data: SWAP_CALL.slice(2).toUpperCase(),
          call_value: 0,
          ...value,
        },
        from: WALLET,
        amount: '2',
        ...extra,
      });

  it('lets a TRX swap send up to the amount shown', () => {
    expect(tron({call_value: 2000000})).not.toThrow();
    expect(tron({call_value: 2000001})).toThrow(/more than the amount/);
  });

  it('refuses a call for another account, or to the wallet itself', () => {
    expect(tron({owner_address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'})).toThrow(
      /another Tron account/,
    );
    expect(tron({contract_address: WALLET_HEX})).toThrow(/your own account/);
  });

  it('refuses a call that also sends a TRC-10 token', () => {
    expect(tron({call_token_value: 5, token_id: 1002000})).toThrow(/TRC-10/);
  });

  it('refuses a TRC-20 approve', () => {
    const approve = call('095ea7b3', addressWord(OTHER), word(1)).slice(2);
    expect(tron({data: approve})).toThrow(/approve/);
  });

  // raw_data as TronWeb decodes a provider's raw transaction.
  describe('a raw transaction', () => {
    const raw = (feeLimit, contracts) => () =>
      refuseUnsafeTronRawSwap({
        decoded: {
          fee_limit: feeLimit,
          contract: contracts ?? [
            triggerContract({
              owner_address: WALLET_HEX,
              contract_address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
              data: SWAP_CALL.slice(2),
              call_value: 0,
            }),
          ],
        },
        from: WALLET,
        amount: '2',
      });

    it('accepts one contract call with a fee limit up to 1,000 TRX', () => {
      expect(raw(1000000000)).not.toThrow();
    });

    it('refuses a higher fee limit', () => {
      expect(raw(1000000001)).toThrow(/fee limit/);
    });

    it('refuses anything but a contract call', () => {
      expect(
        raw(1, [{type: 'TransferContract', parameter: {value: {}}}]),
      ).toThrow(/not a contract call/);
    });

    it('refuses a transaction it could not decode', () => {
      expect(raw(1, [])).toThrow(/cannot be read/);
      expect(() => refuseUnsafeTronRawSwap({decoded: null})).toThrow(
        /cannot be read/,
      );
    });
  });
});

// The transaction a node built from the checked Relay call, as returned by
// wallet/triggersmartcontract (hex addresses, call_value left out when 0).
describe('refuseChangedTronSwap', () => {
  const WALLET = 'TJCo98saj6WND61g1uuKwJ9GMWMT9WkJFo';
  const TRON_ROUTER = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
  const DATA = SWAP_CALL.slice(2);
  const checked = {
    owner_address: WALLET,
    contract_address: TRON_ROUTER,
    data: DATA.toUpperCase(),
    call_value: 0,
  };
  const built =
    (value = {}, rawData = {}) =>
    () =>
      refuseChangedTronSwap({
        transaction: {
          raw_data: {
            fee_limit: 1000000000,
            contract: [
              triggerContract({
                owner_address: '415a52e96bacdabb82fd05763e25335261b270efcb',
                contract_address: '41a614f803b6fd780986a42c78ec9c7f77e6ded13c',
                data: DATA,
                ...value,
              }),
            ],
            ...rawData,
          },
        },
        call: checked,
        feeLimit: 1000000000,
        from: WALLET,
        amount: '2',
      });

  it('accepts the call that was checked', () => {
    expect(built()).not.toThrow();
  });

  it.each([
    ['another contract', {contract_address: `41${'5'.repeat(40)}`}],
    ['other call data', {data: `${DATA.slice(0, -1)}1`}],
    ['a coin value', {call_value: 1}],
  ])('refuses a transaction with %s', (_, value) => {
    expect(built(value)).toThrow(
      /The swap was stopped: .*not the swap that was checked/,
    );
  });

  it('refuses another fee limit than the one that was asked for', () => {
    expect(built({}, {fee_limit: 999999999})).toThrow(
      /The swap was stopped: .*not the swap that was checked/,
    );
  });

  it('applies the raw transaction checks to it', () => {
    expect(built({}, {fee_limit: 1000000001})).toThrow(/fee limit/);
    expect(built({owner_address: `41${'5'.repeat(40)}`})).toThrow(
      /another Tron account/,
    );
    expect(built({}, {contract: [{type: 'TransferContract'}]})).toThrow(
      /not a contract call/,
    );
  });
});

describe('requirePermit2', () => {
  it('accepts only the Permit2 contract, in any letter case', () => {
    expect(() => requirePermit2(PERMIT2_ADDRESS.toLowerCase())).not.toThrow();
    expect(() => requirePermit2(OTHER)).toThrow(/not the Permit2 contract/);
    expect(() => requirePermit2(undefined)).toThrow(/not the Permit2/);
  });
});
