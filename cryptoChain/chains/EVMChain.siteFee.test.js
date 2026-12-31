/**
 * The fee of a transaction a site asks for: signed with at most what the
 * request screen showed. Real ethers, real EVMChain, only the node is faked.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain.siteFee.test.js
 */
import {Transaction, Wallet} from 'ethers';
import {BATCH_TRANSACTION_CONTRACT_ADDRESS} from 'dok-wallet-blockchain-networks/config/config';
import {EVMChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain';
import {
  buildEvmWalletConnectTx,
  reviewEvmWalletConnectTx,
} from 'dok-wallet-blockchain-networks/helper/evmTxReview';
import {getShownEvmFee} from 'dok-wallet-blockchain-networks/helper/walletConnectRequestView';
import {SITE_FEE_ABOVE_SHOWN_MESSAGE} from 'dok-wallet-blockchain-networks/helper/shownFee';

const GWEI = 10n ** 9n;
const mockNode = {
  gas: 23000n,
  base: 10n ** 9n,
  tip: 10n ** 9n,
  l1: 0n,
  sent: [],
};
jest.mock('ethers', () => {
  const real = jest.requireActual('ethers');
  const hex = value => `0x${BigInt(value).toString(16)}`;
  class JsonRpcProvider extends real.JsonRpcProvider {
    constructor() {
      super('http://node.test', 1, {staticNetwork: real.Network.from(1)});
    }
    async getFeeData() {
      const feeData = await super.getFeeData();
      return mockNode.station
        ? {...feeData, maxFeePerGas: mockNode.station()}
        : feeData;
    }
    async send(method, params) {
      switch (method) {
        case 'eth_chainId':
          return '0x1';
        case 'eth_blockNumber':
          return '0x10';
        case 'eth_estimateGas':
          // An authorization costs gas of its own.
          return hex(
            mockNode.gas + (params[0].authorizationList ? 25000n : 0n),
          );
        case 'eth_gasPrice':
          return hex(mockNode.base * 2n);
        case 'eth_maxPriorityFeePerGas':
          return hex(mockNode.tip);
        case 'eth_getTransactionCount':
          return '0x5';
        case 'eth_getBalance':
          return hex(5n * 10n ** 18n);
        case 'eth_getBlockByNumber':
          return {
            number: '0x10',
            hash: `0x${'11'.repeat(32)}`,
            parentHash: `0x${'22'.repeat(32)}`,
            timestamp: '0x1',
            nonce: '0x0000000000000000',
            difficulty: '0x0',
            gasLimit: '0x1c9c380',
            gasUsed: '0x0',
            miner: `0x${'33'.repeat(20)}`,
            extraData: '0x',
            baseFeePerGas: hex(mockNode.base),
            transactions: [],
          };
        // The oracle of a rollup: what the network takes for the data on L1.
        case 'eth_call':
          if (mockNode.l1 === null) {
            throw new Error('no answer');
          }
          return real.zeroPadValue(real.toBeHex(mockNode.l1), 32);
        case 'eth_sendRawTransaction':
          mockNode.sent.push(params[0]);
          return real.Transaction.from(params[0]).hash;
        default:
          throw new Error(`no ${method}`);
      }
    }
  }
  return {...real, JsonRpcProvider, ethers: {...real.ethers, JsonRpcProvider}};
});
jest.mock('utils/toast', () => ({showToast: jest.fn()}));
jest.mock('dok-wallet-blockchain-networks/service/evmServices', () => ({
  EvmServices: {},
}));
jest.mock('dok-wallet-blockchain-networks/service/stakingProvider', () => ({
  EvmStakingProvider: {},
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getPremiumRPCUrl: jest.fn(() => null),
  getFreeRPCUrl: jest.fn(() => ['https://free1.test']),
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcSession', () => ({
  getRpcSessionHeaders: jest.fn(async () => null),
  isRpcProxyUrl: jest.fn(() => false),
  refreshSessionForReplay: jest.fn(async () => ''),
}));

const KEY = `0x${'46'.repeat(32)}`; // the example key of EIP-155
const FROM = new Wallet(KEY).address;
const SITE = '0x1111111111111111111111111111111111111111';

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  Object.assign(mockNode, {
    gas: 23000n,
    base: GWEI,
    tip: GWEI,
    l1: 0n,
    station: undefined,
    sent: [],
  });
});
afterEach(() => jest.restoreAllMocks());

const maxFeeOf = tx => tx.gasLimit * (tx.maxFeePerGas ?? tx.gasPrice);

// The request is shown, `later` happens, then it is signed.
const approve = async ({
  site = {},
  later = {},
  method = 'eth_sendTransaction',
  isShown = true,
  chainName = 'ethereum',
}) => {
  const params = {from: FROM, to: SITE, value: '0x38d7ea4c68000', ...site};
  const evmReview = reviewEvmWalletConnectTx(params, {chainId: 1});
  const chain = EVMChain(chainName);
  const fee = isShown
    ? await chain.estimateWalletConnectFee({tx: evmReview.tx})
    : null;
  const shownFee = getShownEvmFee({
    requestId: 7,
    method,
    evmReview,
    networkFee: {requestId: 7, state: isShown ? 'ready' : 'failed', fee},
  });
  Object.assign(mockNode, later);
  const args = {
    payload: {transactionData: buildEvmWalletConnectTx(params, {chainId: 1})},
    privateKey: KEY,
    shownFee,
  };
  const raw =
    method === 'eth_signTransaction'
      ? await chain.signRawTransaction(args)
      : (await chain.sendRawTransaction(args), mockNode.sent[0]);
  return {signed: Transaction.from(raw), shownFee};
};

