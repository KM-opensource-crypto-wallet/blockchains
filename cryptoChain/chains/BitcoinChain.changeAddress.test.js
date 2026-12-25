/**
 * The change of a Bitcoin payment goes to an address of the change chain that
 * was never used: one that was used and emptied again would tie the payments
 * together. The history is asked when a payment is really sent; without an
 * answer the payment goes out as before. Real keys and signatures; only the
 * network calls are stubbed.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/BitcoinChain.changeAddress.test.js
 */
import ECPairFactory from 'ecpair';
import ecc from '@bitcoinerlab/secp256k1';
import * as bitcoin from 'bitcoinjs-lib';
import {BitcoinChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/BitcoinChain';
import {
  broadcastBitcoinTransaction,
  fetchBitcoinAddressUsage,
  fetchBitcoinFeeRate,
  fetchBitcoinTransactionDetails,
  fetchBitcoinUTXO,
  isAddressUsageScanAvailable,
} from 'dok-wallet-blockchain-networks/service/bitcoinDataSource';
import {buildAddressByChain} from 'dok-wallet-blockchain-networks/service/bitcoinHdAddress';

jest.mock('dok-wallet-blockchain-networks/config/config', () => ({
  IS_SANDBOX: true,
  config: {
    get BITCOIN_NETWORK_STRING() {
      return require('bitcoinjs-lib').networks.testnet;
    },
  },
}));
// The real ones, without the rest of helper/index (it loads every chain).
jest.mock('dok-wallet-blockchain-networks/helper', () => {
  const BigNumber = require('bignumber.js');
  return {
    convertToSmallAmount: (amount, decimals) =>
      BigInt(new BigNumber(amount).shiftedBy(decimals).toFixed(0)),
    parseBalance: (amount, decimals) =>
      new BigNumber(amount).shiftedBy(-decimals).toFixed(),
    validateNumber: value => (Number(value) > 0 ? Number(value) : null),
    getExplorerTxUrl: () => '',
  };
});
jest.mock('dok-wallet-blockchain-networks/service/bitcoinDataSource', () => ({
  isAddressUsageScanAvailable: jest.fn(),
  fetchBitcoinAddressUsage: jest.fn(),
  fetchBitcoinBalances: jest.fn(),
  fetchBitcoinTransactionDetails: jest.fn(),
  fetchBitcoinUTXO: jest.fn(),
  fetchBitcoinTransactions: jest.fn(),
  fetchBitcoinTransaction: jest.fn(),
  fetchBitcoinRawTransaction: jest.fn(async () => undefined),
  broadcastBitcoinTransaction: jest.fn(),
  fetchBitcoinFeeRate: jest.fn(),
}));

const network = bitcoin.networks.testnet;
const ECPair = ECPairFactory(ecc);
bitcoin.initEccLib(ecc);

const entry = (byte, path, balance = 0) => {
  // eslint-disable-next-line no-undef
  const key = ECPair.fromPrivateKey(Buffer.alloc(32, byte), {network});
  return {
    address: buildAddressByChain('bitcoin', key.publicKey, network),
    derivePath: `m/84'/1'/0'/${path}`,
    privateKey: key.toWIF(),
    balance,
  };
};
const COIN = 100000;
const receive = entry(1, '0/0', COIN);
// Not in the order of their index, as a merged list can be.
const [change0, change1, change2, change3] = [
  entry(2, '1/0'),
  entry(3, '1/1', 700),
  entry(4, '1/2'),
  entry(5, '1/3'),
];
const deriveAddresses = [receive, change3, change0, change1, change2];
const recipient = entry(9, '0/9').address;

const payment = {
  fromAddress: receive.address,
  from: receive.address,
  to: recipient,
  toAddress: recipient,
  amount: '0.0002',
  transactionFee: '0.00001',
  chain_name: 'bitcoin',
  privateKey: receive.privateKey,
  balance: COIN,
  deriveAddresses,
};
const send = extra => BitcoinChain().send({...payment, ...extra});
const changeOf = () => {
  expect(broadcastBitcoinTransaction).toHaveBeenCalledTimes(1);
  const {txHex} = broadcastBitcoinTransaction.mock.calls[0][0];
  const [paid, change] = bitcoin.Transaction.fromHex(txHex).outs;
  expect(bitcoin.address.fromOutputScript(paid.script, network)).toBe(
    recipient,
  );
  expect(change.value).toBe(COIN - 20000 - 1000);
  return bitcoin.address.fromOutputScript(change.script, network);
};
const usageOf = used => {
  fetchBitcoinAddressUsage.mockImplementation(async ({addresses}) =>
    Object.fromEntries(
      addresses.map(address => [
        address,
        used.some(item => item.address === address),
      ]),
    ),
  );
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  const funding = new bitcoin.Transaction();
  // eslint-disable-next-line no-undef
  funding.addInput(Buffer.alloc(32, 7), 0);
  const script = bitcoin.address.toOutputScript(receive.address, network);
  funding.addOutput(script, COIN);
  fetchBitcoinUTXO.mockResolvedValue({
    data: [
      {
        transaction_hash: funding.getId(),
        index: 0,
        value: COIN,
        address: receive.address,
      },
    ],
  });
  fetchBitcoinTransactionDetails.mockImplementation(
    async ({transaction_data}) => ({
      data: transaction_data.map(item => ({
        ...item,
        value: COIN,
        scriptpubkey: script.toString('hex'),
      })),
    }),
  );
  broadcastBitcoinTransaction.mockResolvedValue('txid-1');
  fetchBitcoinFeeRate.mockResolvedValue(10);
  isAddressUsageScanAvailable.mockReturnValue(true);
  usageOf([]);
});
afterEach(() => {
  console.error.mockRestore();
  console.warn.mockRestore();
});

