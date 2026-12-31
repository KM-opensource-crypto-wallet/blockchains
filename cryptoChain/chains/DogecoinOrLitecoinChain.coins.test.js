/**
 * Litecoin, Dogecoin and Bitcoin Cash: which coins a payment spends, what
 * happens to a rest too small to send, which addresses are accepted, and which
 * address an imported key gets. Real config, keys and signatures; only the
 * servers are stubbed.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/DogecoinOrLitecoinChain.coins.test.js
 */
import ECPairFactory from 'ecpair';
import ecc from '@bitcoinerlab/secp256k1';
import * as bitcoin from 'bitcoinjs-lib';
import {bech32, bech32m} from 'bech32';
import {config} from 'dok-wallet-blockchain-networks/config/config';
import {BitcoinFork} from 'dok-wallet-blockchain-networks/service/bitcoinFork/bitcoinFork';
import {DogecoinOrLitecoinChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/DogecoinOrLitecoinChain';

jest.mock('utils/wlData', () => ({
  WL_APP_NAME: 'KIML Wallet',
  wlName: 'kimlwallet',
}));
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
jest.mock(
  'dok-wallet-blockchain-networks/service/bitcoinFork/bitcoinFork',
  () => ({
    BitcoinFork: {
      getUTXO: jest.fn(),
      getBalance: jest.fn(),
      getTransactions: jest.fn(),
      fetchTransactionDetails: jest.fn(),
      getTransactionFees: jest.fn(),
      createTransaction: jest.fn(async ({txid}) => txid),
    },
  }),
);
jest.mock('dok-wallet-blockchain-networks/service/bitcoinFork/mempool', () => ({
  Mempool: {fetchTransactionHex: jest.fn(async () => ({data: undefined}))},
}));

const ECPair = ECPairFactory(ecc);
const NETWORKS = {
  dogecoin: config.DOGECOIN_NETWORK_STRING,
  litecoin: config.LITECOIN_NETWORK_STRING,
  bitcoin_cash: config.BITCOIN_CASH_NETWORK,
};
const keyOf = (chain, byte, options) =>
  // eslint-disable-next-line no-undef
  ECPair.fromPrivateKey(Buffer.alloc(32, byte), {
    network: NETWORKS[chain],
    ...options,
  });
const legacyAddress = (chain, byte) =>
  bitcoin.payments.p2pkh({
    pubkey: keyOf(chain, byte).publicKey,
    network: NETWORKS[chain],
  }).address;

// One earlier transaction per coin, so that every coin is real.
let coins;
const arrange = (chain, values) => {
  const {output} = bitcoin.payments.p2pkh({
    pubkey: keyOf(chain, 7).publicKey,
    network: NETWORKS[chain],
  });
  coins = values.map((value, i) => {
    const tx = new bitcoin.Transaction();
    // eslint-disable-next-line no-undef
    tx.addInput(Buffer.alloc(32, i + 1), 0);
    tx.addOutput(output, value);
    return {hash: tx.getId(), vout: 0, value, hex: tx.toHex()};
  });
  BitcoinFork.getUTXO.mockResolvedValue(
    coins.map(({hex: _hex, ...item}) => item),
  );
  BitcoinFork.fetchTransactionDetails.mockImplementation(
    async ({transactionData}) => ({
      data: transactionData.map(({txid, vout, value}) => ({
        txid,
        vout,
        value,
        txhash: coins.find(({hash}) => hash === txid).hex,
      })),
    }),
  );
};
const payment = (chain, amount, transactionFee) => ({
  to: legacyAddress(chain, 8),
  toAddress: legacyAddress(chain, 8),
  from: legacyAddress(chain, 7),
  fromAddress: legacyAddress(chain, 7),
  amount,
  transactionFee,
  privateKey: keyOf(chain, 7).toWIF(),
});
const send = (chain, ...args) =>
  DogecoinOrLitecoinChain(chain).send(payment(chain, ...args));
const sent = () => {
  expect(BitcoinFork.createTransaction).toHaveBeenCalledTimes(1);
  const tx = bitcoin.Transaction.fromHex(
    BitcoinFork.createTransaction.mock.calls[0][0].txHex,
  );
  const spent = tx.ins.map(
    ({hash}) =>
      coins.find(
        // eslint-disable-next-line no-undef
        item => item.hash === Buffer.from(hash).reverse().toString('hex'),
      ).value,
  );
  const outs = tx.outs.map(({value}) => value);
  const sum = list => list.reduce((total, value) => total + value, 0);
  return {spent, outs, fee: sum(spent) - sum(outs), size: tx.virtualSize()};
};

beforeEach(() => {
  jest.clearAllMocks();
  BitcoinFork.getTransactions.mockResolvedValue([]);
  BitcoinFork.getTransactionFees.mockResolvedValue(100);
  ['error', 'warn'].forEach(method =>
    jest.spyOn(console, method).mockImplementation(() => {}),
  );
});
afterEach(() => {
  console.error.mockRestore();
  console.warn.mockRestore();
});

describe('a rest too small to send', () => {
  it.each([
    // [chain, coin, amount, fee, smallest change]
    ['bitcoin_cash', 100000, '0.0009', 1000, 546],
    ['litecoin', 100000, '0.0008', 1000, 5460],
    ['dogecoin', 500000000, '4', 1000000, 1000000],
  ])(
    '%s: goes to the fee, one unit more comes back',
    async (chain, coin, amount, fee, dust) => {
      const sats = Math.round(Number(amount) * 1e8);
      arrange(chain, [sats + fee + dust - 1]);
      await send(chain, amount, String(fee / 1e8));
      expect(sent()).toMatchObject({outs: [sats], fee: fee + dust - 1});

      BitcoinFork.createTransaction.mockClear();
      arrange(chain, [sats + fee + dust]);
      await send(chain, amount, String(fee / 1e8));
      expect(sent()).toMatchObject({outs: [sats, dust], fee});
    },
  );
});

describe('the coins', () => {
  it('spends one coin when one is enough, not the tiny ones before it', async () => {
    arrange('dogecoin', [2000000, 3000000, 900000000, 700000000]);
    await send('dogecoin', '5', '0.01');
    expect(sent().spent).toEqual([700000000]);
  });

  it('shows the fee of the coins it then spends', async () => {
    arrange('dogecoin', [500020000, 300000000, 300000000]);
    const {fee, estimateGas} = await DogecoinOrLitecoinChain(
      'dogecoin',
    ).getEstimateFee(payment('dogecoin', '5'));
    await send('dogecoin', '5', fee);
    const {spent, size} = sent();
    expect(spent).toHaveLength(2);
    expect(Math.abs(size - estimateGas)).toBeLessThanOrEqual(2);
  });

  it('sends everything for Max', async () => {
    arrange('dogecoin', [500000000, 300000000]);
    const {fee} = await DogecoinOrLitecoinChain('dogecoin').getEstimateFee({
      ...payment('dogecoin', '8'),
      sendsAll: true,
    });
    const rest = (8 - Number(fee)).toFixed(8);
    await send('dogecoin', rest, fee);
    const {spent, outs} = sent();
    expect(spent).toHaveLength(2);
    expect(outs).toEqual([Math.round(Number(rest) * 1e8)]);
  });
});

// A coin of Bitcoin Cash can hold a CashToken: its script then starts with the
// token, and our library cannot sign it. Anybody can send one.
describe('Bitcoin Cash coins that hold a token', () => {
  const TOKEN = `ef${'bb'.repeat(32)}1001`;
  // Puts the token in front of the script of the coins with these places.
  const withTokens = places => {
    coins = coins.map((coin, i) => {
      if (!places.includes(i)) {
        return coin;
      }
      const tx = bitcoin.Transaction.fromHex(coin.hex);
      // eslint-disable-next-line no-undef
      const token = Buffer.from(TOKEN, 'hex');
      // eslint-disable-next-line no-undef
      tx.outs[0].script = Buffer.concat([token, tx.outs[0].script]);
      return {...coin, hash: tx.getId(), hex: tx.toHex()};
    });
    BitcoinFork.getUTXO.mockResolvedValue(
      coins.map(({hex: _hex, ...item}) => item),
    );
  };
  const estimate = (amount, extra) =>
    DogecoinOrLitecoinChain('bitcoin_cash').getEstimateFee({
      ...payment('bitcoin_cash', amount),
      ...extra,
    });
  beforeEach(() => BitcoinFork.getTransactionFees.mockResolvedValue(1));

  it('pays with the others', async () => {
    arrange('bitcoin_cash', [60000, 70000, 500000]);
    withTokens([0, 1]);
    const {fee, spendableBalance} = await estimate('0.0005');
    // The screens must not offer the value of the coins left out.
    expect(spendableBalance).toBe('0.005');
    await send('bitcoin_cash', '0.0005', fee);
    expect(sent().spent).toEqual([500000]);
  });

  it('leaves them out of Max', async () => {
    arrange('bitcoin_cash', [1000, 300000, 200000]);
    withTokens([0]);
    const {fee, spendableBalance} = await estimate('0.00501', {sendsAll: true});
    expect(spendableBalance).toBe('0.005');
    const rest = (0.005 - Number(fee)).toFixed(8);
    await send('bitcoin_cash', rest, fee);
    expect(sent().spent.sort()).toEqual([200000, 300000]);
  });

  it('says how much can be sent when the others are not enough', async () => {
    arrange('bitcoin_cash', [400000, 100000]);
    withTokens([0]);
    const refusal = {
      userTitle: 'Transaction not sent',
      message: expect.stringMatching(/0\.001 BCH.*CashTokens/),
    };
    await expect(estimate('0.003')).rejects.toMatchObject(refusal);
    await expect(
      send('bitcoin_cash', '0.003', '0.00001'),
    ).rejects.toMatchObject(refusal);
    expect(BitcoinFork.createTransaction).not.toHaveBeenCalled();
  });

  // Each round asks the server; a stranger can send any number of them.
  it('finds many of them with few questions', async () => {
    const small = Array.from({length: 40}, (_, i) => 60000 + i);
    arrange('bitcoin_cash', [...small, 500000]);
    withTokens(small.map((_, i) => i));
    BitcoinFork.fetchTransactionDetails.mockClear();
    const {fee} = await estimate('0.0005');
    await send('bitcoin_cash', '0.0005', fee);
    expect(sent().spent).toEqual([500000]);
    expect(
      BitcoinFork.fetchTransactionDetails.mock.calls.length,
    ).toBeLessThanOrEqual(6);
  });

  it('refuses when every coin holds one', async () => {
    arrange('bitcoin_cash', [400000]);
    withTokens([0]);
    await expect(estimate('0.004', {sendsAll: true})).rejects.toMatchObject({
      message: expect.stringMatching(/0 BCH.*CashTokens/),
    });
  });
});

// Dogecoin's own rate (0.005 DOGE per byte): far more per byte than the
// address library lets a transaction pay by default.
describe('at 500,000 per byte', () => {
  beforeEach(() => BitcoinFork.getTransactionFees.mockResolvedValue(500000));
  const estimate = (chain, amount, extra) =>
    DogecoinOrLitecoinChain(chain).getEstimateFee({
      ...payment(chain, amount),
      ...extra,
    });

  it.each([['4'], ['48'], ['48.1'], ['48.2'], ['48.4']])(
    'a payment of %s from a coin of 50 has a fee and is sent',
    async amount => {
      arrange('dogecoin', [5000000000]);
      const {fee} = await estimate('dogecoin', amount);
      await send('dogecoin', amount, fee);
      const {fee: paid, size, outs} = sent();
      expect(outs[0]).toBe(Math.round(Number(amount) * 1e8));
      expect(paid / size).toBeGreaterThanOrEqual(825000);
    },
  );

  it('leaves coins alone that cost more than they bring', async () => {
    arrange('dogecoin', [10000000000, ...Array(10).fill(100000000)]);
    const {fee, spendableBalance} = await estimate('dogecoin', '98.3');
    expect(Number(fee)).toBeLessThanOrEqual(1.7);
    expect(spendableBalance).toBeUndefined();
    await send('dogecoin', '98.3', fee);
    expect(sent().spent).toEqual([10000000000]);
  });

  it('says what can be spent when the fee is missing', async () => {
    arrange('dogecoin', [10000000000, ...Array(10).fill(100000000)]);
    const {fee, spendableBalance} = await estimate('dogecoin', '99.5');
    expect(spendableBalance).toBe('100');
    const amount = (100 - Number(fee)).toFixed(8);
    await send('dogecoin', amount, fee);
    expect(sent().spent).toEqual([10000000000]);
  });
});

describe('addresses', () => {
  const isValid = (chain, address) =>
    DogecoinOrLitecoinChain(chain).isValidAddress({address});
  // eslint-disable-next-line no-undef
  const hash = Buffer.alloc(20, 7);

  it('accepts a script address of Bitcoin Cash (multisig, exchanges)', () => {
    [
      'bitcoincash:ppm2qsznhks23z7629mms6s4cwef74vcwvn0h829pq',
      'ppm2qsznhks23z7629mms6s4cwef74vcwvn0h829pq',
      'qpm2qsznhks23z7629mms6s4cwef74vcwvy22gdx6a',
    ].forEach(address => expect(isValid('bitcoin_cash', address)).toBe(true));
    // One letter wrong.
    expect(
      isValid('bitcoin_cash', 'ppm2qsznhks23z7629mms6s4cwef74vcwvn0h829pp'),
    ).toBe(false);
  });

  it('pays such an address with its own script', async () => {
    arrange('bitcoin_cash', [100000]);
    const to = 'ppm2qsznhks23z7629mms6s4cwef74vcwvn0h829pq';
    await DogecoinOrLitecoinChain('bitcoin_cash').send({
      ...payment('bitcoin_cash', '0.0005', '0.00001'),
      to,
    });
    const {txHex} = BitcoinFork.createTransaction.mock.calls[0][0];
    // OP_HASH160 <20 bytes> OP_EQUAL
    expect(
      bitcoin.Transaction.fromHex(txHex).outs[0].script.toString('hex'),
    ).toBe('a91476a04053bda0a88bda5177b86a15c3b29f55987387');
  });

  it('refuses bitcoincash1…, which is no cash address', () => {
    const segwit = bech32.encode('bitcoincash', [0, ...bech32.toWords(hash)]);
    expect(isValid('bitcoin_cash', segwit)).toBe(false);
    // The library itself must not build an output for it either.
    expect(() =>
      bitcoin.address.toOutputScript(segwit, NETWORKS.bitcoin_cash),
    ).toThrow('invalid prefix');
  });

  it('refuses doge1…: Dogecoin has no such addresses, the money would be lost', async () => {
    const doge1 = bech32.encode('doge', [0, ...bech32.toWords(hash)]);
    expect(isValid('dogecoin', doge1)).toBe(false);
    expect(isValid('dogecoin', legacyAddress('dogecoin', 8))).toBe(true);
    arrange('dogecoin', [900000000]);
    await DogecoinOrLitecoinChain('dogecoin')
      .send({...payment('dogecoin', '5', '0.01'), to: doge1})
      .catch(() => {});
    expect(BitcoinFork.createTransaction).not.toHaveBeenCalled();
  });

  it('still accepts ltc1…', () => {
    expect(
      isValid('litecoin', bech32.encode('ltc', [0, ...bech32.toWords(hash)])),
    ).toBe(true);
  });
});

describe('a Litecoin SegWit address', () => {
  const ltc = (version, size) =>
    (version ? bech32m : bech32).encode('ltc', [
      version,
      // eslint-disable-next-line no-undef
      ...bech32.toWords(Buffer.alloc(size, 7)),
    ]);
  const isValid = address =>
    DogecoinOrLitecoinChain('litecoin').isValidAddress({address});

  it('is taken in the versions in use', async () => {
    bitcoin.initEccLib(ecc);
    [ltc(0, 20), ltc(0, 32), ltc(1, 32)].forEach(address =>
      expect(isValid(address)).toBe(true),
    );
    arrange('litecoin', [100000]);
    await DogecoinOrLitecoinChain('litecoin').send({
      ...payment('litecoin', '0.0005', '0.00001'),
      to: ltc(1, 32),
    });
    expect(sent().outs[0]).toBe(50000);
  });

  it('is refused in a version that is not in use yet', async () => {
    [2, 8, 9, 16].forEach(version =>
      expect(isValid(ltc(version, 32))).toBe(false),
    );
    arrange('litecoin', [100000]);
    const unused = {
      ...payment('litecoin', '0.0005', '0.00001'),
      to: ltc(2, 32),
      toAddress: ltc(2, 32),
    };
    const chain = DogecoinOrLitecoinChain('litecoin');
    await expect(chain.send(unused)).rejects.toThrow(/not a Litecoin address/);
    await expect(chain.getEstimateFee(unused)).rejects.toThrow(
      /not a Litecoin address/,
    );
    expect(BitcoinFork.createTransaction).not.toHaveBeenCalled();
  });
});

describe('an imported Litecoin key', () => {
  const importKey = (options, extra) =>
    DogecoinOrLitecoinChain('litecoin').createWalletByPrivateKey({
      privateKey: keyOf('litecoin', 7, options).toWIF(),
      ...extra,
    });
  const legacy = legacyAddress('litecoin', 7);
  const segwit = bitcoin.payments.p2wpkh({
    pubkey: keyOf('litecoin', 7).publicKey,
    network: NETWORKS.litecoin,
  }).address;
  const balances = values =>
    BitcoinFork.getBalance.mockImplementation(
      async ({address}) => values[address] ?? '0',
    );

  it.each([
    ['ltc1… when it is empty, as the phrase gives it', {}, segwit],
    ['ltc1… when the money is there', {[segwit]: '5'}, segwit],
    ['L… when the money is there', {[legacy]: '5'}, legacy],
    ['the one with more', {[legacy]: '50', [segwit]: '6'}, legacy],
  ])('gets %s', async (_, values, expected) => {
    balances(values);
    await expect(importKey()).resolves.toEqual({
      address: expected,
      privateKey: keyOf('litecoin', 7).toWIF(),
    });
  });

  it('gets L… when both are empty and only that one was used', async () => {
    balances({});
    const used = (...addresses) =>
      BitcoinFork.getTransactions.mockImplementation(async ({address}) =>
        addresses.includes(address) ? [{hash: 'tx'}] : [],
      );
    used(legacy);
    await expect(importKey()).resolves.toMatchObject({address: legacy});
    used(legacy, segwit);
    await expect(importKey()).resolves.toMatchObject({address: segwit});
    used();
    await expect(importKey()).resolves.toMatchObject({address: segwit});
  });

  it('is not imported with a guessed address when nobody answers', async () => {
    BitcoinFork.getBalance.mockRejectedValue(new Error('down'));
    await expect(importKey()).rejects.toThrow('did not answer');
  });

  it('keeps the address of its backup, but only one the key gives', async () => {
    balances({[segwit]: '5'});
    await expect(importKey({}, {knownAddress: legacy})).resolves.toMatchObject({
      address: legacy,
    });
    expect(BitcoinFork.getBalance).not.toHaveBeenCalled();
    await expect(
      importKey({}, {knownAddress: legacyAddress('litecoin', 9)}),
    ).resolves.toMatchObject({address: segwit});
  });

  it('gets L… when it is an old one (uncompressed): segwit cannot use it', async () => {
    const {address} = await importKey({compressed: false});
    expect(address).toMatch(/^L/);
    expect(address).not.toBe(legacy);
    expect(BitcoinFork.getBalance).not.toHaveBeenCalled();
  });

  it('asks nothing for Dogecoin', async () => {
    const {address} = await DogecoinOrLitecoinChain(
      'dogecoin',
    ).createWalletByPrivateKey({privateKey: keyOf('dogecoin', 7).toWIF()});
    expect(address).toBe(legacyAddress('dogecoin', 7));
    expect(BitcoinFork.getBalance).not.toHaveBeenCalled();
  });
});