describe.each(['eth_sendTransaction', 'eth_signTransaction'])(
  'the network fee of %s',
  method => {
    it('is the one on the screen', async () => {
      const {signed, shownFee} = await approve({method});
      expect(shownFee).toEqual({
        gasLimit: '23000',
        maxPriceWei: String(3n * GWEI),
        tipWei: String(GWEI),
        l1FeeWei: '0',
      });
      expect(signed.gasLimit).toBe(23000n);
      expect(signed.maxFeePerGas).toBe(3n * GWEI);
    });

    it('stays below it when the network gets a little busier', async () => {
      const {signed} = await approve({
        method,
        later: {gas: 24000n, base: (GWEI * 14n) / 10n},
      });
      expect(signed.gasLimit).toBe(24000n);
      expect(maxFeeOf(signed)).toBeLessThanOrEqual(
        (23000n * 3n * GWEI * 110n) / 100n,
      );
      // Still enough for the next block: base fee up 12.5 %, and the tip.
      expect(signed.maxFeePerGas).toBeGreaterThan(
        (GWEI * 14n * 1125n) / 10000n + GWEI,
      );
    });

    // Where the tip is most of the price, the suggested one often moves by more
    // than 10 %. The one that was shown is still enough.
    it('comes back to the tip on the screen when only the suggested one rose', async () => {
      Object.assign(mockNode, {base: GWEI / 100n, tip: GWEI});
      const {signed, shownFee} = await approve({
        method,
        later: {tip: (GWEI * 15n) / 10n},
      });
      const mostPrice = (BigInt(shownFee.maxPriceWei) * 110n) / 100n;
      expect(signed.maxFeePerGas).toBe(mostPrice);
      expect(signed.maxPriorityFeePerGas).toBeGreaterThanOrEqual(GWEI);
      expect(signed.maxPriorityFeePerGas).toBeLessThan((GWEI * 15n) / 10n);
      // The highest base fee of the next block still fits under the price.
      expect(
        signed.maxPriorityFeePerGas + ((GWEI / 100n) * 1125n) / 1000n,
      ).toBeLessThanOrEqual(signed.maxFeePerGas);
    });

    it('keeps the tip the site set', async () => {
      const tip = (GWEI * 3n) / 2n;
      const site = {maxPriorityFeePerGas: `0x${tip.toString(16)}`};
      const {signed} = await approve({
        method,
        site,
        later: {base: (GWEI * 12n) / 10n},
      });
      expect(signed.maxFeePerGas).toBe((GWEI * 33n) / 10n);
      expect(signed.maxPriorityFeePerGas).toBe(tip);
      // It does not fit under the price any more.
      Object.assign(mockNode, {base: GWEI});
      await expect(
        approve({method, site, later: {base: GWEI * 2n}}),
      ).rejects.toThrow(SITE_FEE_ABOVE_SHOWN_MESSAGE);
    });

    // Its gas station gives 1.5 x the base fee + tip, where ethers has 2 x.
    it('is held against the real base fee on Polygon', async () => {
      const station = () => (mockNode.base * 15n) / 10n + mockNode.tip;
      Object.assign(mockNode, {base: 200n * GWEI, tip: 25n * GWEI, station});
      // A price below the next block's base fee would leave it waiting.
      await expect(
        approve({
          method,
          chainName: 'polygon',
          later: {base: 370n * GWEI},
        }),
      ).rejects.toThrow(SITE_FEE_ABOVE_SHOWN_MESSAGE);
      Object.assign(mockNode, {base: 200n * GWEI});
      const {signed} = await approve({
        method,
        chainName: 'polygon',
        later: {base: 260n * GWEI},
      });
      expect(signed.maxFeePerGas).toBeGreaterThanOrEqual(
        (260n * GWEI * 1125n) / 1000n + signed.maxPriorityFeePerGas,
      );
    });

    // 23000 gas at 3 gwei are 69000 gwei, and the L1 fee of a rollup comes on
    // top: the limit counts for both together.
    describe('on a rollup', () => {
      const shown = {l1: 31000n * GWEI};
      const approveOnRollup = later => {
        Object.assign(mockNode, shown);
        return approve({method, chainName: 'optimism', later});
      };

      it('stays as it is when the L1 fee rises a little', async () => {
        const {signed, shownFee} = await approveOnRollup({l1: 40000n * GWEI});
        expect(shownFee.l1FeeWei).toBe(String(31000n * GWEI));
        expect(signed.maxFeePerGas).toBe(3n * GWEI);
      });

      it('has a lower price for the gas when the L1 fee takes more', async () => {
        const {signed} = await approveOnRollup({l1: 50000n * GWEI});
        // 110000 gwei in all.
        expect(maxFeeOf(signed)).toBeLessThanOrEqual(60000n * GWEI);
        expect(signed.maxFeePerGas).toBeGreaterThan((GWEI * 25n) / 10n);
      });

      it.each([80000n, 200000n])(
        'is refused when the L1 fee is now %s gwei',
        async l1 => {
          await expect(approveOnRollup({l1: l1 * GWEI})).rejects.toThrow(
            SITE_FEE_ABOVE_SHOWN_MESSAGE,
          );
          expect(mockNode.sent).toEqual([]);
        },
      );

      // 30000 gas at 3 gwei, set by the site: the screen says 90000 gwei.
      describe('when the screen had no answer of a node', () => {
        const approveUnread = l1 => {
          Object.assign(mockNode, {l1: l1 && l1 * GWEI});
          return approve({
            method,
            chainName: 'optimism',
            isShown: false,
            site: {gas: '0x7530', gasPrice: '0xb2d05e00'},
          });
        };
        it('may come on top as far as the limit goes', async () => {
          const {signed, shownFee} = await approveUnread(9000n);
          expect(shownFee.l1FeeWei).toBeNull();
          expect(maxFeeOf(signed)).toBe(90000n * GWEI);
        });
        it('is refused above it', async () => {
          await expect(approveUnread(9001n)).rejects.toThrow(
            SITE_FEE_ABOVE_SHOWN_MESSAGE,
          );
          expect(mockNode.sent).toEqual([]);
        });
        it('does not stop a payment when it is still unknown', async () => {
          const {signed} = await approveUnread(null);
          expect(maxFeeOf(signed)).toBe(90000n * GWEI);
        });
      });

      it('counts the L1 fee of the screen when there is no new one', async () => {
        const {signed} = await approveOnRollup({l1: null});
        expect(signed.maxFeePerGas).toBe(3n * GWEI);
        await expect(
          approveOnRollup({l1: null, base: GWEI * 20n}),
        ).rejects.toThrow(SITE_FEE_ABOVE_SHOWN_MESSAGE);
      });
    });

    it.each([
      ['more gas', {gas: 16000000n}],
      ['a much higher price', {base: GWEI * 20n}],
    ])('is refused when it now needs %s', async (_, later) => {
      await expect(approve({method, later})).rejects.toThrow(
        SITE_FEE_ABOVE_SHOWN_MESSAGE,
      );
      expect(mockNode.sent).toEqual([]);
    });

    it('is refused when it was not shown and is far above a usual one', async () => {
      const {signed} = await approve({method, isShown: false});
      expect(signed.gasLimit).toBe(23000n);
      await expect(
        approve({method, isShown: false, later: {gas: 16000000n}}),
      ).rejects.toThrow('far more gas than most');
    });

    // Limit and price of the site are on the screen as they are.
    it('is the one the site set', async () => {
      const {signed} = await approve({
        method,
        site: {gas: '0x7530', gasPrice: '0x3b9aca00'},
        later: {gas: 16000000n, base: GWEI * 20n},
      });
      expect(maxFeeOf(signed)).toBe(30000n * GWEI);
    });
  },
);

