import ECPairFactory from 'ecpair';
import ecc from '@bitcoinerlab/secp256k1';
import * as bitcoin from 'bitcoinjs-lib';
import bs58 from 'bs58';
import {
  getZcashV5SignatureDigest,
  getZcashV5Txid,
} from 'dok-wallet-blockchain-networks/helper/zcashTransaction';
import {
  parseZcashV5,
  splitP2pkhScriptSig,
} from 'dok-wallet-blockchain-networks/cryptoChain/chains/__fixtures__/zcashV5';

const ECPair = ECPairFactory(ecc);

const ZCASH_MAINNET_P2PKH_PREFIX = [0x1c, 0xb8];
const ZCASH_TESTNET_P2PKH_PREFIX = [0x1d, 0x25];

// A made-up upgrade table: the chain tip sits well inside the last epoch.
const TEST_BRANCH_ID = 'deadbeef';
const TEST_TIP_HEIGHT = 5000000;

const loadZcashChain = isSandbox => {
  jest.resetModules();
  jest.doMock('dok-wallet-blockchain-networks/config/config', () => ({
    IS_SANDBOX: isSandbox,
    config: {
      ZCASH_NETWORK_UPGRADES: [
        {name: 'Old', height: 1000, branchId: '11111111'},
        {name: 'Test', height: 2000, branchId: TEST_BRANCH_ID},
      ],
    },
  }));
  jest.doMock('dok-wallet-blockchain-networks/helper', () => ({
    getExplorerTxUrl: jest.fn(),
    parseBalance: jest.fn(value => value),
  }));
  jest.doMock(
    'dok-wallet-blockchain-networks/service/bitcoinFork/bitcoinFork',
    () => ({
      BitcoinFork: {
        getBalance: jest.fn(),
        getTransactions: jest.fn(),
        getTransaction: jest.fn(),
        getUTXO: jest.fn(),
        createTransaction: jest.fn(),
      },
    }),
  );
  jest.doMock(
    'dok-wallet-blockchain-networks/config/bitcoinFork/cipherscan',
    () => ({
      CipherscanAPI: {
        get: jest.fn(async () => ({data: {height: TEST_TIP_HEIGHT}})),
      },
    }),
  );
  jest.doMock(
    'dok-wallet-blockchain-networks/config/bitcoinFork/blockChair',
    () => ({
      BlockChairAPI: {get: jest.fn()},
    }),
  );
  jest.doMock(
    'dok-wallet-blockchain-networks/config/bitcoinFork/zecblock',
    () => ({
      ZecBlockAPI: {get: jest.fn()},
    }),
  );
  const {
    ZcashChain,
  } = require('dok-wallet-blockchain-networks/cryptoChain/chains/ZcashChain');
  return ZcashChain();
};

// The broadcast answers with the id of the transaction it was given, as an
// honest provider does.
const answerWithOwnTxid =
  onHex =>
  ({txHex}) => {
    onHex?.(txHex);
    return Promise.resolve(getZcashV5Txid(parseZcashV5(txHex).tx));
  };

// Parses a raw v5 tx and asserts every input's signature verifies against the
// ZIP 244 digest for the given spent coin values (all spending the signer's
// own P2PKH output) and branch id.
const assertValidZip244Signatures = (rawTxHex, {inputValues, branchIdHex}) => {
  const {tx} = parseZcashV5(rawTxHex);
  expect(tx.branchId).toBe(branchIdHex);
  tx.inputs.forEach((input, index) => {
    const {der, hashType, pubkey} = splitP2pkhScriptSig(input.scriptSig);
    expect(hashType).toBe(0x01);
    const ownScript = bitcoin.payments.p2pkh({pubkey}).output;
    const spent = inputValues.map(value => ({value, script: ownScript}));
    const {signature} = bitcoin.script.signature.decode(
      // eslint-disable-next-line no-undef
      Buffer.concat([der, Buffer.from([hashType])]),
    );
    const digest = getZcashV5SignatureDigest(tx, spent, index);
    expect(ecc.verify(digest, pubkey, signature)).toBe(true);
  });
};

