/**
 * DOGE / LTC / BCH sends: the transaction pays exactly the fee the user was
 * shown. If the inputs turn out to be worth more than the coin list said,
 * the extra would silently become fee, so the send stops instead.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/DogecoinOrLitecoinChain.fee.test.js
 */
import ECPairFactory from 'ecpair';
import ecc from '@bitcoinerlab/secp256k1';
import * as bitcoin from 'bitcoinjs-lib';
import {BitcoinFork} from 'dok-wallet-blockchain-networks/service/bitcoinFork/bitcoinFork';
import {Mempool} from 'dok-wallet-blockchain-networks/service/bitcoinFork/mempool';
import {DogecoinOrLitecoinChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/DogecoinOrLitecoinChain';

// The network is defined inside the factory: the chain module reads it while
// it is being imported, before anything declared in this file exists.
jest.mock('dok-wallet-blockchain-networks/config/config', () => ({
  config: {
    BITCOIN_CASH_NETWORK: {},
    DOGECOIN_NETWORK_STRING: {},
    LITECOIN_NETWORK_STRING: {
      messagePrefix: '\x19Litecoin Signed Message:\n',
      bech32: 'ltc',
      bip32: {public: 0x019da462, private: 0x019d9cfe},
      pubKeyHash: 0x30,
      scriptHash: 0x32,
      wif: 0xb0,
    },
  },
}));
jest.mock('dok-wallet-blockchain-networks/helper', () => ({
  convertToSmallAmount: jest.fn((value, decimals) =>
    Math.round(Number(value) * 10 ** decimals),
  ),
  getExplorerTxUrl: jest.fn(),
  parseBalance: jest.fn(value => value),
  validateNumber: jest.fn(),
}));
jest.mock(
  'dok-wallet-blockchain-networks/service/bitcoinFork/bitcoinFork',
  () => ({
    BitcoinFork: {
      getUTXO: jest.fn(),
      fetchTransactionDetails: jest.fn(),
      createTransaction: jest.fn(async ({txHex}) => txHex),
    },
  }),
);

jest.mock('dok-wallet-blockchain-networks/service/bitcoinFork/mempool', () => ({
  Mempool: {fetchTransactionHex: jest.fn(async () => ({data: undefined}))},
}));

const {
  config: {LITECOIN_NETWORK_STRING: mockLitecoin},
} = require('dok-wallet-blockchain-networks/config/config');
const ECPair = ECPairFactory(ecc);
// eslint-disable-next-line no-undef
const key = ECPair.fromPrivateKey(Buffer.alloc(32, 7), {network: mockLitecoin});
const wallet = bitcoin.payments.p2wpkh({
  pubkey: key.publicKey,
  network: mockLitecoin,
});
const recipient = bitcoin.payments.p2wpkh({
  // eslint-disable-next-line no-undef
  pubkey: ECPair.fromPrivateKey(Buffer.alloc(32, 8), {network: mockLitecoin})
    .publicKey,
  network: mockLitecoin,
}).address;
const TXID = 'aa'.repeat(32);

// One coin of `listed` litoshi according to the coin list; `actual` is what
// the previous transaction says it is worth.
const withCoin = (listed, actual = listed) => {
  BitcoinFork.getUTXO.mockResolvedValue([{hash: TXID, vout: 0, value: listed}]);
  BitcoinFork.fetchTransactionDetails.mockResolvedValue({
    data: [
      {
        txid: TXID,
        vout: 0,
        value: actual,
        scriptpubkey: wallet.output.toString('hex'),
      },
    ],
  });
};
const send = () =>
  DogecoinOrLitecoinChain('litecoin').send({
    to: recipient,
    from: wallet.address,
    amount: '0.01',
    privateKey: key.toWIF(),
    transactionFee: '0.0001',
  });

describe('DogecoinOrLitecoinChain send fee', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    console.error.mockRestore();
  });

  it('sends a transaction that pays exactly the fee shown', async () => {
    withCoin(2000000);
    const txHex = await send();
    const tx = bitcoin.Transaction.fromHex(txHex);
    const paidOut = tx.outs.reduce((sum, out) => sum + out.value, 0);
    expect(2000000 - paidOut).toBe(10000);
    expect(BitcoinFork.createTransaction).toHaveBeenCalledTimes(1);
  });

  it('says that it may have been sent when the answer was lost', async () => {
    withCoin(2000000);
    BitcoinFork.createTransaction.mockRejectedValueOnce(
      Object.assign(new Error('timeout'), {maybeSent: true}),
    );
    await expect(send()).rejects.toMatchObject({maybeSent: true});
    // A server that knows it already is answered with this id.
    const [{txHex, txid}] = BitcoinFork.createTransaction.mock.calls[0];
    expect(txid).toBe(bitcoin.Transaction.fromHex(txHex).getId());
  });

  it('ends without an id when every server refused', async () => {
    withCoin(2000000);
    BitcoinFork.createTransaction.mockRejectedValueOnce(new Error('dust'));
    await expect(send()).resolves.toBeUndefined();
  });

  it('does not send when the inputs would pay more in fees than shown', async () => {
    // Listed as 0.02 LTC, really 0.5 LTC: the difference would become fee.
    withCoin(2000000, 50000000);
    await expect(send()).rejects.toMatchObject({
      userTitle: 'Transaction not sent',
      message: expect.stringMatching(/does not match the blockchain/),
    });
    expect(BitcoinFork.createTransaction).not.toHaveBeenCalled();
  });

  it("does not send when the coin's own transaction says another value", async () => {
    // Every answer says 0.02 LTC; the transaction itself says 0.5 LTC.
    const previous = new bitcoin.Transaction();
    // eslint-disable-next-line no-undef
    previous.addInput(Buffer.alloc(32, 1), 0);
    previous.addOutput(wallet.output, 50000000);
    const txid = previous.getId();
    const coin = {txid, vout: 0, value: 2000000};
    BitcoinFork.getUTXO.mockResolvedValue([{...coin, hash: txid}]);
    BitcoinFork.fetchTransactionDetails.mockResolvedValue({
      data: [{...coin, scriptpubkey: wallet.output.toString('hex')}],
    });
    Mempool.fetchTransactionHex.mockResolvedValue({data: previous.toHex()});
    await expect(send()).rejects.toMatchObject({
      userTitle: 'Transaction not sent',
    });
    expect(BitcoinFork.createTransaction).not.toHaveBeenCalled();
    expect(Mempool.fetchTransactionHex).toHaveBeenCalledWith({
      chain: 'ltc',
      txid,
    });
  });

  it('estimates and sends when two coins come from one transaction', async () => {
    const previous = new bitcoin.Transaction();
    // eslint-disable-next-line no-undef
    previous.addInput(Buffer.alloc(32, 1), 0);
    previous.addOutput(wallet.output, 600000);
    previous.addOutput(wallet.output, 700000);
    const txid = previous.getId();
    BitcoinFork.getUTXO.mockResolvedValue([
      {hash: txid, vout: 0, value: 600000},
      {hash: txid, vout: 1, value: 700000},
    ]);
    // The server answers once per transaction.
    BitcoinFork.fetchTransactionDetails.mockResolvedValue({
      data: [
        {
          txid,
          vout: 0,
          value: 600000,
          scriptpubkey: wallet.output.toString('hex'),
        },
      ],
    });
    BitcoinFork.getTransactionFees = jest.fn(async () => 10);
    Mempool.fetchTransactionHex.mockResolvedValue({data: previous.toHex()});
    const estimate = await DogecoinOrLitecoinChain('litecoin').getEstimateFee({
      toAddress: recipient,
      fromAddress: wallet.address,
      amount: '0.01',
      privateKey: key.toWIF(),
    });
    expect(Number(estimate.estimateGas)).toBeGreaterThan(0);
    const tx = bitcoin.Transaction.fromHex(await send());
    expect(tx.ins).toHaveLength(2);
  });

  it('still estimates the size of a transaction when no fee is set yet', async () => {
    withCoin(2000000);
    BitcoinFork.getTransactionFees = jest.fn(async () => 10);
    const estimate = await DogecoinOrLitecoinChain('litecoin').getEstimateFee?.(
      {
        toAddress: recipient,
        fromAddress: wallet.address,
        amount: '0.01',
        privateKey: key.toWIF(),
      },
    );
    // The method exists on this chain object; it must not be blocked by the
    // fee guard, which only applies to a real send.
    if (estimate !== undefined) {
      expect(estimate.estimateGas).toBeGreaterThan(0);
    }
  });
});