describe('the network fee of wallet_sendCalls', () => {
  const [chainName] = Object.keys(BATCH_TRANSACTION_CONTRACT_ADDRESS);
  const chain = EVMChain(chainName);
  const approveBatch = async later => {
    const batch = {
      from: FROM,
      chainId: 1,
      calls: [
        {to: SITE, value: '0x1', data: '0x'},
        {to: SITE, value: '0x2', data: '0x'},
      ],
    };
    const fee = await chain.estimateWalletConnectBatchFee({batch});
    const shownFee = getShownEvmFee({
      requestId: 7,
      method: 'wallet_sendCalls',
      batchReview: {batch},
      networkFee: {requestId: 7, state: 'ready', fee},
    });
    Object.assign(mockNode, later);
    const calls = batch.calls.map(call => ({
      ...call,
      value: BigInt(call.value),
    }));
    const {nonce, gasFee, estimateGas, maxPriorityFeePerGas} =
      await chain.getEstimateFeeForBatchTransaction({
        calls,
        privateKey: KEY,
        isFetchNonce: true,
      });
    await chain.sendBatchTransaction({
      calls,
      privateKey: KEY,
      nonce,
      gasFee,
      estimateGas,
      maxPriorityFeePerGas,
      shownFee,
    });
    return {signed: Transaction.from(mockNode.sent[0]), shownFee};
  };

  it('is the one on the screen', async () => {
    const {signed, shownFee} = await approveBatch({});
    expect(maxFeeOf(signed)).toBe(
      BigInt(shownFee.gasLimit) * BigInt(shownFee.maxPriceWei),
    );
  });

  it('is refused when it now needs more gas', async () => {
    await expect(approveBatch({gas: 15000000n})).rejects.toThrow(
      SITE_FEE_ABOVE_SHOWN_MESSAGE,
    );
    expect(mockNode.sent).toEqual([]);
  });
});