// Decodes a base58check-encoded transparent address and asserts its 2-byte
// version prefix and hash160 payload match what's expected -- exercising the
// same decode path ZcashChain's own encodeZcashTransparentAddress builds,
// without depending on an external test vector.
const assertTransparentAddress = (address, expectedPrefix, publicKey) => {
  const decoded = bs58.decode(address);
  const payload = decoded.subarray(0, decoded.length - 4);
  const checksum = decoded.subarray(decoded.length - 4);
  const expectedChecksum = bitcoin.crypto.hash256(payload).subarray(0, 4);
  // eslint-disable-next-line no-undef
  expect(Buffer.from(checksum)).toEqual(Buffer.from(expectedChecksum));
  expect(Array.from(payload.subarray(0, 2))).toEqual(expectedPrefix);
  // eslint-disable-next-line no-undef
  expect(Buffer.from(payload.subarray(2))).toEqual(
    bitcoin.crypto.hash160(publicKey),
  );
};

afterEach(() => {
  jest.dontMock('dok-wallet-blockchain-networks/config/config');
  jest.dontMock('dok-wallet-blockchain-networks/helper');
  jest.dontMock(
    'dok-wallet-blockchain-networks/service/bitcoinFork/bitcoinFork',
  );
  jest.dontMock('dok-wallet-blockchain-networks/config/bitcoinFork/cipherscan');
  jest.dontMock('dok-wallet-blockchain-networks/config/bitcoinFork/blockChair');
  jest.dontMock('dok-wallet-blockchain-networks/config/bitcoinFork/zecblock');
});

describe('ZcashChain isValidPrivateKey', () => {
  it('returns true for a valid WIF', () => {
    const zcash = loadZcashChain(false);
    // eslint-disable-next-line no-undef
    const keyPair = ECPair.fromPrivateKey(Buffer.alloc(32, 7), {
      network: bitcoin.networks.bitcoin,
    });
    expect(zcash.isValidPrivateKey({privateKey: keyPair.toWIF()})).toBe(true);
  });

  it('returns false for garbage input', () => {
    const zcash = loadZcashChain(false);
    expect(zcash.isValidPrivateKey({privateKey: 'not-a-wif'})).toBe(false);
  });
});

describe('ZcashChain createWalletByPrivateKey', () => {
  it('derives a mainnet t1... address', () => {
    const zcash = loadZcashChain(false);
    // eslint-disable-next-line no-undef
    const keyPair = ECPair.fromPrivateKey(Buffer.alloc(32, 7), {
      network: bitcoin.networks.bitcoin,
    });
    const wif = keyPair.toWIF();
    const {address, privateKey} = zcash.createWalletByPrivateKey({
      privateKey: wif,
    });
    expect(address.startsWith('t1')).toBe(true);
    expect(privateKey).toBe(wif);
    assertTransparentAddress(
      address,
      ZCASH_MAINNET_P2PKH_PREFIX,
      keyPair.publicKey,
    );
  });

  it('derives a testnet tm... address', () => {
    const zcash = loadZcashChain(true);
    // eslint-disable-next-line no-undef
    const keyPair = ECPair.fromPrivateKey(Buffer.alloc(32, 7), {
      network: bitcoin.networks.testnet,
    });
    const wif = keyPair.toWIF();
    const {address, privateKey} = zcash.createWalletByPrivateKey({
      privateKey: wif,
    });
    expect(address.startsWith('tm')).toBe(true);
    expect(privateKey).toBe(wif);
    assertTransparentAddress(
      address,
      ZCASH_TESTNET_P2PKH_PREFIX,
      keyPair.publicKey,
    );
  });
});

