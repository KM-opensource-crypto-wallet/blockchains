/**
 * In-app swaps: the transaction a provider built may spend only what the swap
 * screen shows, may not call the wallet's own account and may not give access
 * to its tokens.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/swapTxGuard.test.js
 */
import {
  PERMIT2_ADDRESS,
  refuseChangedTronSwap,
  refuseSwapOutflows,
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

  it.each(['reverted', 'unreadable'])(
    'leaves a %s run to the call checks',
    status => {
      expect(outflows([change(OTHER_TOKEN, -1)], {}, status)).not.toThrow();
    },
  );

  it('leaves the swap to the call checks without a run', () => {
    expect(() => refuseSwapOutflows({result: null, amount: '1'})).not.toThrow();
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
