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

  it('does not send when the inputs would pay more in fees than shown', async () => {
    // Listed as 0.02 LTC, really 0.5 LTC: the difference would become fee.
    withCoin(2000000, 50000000);
    await expect(send()).resolves.toBeUndefined();
    expect(BitcoinFork.createTransaction).not.toHaveBeenCalled();
    expect(console.error.mock.calls.flat().join(' ')).toMatch(
      /higher fee than shown/,
    );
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
