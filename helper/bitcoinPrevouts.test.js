/**
 * The coins a transaction spends are worth what their own transaction says,
 * never what a server says about them.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/bitcoinPrevouts.test.js
 */
import * as bitcoin from 'bitcoinjs-lib';
import {Buffer} from 'buffer';
import {
  PREVOUT_MISSING_MESSAGE,
  PREVOUT_VALUE_MISMATCH_MESSAGE,
  provePrevouts,
} from 'dok-wallet-blockchain-networks/helper/bitcoinPrevouts';

const SCRIPT = Buffer.from(`0014${'11'.repeat(20)}`, 'hex');
const previous = (...values) => {
  const tx = new bitcoin.Transaction();
  tx.addInput(Buffer.alloc(32, values.length), 0);
  values.forEach(value => tx.addOutput(SCRIPT, value));
  return {txid: tx.getId(), hex: tx.toHex()};
};
const A = previous(1000, 2000);
const B = previous(5000);
const script = SCRIPT.toString('hex');

describe('provePrevouts', () => {
  it('keeps the request order and reads legacy coins from their transaction', async () => {
    const own = {derivePath: 'm/0', privateKey: 'k'};
    const result = await provePrevouts({
      requested: [
        {txid: B.txid, vout: 0, value: 5000, ...own},
        {txid: A.txid, vout: 1, value: '2000', ...own},
        {txid: A.txid, vout: 0, value: 1000, ...own},
      ],
      // One answer per transaction is enough: its bytes hold every output.
      rows: [
        {txid: A.txid, vout: 0, value: 1000, txhash: A.hex, privateKey: 'x'},
        {txid: B.txid, vout: 0, value: 5000, txhash: `${B.hex}\n`},
      ],
    });
    expect(result).toEqual([
      {txid: B.txid, vout: 0, value: 5000, txhash: B.hex, ...own},
      {txid: A.txid, vout: 1, value: 2000, txhash: A.hex, ...own},
      {txid: A.txid, vout: 0, value: 1000, txhash: A.hex, ...own},
    ]);
  });

  it.each([
    ['the coin list understates a legacy coin', {txhash: A.hex}],
    ['it understates a segwit coin', {scriptpubkey: script, prevtx: A.hex}],
  ])('stops when %s', async (_name, row) => {
    await expect(
      provePrevouts({
        requested: [{txid: A.txid, vout: 1, value: 1500}],
        rows: [{txid: A.txid, vout: 1, value: 1500, ...row}],
      }),
    ).rejects.toThrow(PREVOUT_VALUE_MISMATCH_MESSAGE);
  });

  it('stops when the details and the coin list differ', async () => {
    await expect(
      provePrevouts({
        requested: [{txid: A.txid, vout: 1, value: 1500}],
        rows: [{txid: A.txid, vout: 1, value: 2000, scriptpubkey: script}],
      }),
    ).rejects.toThrow(PREVOUT_VALUE_MISMATCH_MESSAGE);
  });

  it('asks for the transaction of a coin that got no answer of its own', async () => {
    // Some servers answer once per transaction, also when two of its coins
    // are spent.
    const fetchRawTx = jest.fn(async () => A.hex);
    const request = {
      requested: [
        {txid: A.txid, vout: 0, value: 1000},
        {txid: A.txid, vout: 1, value: 2000},
      ],
      rows: [{txid: A.txid, vout: 0, value: 1000, scriptpubkey: script}],
      fetchRawTx,
      isEstimate: true,
    };
    const coins = await provePrevouts(request);
    expect(coins.map(coin => coin.value)).toEqual([1000, 2000]);
    expect(coins[1].txhash).toBe(A.hex);
    expect(fetchRawTx).toHaveBeenCalledTimes(1);
  });

  it('only fetches what is missing while a fee is worked out', async () => {
    const fetchRawTx = jest.fn(async () => A.hex);
    const answered = {
      requested: [{txid: A.txid, vout: 0, value: 1000}],
      rows: [{txid: A.txid, vout: 0, value: 1000, scriptpubkey: script}],
      fetchRawTx,
      isEstimate: true,
    };
    await provePrevouts(answered);
    expect(fetchRawTx).not.toHaveBeenCalled();
    await provePrevouts({...answered, rows: []});
    expect(fetchRawTx).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['nothing came back', []],
    ['the answer is not a list', undefined],
    ["another transaction's bytes came back", [{txid: A.txid, txhash: B.hex}]],
    ['the output does not exist', [{txid: A.txid, txhash: A.hex}], 7],
  ])('stops when %s', async (_name, rows, vout = 0) => {
    await expect(
      provePrevouts({requested: [{txid: A.txid, vout, value: 1000}], rows}),
    ).rejects.toThrow(PREVOUT_MISSING_MESSAGE);
  });

  describe('segwit coins that come without their transaction', () => {
    const claim = value => ({
      requested: [{txid: A.txid, vout: 1, value}],
      rows: [{txid: A.txid, vout: 1, value, scriptpubkey: script}],
    });

    it('asks another source and stops when the value is wrong', async () => {
      const fetchRawTx = jest.fn(async () => A.hex);
      await expect(provePrevouts({...claim(1500), fetchRawTx})).rejects.toThrow(
        PREVOUT_VALUE_MISMATCH_MESSAGE,
      );
      expect(fetchRawTx).toHaveBeenCalledWith(A.txid);
      await expect(
        provePrevouts({...claim(2000), fetchRawTx}),
      ).resolves.toEqual([
        {txid: A.txid, vout: 1, value: 2000, scriptpubkey: script},
      ]);
    });

    it.each([
      ['fails', async () => Promise.reject(new Error('offline'))],
      ['answers something else', async () => B.hex],
      ['answers no transaction', async () => '<html>'],
    ])(
      'uses the listed value, which the signature commits to, when that %s',
      async (_name, fetchRawTx) => {
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        const [coin] = await provePrevouts({...claim(2000), fetchRawTx});
        expect(coin).toMatchObject({value: 2000, scriptpubkey: script});
        console.warn.mockRestore();
      },
    );
  });
});