describe('ZcashChain getEstimateFee', () => {
  it('computes the ZIP-317 minimum fee, folding a sub-dust remainder into it', async () => {
    const zcash = loadZcashChain(false);
    const {
      BitcoinFork,
    } = require('dok-wallet-blockchain-networks/service/bitcoinFork/bitcoinFork');

    BitcoinFork.getUTXO.mockResolvedValue([
      {hash: '11'.repeat(32), vout: 0, value: 500000},
    ]);
    // 1 input, would-be 2 outputs: fee = 5000 * max(2, 2) = 10000.
    // Change would be 500000 - 490000 - 10000 = 0, below dust, so it folds
    // into the fee instead: fee = total - amount = 10000.
    const result = await zcash.getEstimateFee({
      fromAddress: 't1from',
      amount: '0.0049', // 490000 zatoshi
    });
    expect(result.fee).toBe('10000');
  });

  it('computes the ZIP-317 fee when a real change output is left over', async () => {
    const zcash = loadZcashChain(false);
    const {
      BitcoinFork,
    } = require('dok-wallet-blockchain-networks/service/bitcoinFork/bitcoinFork');

    BitcoinFork.getUTXO.mockResolvedValue([
      {hash: '11'.repeat(32), vout: 0, value: 1000000},
    ]);
    const result = await zcash.getEstimateFee({
      fromAddress: 't1from',
      amount: '0.001', // 100000 zatoshi, well below the UTXO value
    });
    expect(result.fee).toBe('10000');
  });

  it('defaults to the ZIP-317 protocol minimum and exposes Advanced Fees presets', async () => {
    // Recommended must equal today's unchanged fee for anyone who never
    // opens Advanced Fees -- ZIP-317's marginal fee is a network-required
    // minimum, not a Bitcoin-style market rate, so there's no reason to
    // overpay by default.
    const zcash = loadZcashChain(false);
    const {
      BitcoinFork,
    } = require('dok-wallet-blockchain-networks/service/bitcoinFork/bitcoinFork');

    BitcoinFork.getUTXO.mockResolvedValue([
      {hash: '11'.repeat(32), vout: 0, value: 1000000},
    ]);
    const result = await zcash.getEstimateFee({
      fromAddress: 't1from',
      amount: '0.001',
    });
    // 1 input, 1 output (well below balance, so a change output too): 2
    // logical actions * 5000 zat/action minimum.
    expect(result.fee).toBe('10000');
    expect(result.gasFee).toBe(5000);
    expect(result.estimateGas).toBe(2);
    expect(result.feesOptions).toEqual([
      {title: 'Recommended', gasPrice: 5000},
      {title: 'Normal', gasPrice: 7500},
    ]);
  });

  it('charges the higher "Normal" rate when feesType is normal', async () => {
    const zcash = loadZcashChain(false);
    const {
      BitcoinFork,
    } = require('dok-wallet-blockchain-networks/service/bitcoinFork/bitcoinFork');

    BitcoinFork.getUTXO.mockResolvedValue([
      {hash: '11'.repeat(32), vout: 0, value: 1000000},
    ]);
    const result = await zcash.getEstimateFee({
      fromAddress: 't1from',
      amount: '0.001',
      feesType: 'normal',
    });
    // 2 logical actions * 7500 zat/action (1.5x the protocol minimum).
    expect(result.fee).toBe('15000');
    expect(result.gasFee).toBe(7500);
  });

  it('honors a remote-config feeMultiplier override for both presets', async () => {
    const zcash = loadZcashChain(false);
    const {
      BitcoinFork,
    } = require('dok-wallet-blockchain-networks/service/bitcoinFork/bitcoinFork');

    BitcoinFork.getUTXO.mockResolvedValue([
      {hash: '11'.repeat(32), vout: 0, value: 1000000},
    ]);
    const result = await zcash.getEstimateFee({
      fromAddress: 't1from',
      amount: '0.001',
      feeMultiplier: {recommended: 2, normal: 3},
    });
    expect(result.feesOptions).toEqual([
      {title: 'Recommended', gasPrice: 10000},
      {title: 'Normal', gasPrice: 15000},
    ]);
    expect(result.fee).toBe('20000'); // 2 actions * 10000
  });

  it('throws when the UTXO set cannot cover amount + fee', async () => {
    const zcash = loadZcashChain(false);
    const {
      BitcoinFork,
    } = require('dok-wallet-blockchain-networks/service/bitcoinFork/bitcoinFork');

    BitcoinFork.getUTXO.mockResolvedValue([
      {hash: '11'.repeat(32), vout: 0, value: 1000},
    ]);
    await expect(
      zcash.getEstimateFee({fromAddress: 't1from', amount: '0.0001'}),
    ).rejects.toThrow('Insufficient balance');
  });

  it('estimates a fee for a "Max" send, where amount equals the full balance', async () => {
    // The "Max" button passes the full gross balance as `amount`, then nets
    // the returned fee out of it -- it never sends amount + fee on top of
    // the balance. selectUtxosAndFee's strict balance - amount - fee >= 0
    // check can never pass in that case, so getEstimateFee must fall back to
    // estimating the fee for spending every UTXO into a single output.
    const zcash = loadZcashChain(false);
    const {
      BitcoinFork,
    } = require('dok-wallet-blockchain-networks/service/bitcoinFork/bitcoinFork');

    BitcoinFork.getUTXO.mockResolvedValue([
      {hash: '11'.repeat(32), vout: 0, value: 500000},
    ]);
    const result = await zcash.getEstimateFee({
      fromAddress: 't1from',
      amount: '0.005', // 500000 zatoshi == the entire UTXO balance
    });
    // 1 input, 1 output: fee = 5000 * max(1, 2) = 10000.
    expect(result.fee).toBe('10000');
  });

  // Max with the lower fee leaves balance - 10000; "Normal" then asks for the
  // fee of that amount. The caller lowers the amount by the new fee.
  it('estimates the higher fee after "Max" was fitted to the lower one', async () => {
    const zcash = loadZcashChain(false);
    const {
      BitcoinFork,
    } = require('dok-wallet-blockchain-networks/service/bitcoinFork/bitcoinFork');
    BitcoinFork.getUTXO.mockResolvedValue([
      {hash: '11'.repeat(32), vout: 0, value: 300000},
      {hash: '22'.repeat(32), vout: 0, value: 200000},
    ]);
    const result = await zcash.getEstimateFee({
      fromAddress: 't1from',
      amount: '0.0049', // 500000 - 10000 zatoshi
      feesType: 'normal',
    });
    expect(result.fee).toBe('15000');
    expect(result.estimateGas).toBe(2);
  });

  // Max with two coins that cost more than they bring: every estimate counts
  // all of them, because the payment spends all of them.
  it('keeps the fee of "Max" the same when it is asked again', async () => {
    const zcash = loadZcashChain(false);
    const {
      BitcoinFork,
    } = require('dok-wallet-blockchain-networks/service/bitcoinFork/bitcoinFork');
    BitcoinFork.getUTXO.mockResolvedValue(
      [1000000, 3000, 4000].map((value, i) => ({
        hash: `${i + 1}`.repeat(64),
        vout: 0,
        value,
      })),
    );
    for (const amount of ['0.01007', '0.00992', '0.00997']) {
      const result = await zcash.getEstimateFee({
        fromAddress: 't1from',
        amount,
        sendsAll: true,
      });
      expect(result.fee).toBe('15000');
      expect(result.estimateGas).toBe(3);
    }
  });

  // A typed amount that does not fit with the fee: the caller lowers it, and
  // the next estimate is asked with the lowered one. Fewer coins could pay
  // that, so amount and fee would jump with every refresh.
  it('keeps the fee of a lowered amount the same when it is asked again', async () => {
    const zcash = loadZcashChain(false);
    const {
      BitcoinFork,
    } = require('dok-wallet-blockchain-networks/service/bitcoinFork/bitcoinFork');
    BitcoinFork.getUTXO.mockResolvedValue(
      [150000000, 30000000, 3000].map((value, i) => ({
        hash: `${i + 1}`.repeat(64),
        vout: 0,
        value,
      })),
    );
    const estimate = (amount, typedAmount) =>
      zcash.getEstimateFee({fromAddress: 't1from', amount, typedAmount});
    for (const amount of ['1.8', '1.79988']) {
      const result = await estimate(amount, '1.8');
      expect(result.fee).toBe('15000');
      expect(result.estimateGas).toBe(3);
    }
    // The coins were spent elsewhere: what is left decides.
    expect((await estimate('0.5', '9')).fee).toBe('10000');
    // Not a payment of the send form.
    expect((await estimate('0.5')).fee).toBe('10000');
  });

  // The saved balance can be old. The caller fits the amount to this one.
  it('says what the coins hold', async () => {
    const zcash = loadZcashChain(false);
    const {
      BitcoinFork,
    } = require('dok-wallet-blockchain-networks/service/bitcoinFork/bitcoinFork');
    BitcoinFork.getUTXO.mockResolvedValue([
      {hash: '11'.repeat(32), vout: 0, value: 1000000},
    ]);
    const result = await zcash.getEstimateFee({
      fromAddress: 't1from',
      amount: '0.00995',
    });
    expect(result).toMatchObject({fee: '10000', spendableBalance: '1000000'});
  });

  it('refuses an amount above the balance', async () => {
    const zcash = loadZcashChain(false);
    const {
      BitcoinFork,
    } = require('dok-wallet-blockchain-networks/service/bitcoinFork/bitcoinFork');
    BitcoinFork.getUTXO.mockResolvedValue([
      {hash: '11'.repeat(32), vout: 0, value: 500000},
    ]);
    await expect(
      zcash.getEstimateFee({fromAddress: 't1from', amount: '0.00500001'}),
    ).rejects.toThrow('Insufficient balance');
  });

  it('still throws for a dust-only balance that cannot even cover a fee', async () => {
    const zcash = loadZcashChain(false);
    const {
      BitcoinFork,
    } = require('dok-wallet-blockchain-networks/service/bitcoinFork/bitcoinFork');

    BitcoinFork.getUTXO.mockResolvedValue([
      {hash: '11'.repeat(32), vout: 0, value: 1000},
    ]);
    await expect(
      zcash.getEstimateFee({fromAddress: 't1from', amount: '0.00001'}), // 1000 zatoshi == full balance
    ).rejects.toThrow('Insufficient balance');
  });
});

