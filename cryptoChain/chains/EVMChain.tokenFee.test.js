/**
 * EVMChain.getTokenTransferFee: what a token itself takes on a transfer, read
 * from a test run of the transfer with both balances before and after it.
 * Null (no row on the Transfer screen) unless the run gives an exact answer.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain.tokenFee.test.js
 */
import {JsonRpcProvider, toBeHex, zeroPadValue} from 'ethers';
import {EVMChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain';

jest.mock('utils/toast', () => ({showToast: jest.fn()}), {virtual: true});
jest.mock('dok-wallet-blockchain-networks/service/evmServices', () => ({
  EvmServices: {},
}));
jest.mock('dok-wallet-blockchain-networks/service/stakingProvider', () => ({
  EvmStakingProvider: {},
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getPremiumRPCUrl: jest.fn(() => 'http://127.0.0.1:9'),
  getFreeRPCUrl: jest.fn(() => []),
}));

const WALLET = '0x1111111111111111111111111111111111111111';
const RECEIVER = '0x2222222222222222222222222222222222222222';
const TOKEN = '0x3333333333333333333333333333333333333333';
const word = value => zeroPadValue(toBeHex(value), 32);
const units = value => BigInt(Math.round(value * 1e6));

// The answer to [balanceOf(from), balanceOf(to), transfer, balanceOf(from),
// balanceOf(to)] of a token with 6 decimals.
const run = ({from, to, status = '0x1', returned = word(1)}) => [
  {
    calls: [
      {status: '0x1', returnData: word(units(from[0]))},
      {status: '0x1', returnData: word(units(to[0]))},
      {status, returnData: returned},
      {status: '0x1', returnData: word(units(from[1]))},
      {status: '0x1', returnData: word(units(to[1]))},
    ],
  },
];

describe('EVMChain.getTokenTransferFee', () => {
  let send;
  const answerWith = simulate => {
    send = jest
      .spyOn(JsonRpcProvider.prototype, 'send')
      .mockImplementation(async method => {
        if (method === 'eth_simulateV1') {
          return simulate();
        }
        if (method === 'eth_getBlockByNumber') {
          return {number: '0x10', baseFeePerGas: '0x1'};
        }
        throw new Error(`offline: ${method}`);
      });
  };
  const feeOf = (payload = {}) =>
    EVMChain('ethereum').getTokenTransferFee({
      from: WALLET,
      to: RECEIVER,
      contractAddress: TOKEN,
      amount: '100',
      decimal: 6,
      ...payload,
    });

  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('gives the fee and what arrives when the token keeps a part', async () => {
    answerWith(() => run({from: [500, 400], to: [7, 105]}));
    await expect(feeOf()).resolves.toEqual({
      tokenFee: '2',
      receiverGets: '98',
    });
    const calls = send.mock.calls.find(([m]) => m === 'eth_simulateV1')[1][0]
      .blockStateCalls[0].calls;
    expect(calls.map(call => call.to)).toEqual(Array(5).fill(TOKEN));
    expect(calls[2].data).toMatch(/^0xa9059cbb/);
    expect(calls[2].data).toContain(RECEIVER.slice(2));
    expect(calls[2].data.endsWith(word(units(100)).slice(2))).toBe(true);
  });

  it('gives the fee a token charges on top of the amount', async () => {
    answerWith(() => run({from: [500, 398.5], to: [0, 100]}));
    await expect(feeOf()).resolves.toEqual({
      tokenFee: '1.5',
      receiverGets: '100',
    });
  });

  it('says so when nothing arrives', async () => {
    answerWith(() => run({from: [500, 400], to: [0, 0]}));
    await expect(feeOf()).resolves.toEqual({
      tokenFee: '100',
      receiverGets: '0',
    });
  });

  it('gives nothing for a normal token', async () => {
    answerWith(() => run({from: [500, 400], to: [7, 107]}));
    await expect(feeOf()).resolves.toBeNull();
  });

  // Share-based tokens (stETH, aTokens) round a transfer by a unit or two.
  it('does not call rounding a fee', async () => {
    answerWith(() => run({from: [500, 399.999999], to: [7, 106.999999]}));
    await expect(feeOf()).resolves.toBeNull();
  });

  it('counts every unit of a token without small units', async () => {
    const call = value => ({status: '0x1', returnData: word(value)});
    answerWith(() => [
      {calls: [call(50), call(0), call(1), call(40), call(9)]},
    ]);
    await expect(feeOf({amount: '10', decimal: 0})).resolves.toEqual({
      tokenFee: '1',
      receiverGets: '9',
    });
  });

  it.each([
    [
      'the transfer fails',
      () => run({from: [5, 5], to: [0, 0], status: '0x0'}),
    ],
    ['nothing moves', () => run({from: [5, 5], to: [0, 0], returned: word(0)})],
    ['the sender gains', () => run({from: [5, 6], to: [0, 1]})],
    ['the receiver loses', () => run({from: [500, 400], to: [7, 6]})],
    [
      'a balance cannot be read',
      () => {
        const answer = run({from: [500, 400], to: [7, 105]});
        answer[0].calls[4].returnData = '0x';
        return answer;
      },
    ],
    [
      'no node can run it',
      () => {
        throw Object.assign(new Error('node is down'), {
          error: {code: -32000, message: 'header not found'},
        });
      },
    ],
  ])('gives nothing when %s', async (_, simulate) => {
    answerWith(simulate);
    await expect(feeOf()).resolves.toBeNull();
  });

  it.each([
    ['to the wallet itself', {to: WALLET}],
    ['without a receiver', {to: ''}],
    ['without an amount', {amount: '0'}],
    ['without known decimals', {decimal: undefined}],
  ])('asks no node for a payment %s', async (_, payload) => {
    answerWith(() => run({from: [500, 400], to: [7, 105]}));
    await expect(feeOf(payload)).resolves.toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it('gives nothing when the nodes do not answer within 8 s', async () => {
    jest.useFakeTimers();
    try {
      answerWith(() => new Promise(() => {}));
      const result = feeOf();
      await jest.advanceTimersByTimeAsync(8000);
      await expect(result).resolves.toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });
});
