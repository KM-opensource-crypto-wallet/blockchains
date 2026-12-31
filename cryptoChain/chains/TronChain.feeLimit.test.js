/**
 * @jest-environment node
 *
 * What a Tron swap or token payment may burn at most (its fee limit), with the
 * real tronweb and faked node answers.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/TronChain.feeLimit.test.js
 */
import {TronWeb, utils} from 'tronweb';
import {TronChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/TronChain';
import {approvalErrorToast} from 'dok-wallet-blockchain-networks/helper/sendErrors';
import {rpcSessionAdapter} from 'dok-wallet-blockchain-networks/rpcUrls/rpcSession';

jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getPremiumRPCUrl: jest.fn(() => 'http://premium.test'),
  getRPCUrl: jest.fn(() => 'http://free.test'),
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcSession', () => ({
  rpcSessionAdapter: jest.fn(),
  buildScanProxyUrl: jest.fn(() => 'http://scan.test'),
  buildRpcProxyUrl: jest.fn(() => 'http://scan.test'),
}));

const KEY = '1f'.repeat(32);
const ME = TronWeb.address.fromPrivateKey(KEY);
const OTHER = TronWeb.address.fromPrivateKey('2e'.repeat(32));
const ROUTER = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const hex = address => TronWeb.address.toHex(address);
const DATA = `deadbeef${'0'.repeat(64)}`;
const PARAMETERS = {
  chainParameter: [
    {key: 'getCreateAccountFee', value: 100000},
    {key: 'getCreateNewAccountFeeInSystemContract', value: 1000000},
    {key: 'getTransactionFee', value: 1000},
    {key: 'getEnergyFee', value: 100},
    {key: 'getMemoFee', value: 1000000},
  ],
};

const contractCall = ({feeLimit = 0, data, callValue = 0}) => {
  const tx = {
    visible: false,
    raw_data: {
      contract: [
        {
          type: 'TriggerSmartContract',
          parameter: {
            type_url: 'type.googleapis.com/protocol.TriggerSmartContract',
            value: {
              data,
              owner_address: hex(ME),
              contract_address: hex(ROUTER),
              ...(callValue && {call_value: callValue}),
            },
          },
        },
      ],
      ref_block_bytes: '0005',
      ref_block_hash: '0011223344556677',
      expiration: Date.now() + 60000,
      timestamp: Date.now(),
      fee_limit: feeLimit,
    },
  };
  const pb = utils.transaction.txJsonToPb(tx);
  return {
    ...tx,
    raw_data_hex: utils.transaction.txPbToRawDataHex(pb).toLowerCase(),
    txID: utils.transaction.txPbToTxID(pb).replace(/^0x/, ''),
  };
};

const noAnswer = () =>
  Object.assign(new Error('timeout'), {isAxiosError: true, request: {}});