it('skips an empty change address that was used before', async () => {
  usageOf([change0]);
  await expect(send()).resolves.toBe('txid-1');
  expect(changeOf()).toBe(change2.address);
  // Asked once, only for the empty ones, and without their keys.
  expect(fetchBitcoinAddressUsage.mock.calls).toEqual([
    [{addresses: [change0.address, change2.address, change3.address]}],
  ]);
});

it('takes the first change address while none was used', async () => {
  await send();
  expect(changeOf()).toBe(change0.address);
});

it('does not take an address whose history is not known for one never used', async () => {
  fetchBitcoinAddressUsage.mockResolvedValue({
    [change0.address]: true,
    [change3.address]: false,
  });
  await send();
  expect(changeOf()).toBe(change3.address);
});

// It belongs to another account of the phrase: a restore would not find it.
it('never takes an address the user added', async () => {
  const custom = {...entry(6, '1/0'), derivePath: "m/84'/1'/5'/1/0"};
  const added = {...custom, isCustom: true};
  await send({deriveAddresses: [added, ...deriveAddresses]});
  expect(changeOf()).toBe(change0.address);
  broadcastBitcoinTransaction.mockClear();
  await send({deriveAddresses: [receive, added]});
  expect(changeOf()).toBe(receive.address);
});

describe('sends as before', () => {
  it.each([
    ['all of them were used', () => usageOf([change0, change2, change3])],
    [
      'the lookup fails',
      () => fetchBitcoinAddressUsage.mockRejectedValue(new Error('down')),
    ],
    [
      'the lookup answers nothing',
      () => fetchBitcoinAddressUsage.mockResolvedValue(undefined),
    ],
    [
      'there is no lookup',
      () => isAddressUsageScanAvailable.mockReturnValue(false),
    ],
  ])('when %s', async (_, arrange) => {
    arrange();
    await expect(send()).resolves.toBe('txid-1');
    expect(changeOf()).toBe(change0.address);
  });

  it('when the lookup does not answer in time', async () => {
    jest.useFakeTimers();
    try {
      fetchBitcoinAddressUsage.mockReturnValue(new Promise(() => {}));
      const sent = send();
      await jest.advanceTimersByTimeAsync(8000);
      await expect(sent).resolves.toBe('txid-1');
      expect(changeOf()).toBe(change0.address);
    } finally {
      jest.useRealTimers();
    }
  });
});

it('asks nothing when the change address is given, or the wallet has only one address', async () => {
  await send({changeAddress: receive.address});
  expect(changeOf()).toBe(receive.address);
  broadcastBitcoinTransaction.mockClear();
  await send({deriveAddresses: [receive]});
  expect(changeOf()).toBe(receive.address);
  expect(fetchBitcoinAddressUsage).not.toHaveBeenCalled();
});

it('asks nothing while only the fee is worked out', async () => {
  await expect(BitcoinChain().getEstimateFee(payment)).resolves.toMatchObject({
    estimateGas: expect.any(Number),
  });
  expect(fetchBitcoinAddressUsage).not.toHaveBeenCalled();
});
