/**
 * Which coins a Bitcoin payment spends, and what happens to a rest that is too
 * small to send. Real keys and signatures; only the network calls are stubbed.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/BitcoinChain.coins.test.js
 */
import ECPairFactory from 'ecpair';
import ecc from '@bitcoinerlab/secp256k1';
import {bech32, bech32m} from 'bech32';
import * as bitcoin from 'bitcoinjs-lib';
import {BitcoinChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/BitcoinChain';
import {
  broadcastBitcoinTransaction,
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

const entry = (byte, path) => {
  // eslint-disable-next-line no-undef
  const key = ECPair.fromPrivateKey(Buffer.alloc(32, byte), {network});
  return {
    address: buildAddressByChain('bitcoin', key.publicKey, network),
    derivePath: `m/84'/1'/0'/${path}`,
    privateKey: key.toWIF(),
  };
};
const [A, B, C] = [entry(1, '0/0'), entry(2, '0/1'), entry(3, '0/2')];
const change = entry(4, '1/0');
const recipient = entry(9, '0/9').address;

let coins;
let funding;
// One transaction per coin, so that every coin is real.
const arrange = list => {
  coins = list.map(([owner, value], i) => {
    const tx = new bitcoin.Transaction();
    // eslint-disable-next-line no-undef
    tx.addInput(Buffer.alloc(32, i + 1), 0);
    tx.addOutput(bitcoin.address.toOutputScript(owner.address, network), value);
    return {
      transaction_hash: tx.getId(),
      index: 0,
      value,
      address: owner.address,
      hex: tx.toHex(),
    };
  });
  funding = Object.fromEntries(
    coins.map(item => [item.transaction_hash, item]),
  );
};
const balanceOf = ({address}) =>
  coins
    .filter(item => item.address === address)
    .reduce((sum, item) => sum + item.value, 0);
const addresses = extra =>
  [A, B, C, change].map(item => ({
    ...item,
    balance: String(balanceOf(item)),
    ...extra?.[item.address],
  }));
const payment = extra => ({
  fromAddress: A.address,
  from: A.address,
  to: recipient,
  toAddress: recipient,
  transactionFee: '0.00001',
  chain_name: 'bitcoin',
  privateKey: A.privateKey,
  balance: String(balanceOf(A)),
  deriveAddresses: addresses(),
  ...extra,
});
const send = extra => BitcoinChain().send(payment(extra));
const picked = list =>
  list.map(i => ({
    txid: coins[i].transaction_hash,
    vout: 0,
    value: coins[i].value / 1e8,
    fromAddress: coins[i].address,
  }));
// {spent: values, outs: values, fee}
const sent = () => {
  expect(broadcastBitcoinTransaction).toHaveBeenCalledTimes(1);
  const tx = bitcoin.Transaction.fromHex(
    broadcastBitcoinTransaction.mock.calls[0][0].txHex,
  );
  const spent = tx.ins.map(
    // eslint-disable-next-line no-undef
    ({hash}) => funding[Buffer.from(hash).reverse().toString('hex')].value,
  );
  const outs = tx.outs.map(({value}) => value);
  const sum = list => list.reduce((total, value) => total + value, 0);
  return {spent, outs, fee: sum(spent) - sum(outs), size: tx.virtualSize()};
};

beforeEach(() => {
  jest.clearAllMocks();
  ['error', 'warn'].forEach(method =>
    jest.spyOn(console, method).mockImplementation(() => {}),
  );
  fetchBitcoinUTXO.mockImplementation(async ({derive_addresses}) => ({
    data: coins
      .filter(item =>
        derive_addresses.some(({address}) => address === item.address),
      )
      .map(({hex: _hex, ...item}) => item),
  }));
  fetchBitcoinTransactionDetails.mockImplementation(
    async ({transaction_data}) => ({
      data: transaction_data.map(item => ({
        ...item,
        scriptpubkey: bitcoin.address
          .toOutputScript(item.fromAddress, network)
          .toString('hex'),
      })),
    }),
  );
  broadcastBitcoinTransaction.mockResolvedValue('txid-1');
  fetchBitcoinFeeRate.mockResolvedValue(5);
  isAddressUsageScanAvailable.mockReturnValue(false);
});
afterEach(() => {
  console.error.mockRestore();
  console.warn.mockRestore();
});

describe('the receiver', () => {
  const testAddress = (version, size) =>
    (version ? bech32m : bech32).encode('tb', [
      version,
      // eslint-disable-next-line no-undef
      ...bech32.toWords(Buffer.alloc(size, 7)),
    ]);

  it('can be a Taproot address', async () => {
    arrange([[A, 100000]]);
    const to = testAddress(1, 32);
    await expect(send({amount: '0.0005', to})).resolves.toBe('txid-1');
    expect(sent().outs[0]).toBe(50000);
  });

  it('is refused in a SegWit version that is not in use yet', async () => {
    arrange([[A, 100000]]);
    const to = testAddress(2, 32);
    await expect(send({amount: '0.0005', to})).resolves.toBeUndefined();
    await expect(
      BitcoinChain().getEstimateFee(
        payment({amount: '0.0005', to, toAddress: to}),
      ),
    ).rejects.toThrow(/not a Bitcoin address/);
    expect(broadcastBitcoinTransaction).not.toHaveBeenCalled();
  });
});

describe('a rest too small to send', () => {
  it('goes to the fee: the network would refuse the payment', async () => {
    arrange([[A, 100000]]);
    await expect(send({amount: '0.0009870'})).resolves.toBe('txid-1');
    expect(sent()).toMatchObject({outs: [98700], fee: 1300});
  });

  it('comes back from 546 on', async () => {
    arrange([[A, 100000]]);
    await expect(send({amount: '0.00098454'})).resolves.toBe('txid-1');
    expect(sent()).toMatchObject({outs: [98454, 546], fee: 1000});
  });
});

describe('the coins', () => {
  it('spends one coin when one is enough, and leaves a tiny one alone', async () => {
    arrange([
      [A, 600],
      [B, 100000000],
    ]);
    await send({amount: '0.5'});
    expect(sent().spent).toEqual([100000000]);
  });

  it('leaves a coin of an inscription’s size alone while others are enough', async () => {
    arrange([
      [A, 10000],
      [A, 100000],
    ]);
    await send({amount: '0.00005'});
    expect(sent().spent).toEqual([100000]);
  });

  it('spends no second coin when the first covers amount and fee exactly', async () => {
    arrange([
      [A, 51000],
      [B, 70000],
    ]);
    await send({amount: '0.0005'});
    expect(sent()).toMatchObject({spent: [51000], outs: [50000], fee: 1000});
  });

  it('spends all of them for Max', async () => {
    arrange([
      [A, 600],
      [B, 50000],
      [C, 40000],
    ]);
    await send({amount: '0.000896'});
    const {spent, outs, fee} = sent();
    expect(spent).toHaveLength(3);
    expect(outs).toEqual([89600]);
    expect(fee).toBe(1000);
  });

  it('finds coins on addresses whose saved balance is old', async () => {
    arrange([
      [A, 30000],
      [C, 90000],
    ]);
    await send({
      amount: '0.0008',
      deriveAddresses: addresses({[C.address]: {balance: '0'}}),
    });
    expect(sent().spent).toEqual([90000]);
  });

  it('says so when they are not enough any more, and sends nothing', async () => {
    arrange([[A, 30000]]);
    await expect(send({amount: '0.0008'})).rejects.toMatchObject({
      userTitle: 'Transaction not sent',
      message: expect.stringContaining('not enough'),
    });
    expect(broadcastBitcoinTransaction).not.toHaveBeenCalled();
  });
});

describe('coins picked by hand', () => {
  it('spends a picked coin of a second address too', async () => {
    arrange([
      [A, 50000],
      [A, 50000],
      [B, 50000],
    ]);
    await send({amount: '0.0009', selectedUTXOs: picked([0, 2])});
    expect(sent()).toMatchObject({spent: [50000, 50000], fee: 1000});
    const inputs = bitcoin.Transaction.fromHex(
      broadcastBitcoinTransaction.mock.calls[0][0].txHex,
    ).ins.map(({hash}) =>
      // eslint-disable-next-line no-undef
      Buffer.from(hash).reverse().toString('hex'),
    );
    expect(inputs.sort()).toEqual(
      [coins[0], coins[2]].map(item => item.transaction_hash).sort(),
    );
  });

  it('never takes a coin that was not picked', async () => {
    arrange([
      [A, 50000],
      [B, 90000],
    ]);
    await expect(
      send({amount: '0.0008', selectedUTXOs: picked([0])}),
    ).rejects.toMatchObject({userTitle: 'Transaction not sent'});
    expect(broadcastBitcoinTransaction).not.toHaveBeenCalled();
  });
});

describe('the fee shown', () => {
  const estimate = extra => BitcoinChain().getEstimateFee(payment(extra));

  it('is for the coins the payment then spends', async () => {
    arrange([
      [A, 50100],
      [B, 30000],
      [C, 30000],
    ]);
    // 50100 covers the amount, but not with its fee.
    const {fee, estimateGas} = await estimate({amount: '0.0005'});
    await send({amount: '0.0005', transactionFee: fee});
    const {spent, size} = sent();
    expect(spent).toHaveLength(2);
    expect(Math.abs(size - estimateGas)).toBeLessThanOrEqual(2);
  });

  it('is for all coins when everything is sent', async () => {
    arrange([
      [A, 20000],
      [B, 50000],
    ]);
    const {estimateGas} = await estimate({amount: '0.0007', sendsAll: true});
    // Two inputs and one output.
    expect(estimateGas).toBeGreaterThan(170);
    expect(estimateGas).toBeLessThan(180);
  });

  // 5 sat/vB x 1.65 = 8. Change of a few hundred to a few thousand sats was
  // left out of the estimate and then sent, for the fee without it.
  it.each([[97000], [98000], [98300], [98600], [99000]])(
    'pays its rate also when little change is left (%i of 100000)',
    async sats => {
      arrange([[A, 100000]]);
      const amount = (sats / 1e8).toFixed(8);
      const {fee} = await estimate({amount});
      await send({amount, transactionFee: fee});
      const {fee: paid, size} = sent();
      expect(paid / size).toBeGreaterThanOrEqual(8);
    },
  );

  it('at 1 sat per byte is never below it', async () => {
    fetchBitcoinFeeRate.mockResolvedValue(1);
    for (let sats = 60000; sats < 60020; sats++) {
      arrange([[A, 100000]]);
      const amount = (sats / 1e8).toFixed(8);
      const {fee} = await estimate({amount, feesType: 'normal'});
      await send({amount, transactionFee: fee});
      const {fee: paid, size} = sent();
      expect(paid / size).toBeGreaterThanOrEqual(1);
      broadcastBitcoinTransaction.mockClear();
    }
  });

  describe('with many tiny coins', () => {
    beforeEach(() => {
      fetchBitcoinFeeRate.mockResolvedValue(10);
      arrange([[A, 100000], ...Array.from({length: 40}, () => [B, 600])]);
    });

    it('does not pay for them: they cost more than they bring', async () => {
      const {fee, spendableBalance} = await estimate({amount: '0.00098'});
      expect(spendableBalance).toBeUndefined();
      expect(Number(fee)).toBeLessThan(0.00002);
      await send({amount: '0.00098', transactionFee: fee});
      expect(sent().spent).toEqual([100000]);
    });

    it('says what can be spent when the fee is missing', async () => {
      const {fee, spendableBalance} = await estimate({amount: '0.000995'});
      expect(spendableBalance).toBe('0.001');
      const amount = (0.001 - Number(fee)).toFixed(8);
      await send({amount, transactionFee: fee});
      expect(sent()).toMatchObject({
        spent: [100000],
        outs: [Math.round(Number(amount) * 1e8)],
      });
    });
  });

  it('is refused with a reason when the saved balance is too high', async () => {
    arrange([[A, 30000]]);
    await expect(
      estimate({amount: '0.0008', balance: '90000'}),
    ).rejects.toMatchObject({userTitle: 'Transaction not sent'});
  });

  // MAX of a swap keeps twice the fee back: the memo of the order and a rate
  // that goes up must still fit.
  it('leaves MAX enough for a memo or a higher rate', async () => {
    arrange([[A, 5000000]]);
    const {fee} = await estimate({amount: '0.05', sendsAll: true});
    const amount = (0.05 - 2 * Number(fee)).toFixed(8);
    const fits = async extra =>
      Number((await estimate({amount, ...extra})).fee) <= 0.05 - amount + 1e-9;
    expect(await fits({memo: 'ab'.repeat(80)})).toBe(true);
    const rate = await fetchBitcoinFeeRate();
    fetchBitcoinFeeRate.mockResolvedValue(rate * 1.4);
    expect(await fits()).toBe(true);
  });

  it('counts a memo', async () => {
    arrange([[A, 100000]]);
    const memo = 'ab'.repeat(60);
    const plain = await estimate({amount: '0.0005'});
    const {fee, estimateGas} = await estimate({amount: '0.0005', memo});
    expect(estimateGas - plain.estimateGas).toBe(71);
    await send({amount: '0.0005', memo, transactionFee: fee});
    expect(sent().fee / sent().size).toBeGreaterThanOrEqual(8);
  });
});