describe('ZcashChain send', () => {
  const setUp = values => {
    const zcash = loadZcashChain(false);
    const {
      BitcoinFork,
    } = require('dok-wallet-blockchain-networks/service/bitcoinFork/bitcoinFork');
    // eslint-disable-next-line no-undef
    const privateKey = ECPair.fromPrivateKey(Buffer.alloc(32, 7), {
      network: bitcoin.networks.bitcoin,
    }).toWIF();
    const {address: from} = zcash.createWalletByPrivateKey({privateKey});
    BitcoinFork.getUTXO.mockResolvedValue(
      values.map((value, i) => ({
        hash: `${i + 1}${i + 1}`.repeat(32),
        vout: 0,
        value,
      })),
    );
    const sent = [];
    BitcoinFork.createTransaction.mockImplementation(
      answerWithOwnTxid(hex => sent.push(hex)),
    );
    return {zcash, sent, from, privateKey};
  };
  const KEY_RECEIVER = 't1QahNjDdibyE4EdYkawUSKBBcVTSqv64CS';

  // Exchanges give out t3 addresses: the money of a script, not of a key.
  it('pays a t3 address with the output script of a script', async () => {
    const {zcash, sent, from, privateKey} = setUp([1000000]);
    // eslint-disable-next-line no-undef
    const hash = Buffer.alloc(20, 9);
    // eslint-disable-next-line no-undef
    const payload = Buffer.concat([Buffer.from([0x1c, 0xbd]), hash]);
    const to = bs58.encode(
      // eslint-disable-next-line no-undef
      Buffer.concat([payload, bitcoin.crypto.hash256(payload).subarray(0, 4)]),
    );
    expect(to.startsWith('t3')).toBe(true);
    expect(zcash.isValidAddress({address: to})).toBe(true);
    await zcash.send({
      to,
      from,
      amount: '0.001',
      privateKey,
      transactionFee: '0.0001',
    });
    const [receiver, change] = parseZcashV5(sent[0]).tx.outputs;
    // OP_HASH160 <20 bytes> OP_EQUAL
    expect(receiver.script.toString('hex')).toBe(
      `a914${hash.toString('hex')}87`,
    );
    expect(receiver.value).toBe(100000n);
    // The change still goes to the wallet's own key.
    expect(change.script.toString('hex')).toMatch(/^76a914[0-9a-f]{40}88ac$/);
    assertValidZip244Signatures(sent[0], {
      inputValues: [1000000n],
      branchIdHex: TEST_BRANCH_ID,
    });
  });

  it('signs nothing for an address of the other network', async () => {
    const {zcash, sent, from, privateKey} = setUp([1000000]);
    await expect(
      zcash.send({
        to: 't27eWDgjFYJGVXmzrXeVjnb5J3uXDM9xH9v',
        from,
        amount: '0.001',
        privateKey,
        transactionFee: '0.0001',
      }),
    ).rejects.toThrow('Invalid Zcash transparent address');
    expect(sent).toEqual([]);
  });

  // The big coin of the estimate was spent meanwhile: four small ones cost
  // twice as much.
  it('signs nothing when the fee is now higher than the one shown', async () => {
    const {zcash, sent, from, privateKey} = setUp([30000, 30000, 30000, 40000]);
    const payment = {to: KEY_RECEIVER, from, amount: '0.001', privateKey};
    for (const transactionFee of ['0.0001', undefined, '0']) {
      await expect(
        zcash.send({...payment, transactionFee}),
      ).rejects.toMatchObject({userTitle: 'Network fee changed'});
    }
    expect(sent).toEqual([]);
    await zcash.send({...payment, transactionFee: '0.0002'});
    expect(sent).toHaveLength(1);
  });

  // A fee the user typed stays on the screen, so the text says what helps.
  it('says that more coins are needed when only the fee of them is missing', async () => {
    const {zcash, sent, from, privateKey} = setUp([100000, 100000, 100000]);
    const payment = {to: KEY_RECEIVER, from, amount: '0.00185', privateKey};
    await expect(
      zcash.send({...payment, gasFee: 10000, transactionFee: '0.0002'}),
    ).rejects.toThrow('Choose another network fee or a smaller amount');
    expect(sent).toEqual([]);
  });

  it('sends when a rest too small to send back goes to the fee', async () => {
    const {zcash, sent, from, privateKey} = setUp([110545]);
    await zcash.send({
      to: KEY_RECEIVER,
      from,
      amount: '0.001',
      privateKey,
      transactionFee: '0.0001',
    });
    expect(parseZcashV5(sent[0]).tx.outputs).toHaveLength(1);
  });

  it('produces a v5 transaction with a valid ZIP 244 signature and returns its txid', async () => {
    const zcash = loadZcashChain(false);
    const {
      BitcoinFork,
    } = require('dok-wallet-blockchain-networks/service/bitcoinFork/bitcoinFork');

    // eslint-disable-next-line no-undef
    const keyPair = ECPair.fromPrivateKey(Buffer.alloc(32, 7), {
      network: bitcoin.networks.bitcoin,
    });
    const wif = keyPair.toWIF();
    const {address: fromAddress} = zcash.createWalletByPrivateKey({
      privateKey: wif,
    });
    const toAddress = 't1QahNjDdibyE4EdYkawUSKBBcVTSqv64CS'; // any valid mainnet P2PKH address

    BitcoinFork.getUTXO.mockResolvedValue([
      {hash: '22'.repeat(32), vout: 0, value: 1000000},
    ]);
    let capturedHex = null;
    BitcoinFork.createTransaction.mockImplementation(
      answerWithOwnTxid(hex => {
        capturedHex = hex;
      }),
    );

    const txid = await zcash.send({
      to: toAddress,
      from: fromAddress,
      amount: '0.001', // 100000 zatoshi
      privateKey: wif,
      transactionFee: '0.001',
    });

    expect(txid).toBe(getZcashV5Txid(parseZcashV5(capturedHex).tx));
    assertValidZip244Signatures(capturedHex, {
      inputValues: [1000000n],
      // The branch of the last upgrade in the mocked table.
      branchIdHex: TEST_BRANCH_ID,
    });
  });

  it('throws when the UTXO set cannot cover amount + fee', async () => {
    const zcash = loadZcashChain(false);
    const {
      BitcoinFork,
    } = require('dok-wallet-blockchain-networks/service/bitcoinFork/bitcoinFork');

    BitcoinFork.getUTXO.mockResolvedValue([
      {hash: '11'.repeat(32), vout: 0, value: 1000},
    ]);
    await expect(
      zcash.send({
        to: 't1QahNjDdibyE4EdYkawUSKBBcVTSqv64CS',
        from: 't1from',
        amount: '0.0001',
        privateKey: 'irrelevant',
        transactionFee: '0.001',
      }),
    ).rejects.toThrow('Insufficient balance');
  });

  it('sends the full balance once the caller nets the estimated "Max" fee out of amount', async () => {
    // Mirrors the real flow: the UI calls getEstimateFee with the gross
    // balance, then calls send() with balance - fee. That net amount must
    // consume every UTXO with no leftover change.
    const zcash = loadZcashChain(false);
    const {
      BitcoinFork,
    } = require('dok-wallet-blockchain-networks/service/bitcoinFork/bitcoinFork');

    // eslint-disable-next-line no-undef
    const keyPair = ECPair.fromPrivateKey(Buffer.alloc(32, 7), {
      network: bitcoin.networks.bitcoin,
    });
    const wif = keyPair.toWIF();
    const {address: fromAddress} = zcash.createWalletByPrivateKey({
      privateKey: wif,
    });
    const toAddress = 't1QahNjDdibyE4EdYkawUSKBBcVTSqv64CS';

    BitcoinFork.getUTXO.mockResolvedValue([
      {hash: '22'.repeat(32), vout: 0, value: 500000},
    ]);

    const {fee} = await zcash.getEstimateFee({
      fromAddress,
      amount: '0.005', // 500000 zatoshi, the full balance
    });
    expect(fee).toBe('10000');

    let capturedHex = null;
    BitcoinFork.createTransaction.mockImplementation(
      answerWithOwnTxid(hex => {
        capturedHex = hex;
      }),
    );

    const txid = await zcash.send({
      to: toAddress,
      from: fromAddress,
      amount: '0.0049', // 500000 - 10000 zatoshi, net of the estimated fee
      privateKey: wif,
      transactionFee: '0.001',
    });

    // Doesn't re-verify the signature itself (see the dedicated signature
    // test above) -- this only confirms the net amount computed from the
    // "Max" fee estimate doesn't trip selectUtxosAndFee's
    // insufficient-balance check when it's actually spent.
    expect(txid).toMatch(/^[0-9a-f]{64}$/);
    expect(parseZcashV5(capturedHex).tx.outputs).toHaveLength(1);
  });

  const decodeOutputValues = rawTxHex =>
    parseZcashV5(rawTxHex).tx.outputs.map(output => output.value);

  it('applies a custom "gasFee" rate above the ZIP-317 minimum', async () => {
    const zcash = loadZcashChain(false);
    const {
      BitcoinFork,
    } = require('dok-wallet-blockchain-networks/service/bitcoinFork/bitcoinFork');

    // eslint-disable-next-line no-undef
    const keyPair = ECPair.fromPrivateKey(Buffer.alloc(32, 7), {
      network: bitcoin.networks.bitcoin,
    });
    const wif = keyPair.toWIF();
    const {address: fromAddress} = zcash.createWalletByPrivateKey({
      privateKey: wif,
    });

    BitcoinFork.getUTXO.mockResolvedValue([
      {hash: '22'.repeat(32), vout: 0, value: 10000000},
    ]);
    let capturedHex = null;
    BitcoinFork.createTransaction.mockImplementation(
      answerWithOwnTxid(hex => {
        capturedHex = hex;
      }),
    );

    await zcash.send({
      to: 't1QahNjDdibyE4EdYkawUSKBBcVTSqv64CS',
      from: fromAddress,
      amount: '0.001', // 100000 zatoshi
      privateKey: wif,
      gasFee: 20000, // above the 5000 zat/action protocol minimum
      transactionFee: '0.001',
    });

    const [recipientValue, changeValue] = decodeOutputValues(capturedHex);
    expect(recipientValue).toBe(100000n);
    // 1 input, 2 outputs -> 2 logical actions (grace floor) * 20000 zat/action.
    expect(changeValue).toBe(10000000n - 100000n - 40000n);
  });

  it('clamps a "gasFee" below the ZIP-317 minimum back up to the minimum', async () => {
    const zcash = loadZcashChain(false);
    const {
      BitcoinFork,
    } = require('dok-wallet-blockchain-networks/service/bitcoinFork/bitcoinFork');

    // eslint-disable-next-line no-undef
    const keyPair = ECPair.fromPrivateKey(Buffer.alloc(32, 7), {
      network: bitcoin.networks.bitcoin,
    });
    const wif = keyPair.toWIF();
    const {address: fromAddress} = zcash.createWalletByPrivateKey({
      privateKey: wif,
    });

    BitcoinFork.getUTXO.mockResolvedValue([
      {hash: '22'.repeat(32), vout: 0, value: 10000000},
    ]);
    let capturedHex = null;
    BitcoinFork.createTransaction.mockImplementation(
      answerWithOwnTxid(hex => {
        capturedHex = hex;
      }),
    );

    await zcash.send({
      to: 't1QahNjDdibyE4EdYkawUSKBBcVTSqv64CS',
      from: fromAddress,
      amount: '0.001',
      privateKey: wif,
      gasFee: 100, // below the protocol minimum -- must not be honored as-is
      transactionFee: '0.001',
    });

    const [recipientValue, changeValue] = decodeOutputValues(capturedHex);
    expect(recipientValue).toBe(100000n);
    // Falls back to the 5000 zat/action protocol minimum, not the 100 asked for.
    expect(changeValue).toBe(10000000n - 100000n - 10000n);
  });
});