describe('Tron fee limits', () => {
  // What the test run of the call uses, and the hosts and calls that fail.
  let node;
  let sent;
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    sent = [];
    node = {energy: 150000, noTestRun: false, downHost: null};
    rpcSessionAdapter.mockImplementation(async config => {
      const body = config.data ? JSON.parse(config.data) : {};
      const answers = data => ({
        data,
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      });
      const path = String(config.url);
      if (node.downHost && config.baseURL.includes(node.downHost)) {
        throw Object.assign(new Error('Request failed with status code 429'), {
          isAxiosError: true,
          response: {status: 429},
        });
      }
      const selector = /^approve/.test(body.function_selector)
        ? '095ea7b3'
        : 'a9059cbb';
      const data = body.data ?? `${selector}${body.parameter}`;
      if (path.includes('getchainparameters')) {
        return answers(PARAMETERS);
      }
      if (path.includes('getaccountresource')) {
        return answers({freeNetLimit: 600});
      }
      if (path.includes('triggerconstantcontract')) {
        if (String(body.function_selector).startsWith('decimals')) {
          return answers({
            result: {result: true},
            constant_result: ['6'.padStart(64, '0')],
            transaction: {ret: [{}], raw_data: {}},
          });
        }
        if (node.noTestRun) {
          throw noAnswer();
        }
        return answers({
          result: {result: true},
          energy_used: node.energy,
          logs: [],
          constant_result: ['1'.padStart(64, '0')],
          transaction: {
            ret: [{}],
            ...contractCall({data, callValue: body.call_value}),
          },
        });
      }
      if (path.includes('triggersmartcontract')) {
        return answers({
          result: {result: true},
          transaction: contractCall({
            feeLimit: body.fee_limit,
            data,
            callValue: body.call_value,
          }),
        });
      }
      if (path.includes('gettransactioninfobyid') && node.receipt) {
        return answers({id: body.value, receipt: node.receipt});
      }
      if (path.includes('broadcast')) {
        sent.push(body);
        return answers({result: true, txid: body.txID, transaction: '{}'});
      }
      return answers({});
    });
  });
  afterEach(() => jest.restoreAllMocks());

  const swap = (swapData, maxNetworkFee) =>
    TronChain().swap({
      swapData,
      from: ME,
      privateKey: KEY,
      amount: '1',
      maxNetworkFee,
    });

  describe('a swap the provider built', () => {
    const built = feeLimit => ({
      data: `0x${
        contractCall({feeLimit, data: DATA, callValue: 1000000}).raw_data_hex
      }`,
      estimatedFee: '5000000',
    });
    const estimate = swapData =>
      TronChain().getEstimateSwapFee({swapData, fromAddress: ME, amount: '1'});

    it('is sent when its limit covers what it needs', async () => {
      await expect(estimate(built(16000000))).resolves.toMatchObject({
        maxFee: '16',
      });
      await expect(swap(built(16000000))).resolves.toBeTruthy();
      expect(sent).toHaveLength(1);
    });

    // It would run out of energy and burn the whole limit.
    it('is stopped when it needs more, on the screen and at signing', async () => {
      const reason =
        /The swap was stopped: it needs 15 TRX for the network fee, but its own limit is 10 TRX/;
      await expect(estimate(built(10000000))).rejects.toThrow(reason);
      await expect(swap(built(10000000))).rejects.toThrow(reason);
      expect(sent).toHaveLength(0);
    });
  });

  // What the swap screen shows must also arrive, at the address it names.
  describe('what the swap pays out', () => {
    const TRANSFER =
      'ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
    const TOKEN = 'TEkxiTehnzSmSe2XqrBj4w32RUN966rdz8';
    const topicOf = address => hex(address).slice(2).padStart(64, '0');
    const built = {
      data: `0x${
        contractCall({feeLimit: 16000000, data: DATA, callValue: 1000000})
          .raw_data_hex
      }`,
      estimatedFee: '5000000',
    };
    const swapTo = (payout, run) => {
      const answer = rpcSessionAdapter.getMockImplementation();
      rpcSessionAdapter.mockImplementation(async config => {
        const response = await answer(config);
        if (config.url.includes('triggerconstantcontract')) {
          Object.assign(response.data, run);
        }
        return response;
      });
      return TronChain().swap({
        swapData: built,
        from: ME,
        privateKey: KEY,
        amount: '1',
        payout: {
          address: ME,
          symbol: 'USDT',
          amount: '10',
          slippage: 1,
          ...payout,
        },
      });
    };
    const token = {contractAddress: TOKEN, decimal: 6};
    const paysToken = (to, units) => ({
      logs: [
        {
          address: hex(TOKEN).slice(2),
          topics: [TRANSFER, topicOf(ROUTER), topicOf(to)],
          data: units.toString(16).padStart(64, '0'),
        },
      ],
    });

    it('is sent when the tokens arrive', async () => {
      await swapTo(token, paysToken(ME, 9950000));
      await swapTo({...token, address: OTHER}, paysToken(OTHER, 9950000));
      expect(sent).toHaveLength(2);
    });

    it.each([
      ['go to somebody else', paysToken(OTHER, 9950000), /would not arrive at/],
      ['are missing', {logs: []}, /would not arrive at/],
      ['are far less', paysToken(ME, 50000), /only 0.05 of the 10 USDT/],
    ])('is refused when the tokens %s', async (_, run, reason) => {
      await expect(swapTo(token, run)).rejects.toThrow(reason);
      expect(sent).toHaveLength(0);
    });

    // Not every node reports the TRX a contract pays out.
    it('checks TRX only when the node reports what contracts pay', async () => {
      const trx = {symbol: 'TRX', contractAddress: null, decimal: 6};
      await swapTo(trx, {logs: []});
      expect(sent).toHaveLength(1);
      const paysTrx = (to, units) => ({
        logs: [],
        internal_transactions: [
          {
            caller_address: hex(ROUTER),
            transferTo_address: hex(to),
            callValueInfo: [{callValue: units}],
          },
        ],
      });
      await swapTo(trx, paysTrx(ME, 10000000));
      expect(sent).toHaveLength(2);
      await expect(swapTo(trx, paysTrx(OTHER, 10000000))).rejects.toThrow(
        /The swap was stopped/,
      );
      expect(sent).toHaveLength(2);
    });
  });

  it('keeps the reason of a stopped swap when the next node is down', async () => {
    const swapData = {
      type: 'TriggerSmartContract',
      parameter: {
        owner_address: hex(ME),
        contract_address: hex(ROUTER),
        data: DATA,
        call_value: 1000000,
      },
    };
    node.energy = 9000000;
    node.downHost = 'free.test';
    await expect(swap(swapData, '30')).rejects.toMatchObject({
      userTitle: 'Network fee changed',
    });
    expect(sent).toHaveLength(0);
  });

  describe('a token payment', () => {
    const send = maxNetworkFee =>
      TronChain().sendToken({
        from: ME,
        to: OTHER,
        contractAddress: ROUTER,
        amount: '1',
        decimal: 6,
        privateKey: KEY,
        maxNetworkFee,
      });
    const signedLimit = () => sent[0].raw_data.fee_limit;

    it('is never signed above the "Max Fee" on the screen', async () => {
      // 25 TRX, times three.
      node.energy = 250000;
      // waitForConfirmation then looks at what the token contract did.
      await expect(send('30')).resolves.toMatchObject({isToken: true});
      expect(signedLimit()).toBe(30000000);
    });

    it('is not signed when it now needs more than that', async () => {
      node.energy = 700000;
      await expect(send('30')).rejects.toMatchObject({
        userTitle: 'Network fee changed',
      });
      expect(sent).toHaveLength(0);
    });

    it('takes the shown limit when no node answers the test run', async () => {
      node.noTestRun = true;
      await send('30');
      expect(signedLimit()).toBe(30000000);
    });
  });

  describe('an approval that is sent', () => {
    const approve = async receipt => {
      node.receipt = receipt;
      jest.useFakeTimers();
      try {
        const result = TronChain()
          .approve({
            from: ME,
            spenderAddress: OTHER,
            contractAddress: ROUTER,
            amountInWei: 5n,
            privateKey: KEY,
          })
          .catch(e => e);
        await jest.advanceTimersByTimeAsync(60000);
        return await result;
      } finally {
        jest.useRealTimers();
      }
    };

    it('may still arrive when it is in no block after 45 s', async () => {
      const error = await approve(undefined);
      expect(sent).toHaveLength(1);
      expect(error).toMatchObject({maybeSent: true, txHash: sent[0].txID});
      expect(approvalErrorToast(error)).toMatchObject({
        title: 'Approval not confirmed',
      });
    });

    it('failed when the network says so', async () => {
      const error = await approve({result: 'OUT_OF_ENERGY'});
      expect(error.message).toMatch(/OUT_OF_ENERGY/);
      expect(error.maybeSent).toBeUndefined();
    });

    it('is done once it is in a block', async () => {
      await expect(approve({result: 'SUCCESS'})).resolves.toMatchObject({
        confirmTransaction: {result: true},
      });
    });
  });

  it('finds the fee of a token whose contract is written in hex', async () => {
    const TRANSFER =
      'ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
    const topicOf = address => hex(address).slice(2).padStart(64, '0');
    const answer = rpcSessionAdapter.getMockImplementation();
    rpcSessionAdapter.mockImplementation(async config => {
      const response = await answer(config);
      if (config.url.includes('triggerconstantcontract')) {
        response.data.logs = [
          {
            address: hex(ROUTER).slice(2),
            topics: [TRANSFER, topicOf(ME), topicOf(OTHER)],
            data: (980000).toString(16).padStart(64, '0'),
          },
        ];
      }
      return response;
    });
    await expect(
      TronChain().getTokenTransferFee({
        from: ME,
        to: OTHER,
        contractAddress: hex(ROUTER),
        amount: '1',
        decimal: 6,
      }),
    ).resolves.toEqual({tokenFee: '0.02', receiverGets: '0.98'});
  });
});
