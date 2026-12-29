// Zcash v5 transactions (ZIP 225 / ZIP 244), the consensus branch chosen from
// the chain height, and the expiry height (ZIP 203 / ZIP 218).
import ECPairFactory from 'ecpair';
import ecc from '@bitcoinerlab/secp256k1';
import * as bitcoin from 'bitcoinjs-lib';
import bs58 from 'bs58';
import blakejs from 'blakejs';
import {Buffer} from 'buffer';
import {
  buildZcashSigningTarget,
  createZcashV5SignatureDigests,
  getZcashV5SignatureDigest,
  getZcashV5Txid,
  serializeZcashV5Transaction,
  ZCASH_HEIGHT_UNKNOWN_MESSAGE,
  ZCASH_UPGRADE_SOON_MESSAGE,
} from 'dok-wallet-blockchain-networks/helper/zcashTransaction';
import {
  GOLDEN_V5_TXS,
  parseZcashV5,
  splitP2pkhScriptSig,
} from 'dok-wallet-blockchain-networks/cryptoChain/chains/__fixtures__/zcashV5';

const ECPair = ECPairFactory(ecc);
const {CHAIN_CONFIG} = jest.requireActual(
  'dok-wallet-blockchain-networks/config/config',
);
const MAINNET_UPGRADES = CHAIN_CONFIG.zcash.network_upgrades.production;
const TESTNET_UPGRADES = CHAIN_CONFIG.zcash.network_upgrades.sandbox;

const hex = s => Buffer.from(s, 'hex');
const toSpent = spent =>
  spent.map(coin => ({value: coin.value, script: hex(coin.script)}));

const verifyInput = (tx, spent, index) => {
  const {der, hashType, pubkey} = splitP2pkhScriptSig(
    tx.inputs[index].scriptSig,
  );
  const {signature} = bitcoin.script.signature.decode(
    Buffer.concat([der, Buffer.from([hashType])]),
  );
  const digest = getZcashV5SignatureDigest(tx, spent, index);
  return {hashType, pubkey, valid: ecc.verify(digest, pubkey, signature)};
};

describe('Zcash v5 digests against real Mainnet transactions', () => {
  it.each(GOLDEN_V5_TXS.map(fixture => [fixture.txid, fixture]))(
    '%s',
    (_txid, fixture) => {
      const {header, versionGroupId, tx} = parseZcashV5(fixture.hex);
      expect(header).toBe(0x80000005);
      expect(versionGroupId).toBe(0x26a7270a);
      expect(tx.branchId).toBe('42e13092'); // NU8
      expect(tx.expiryHeight).toBe(fixture.expiryHeight);

      // ZIP 244 txid, and the encoding round-trips byte for byte.
      expect(getZcashV5Txid(tx)).toBe(fixture.txid);
      expect(serializeZcashV5Transaction(tx).toString('hex')).toBe(fixture.hex);

      const spent = toSpent(fixture.spent);
      tx.inputs.forEach((input, index) => {
        const {hashType, pubkey, valid} = verifyInput(tx, spent, index);
        expect(hashType).toBe(0x01);
        // The key that signed is the owner of the coin being spent.
        expect(bitcoin.payments.p2pkh({pubkey}).output.toString('hex')).toBe(
          fixture.spent[index].script,
        );
        expect(valid).toBe(true);
      });
    },
  );

  it('gives the same digests when the shared parts are worked out once', () => {
    for (const fixture of GOLDEN_V5_TXS) {
      const {tx} = parseZcashV5(fixture.hex);
      const spent = toSpent(fixture.spent);
      const digestOf = createZcashV5SignatureDigests(tx, spent);
      tx.inputs.forEach((_input, index) => {
        expect(
          digestOf(index).equals(getZcashV5SignatureDigest(tx, spent, index)),
        ).toBe(true);
        expect(verifyInput(tx, spent, index).valid).toBe(true);
      });
    }
  });

  // The prevouts, amounts, scripts, sequences and outputs digests are the
  // same for every input: hashing them per input grows with the square of
  // the input count.
  it('hashes a number of bytes that grows in step with the inputs', () => {
    const {tx: base} = parseZcashV5(GOLDEN_V5_TXS[0].hex);
    const spent0 = toSpent(GOLDEN_V5_TXS[0].spent)[0];
    const hashedBytes = count => {
      const tx = {
        ...base,
        inputs: Array.from({length: count}, (_v, i) => ({
          ...base.inputs[0],
          vout: i,
        })),
      };
      const spent = Array.from({length: count}, () => spent0);
      const blake = jest.spyOn(blakejs, 'blake2b');
      const digestOf = createZcashV5SignatureDigests(tx, spent);
      tx.inputs.forEach((_input, index) => digestOf(index));
      const bytes = blake.mock.calls.reduce(
        (sum, [data]) => sum + data.length,
        0,
      );
      blake.mockRestore();
      return bytes;
    };
    expect(hashedBytes(400)).toBeLessThan(hashedBytes(100) * 5);
  });

  it('commits to the branch id and to every spent amount', () => {
    const fixture = GOLDEN_V5_TXS[2];
    const {tx} = parseZcashV5(fixture.hex);
    const spent = toSpent(fixture.spent);

    const otherBranch = {...tx, branchId: '77190ad9'}; // NU7
    expect(verifyInput(otherBranch, spent, 0).valid).toBe(false);
    expect(getZcashV5Txid(otherBranch)).not.toBe(fixture.txid);

    // A wrong amount for the OTHER input still breaks input 0's signature.
    const wrongAmount = spent.map((coin, i) =>
      i === 1 ? {...coin, value: coin.value + 1n} : coin,
    );
    expect(verifyInput(tx, wrongAmount, 0).valid).toBe(false);
  });
});

describe('Zcash network upgrade table', () => {
  it.each([
    ['Mainnet', MAINNET_UPGRADES, 3543405, 3685000],
    ['Testnet', TESTNET_UPGRADES, 4465026, 4726000],
  ])('%s lists NU7 and NU8 last, oldest first', (_n, upgrades, nu7, nu8) => {
    expect(upgrades.slice(-2)).toEqual([
      {name: 'NU7', height: nu7, branchId: '77190ad9'},
      {name: 'NU8', height: nu8, branchId: '42e13092'},
    ]);
    upgrades.slice(1).forEach((upgrade, i) => {
      expect(upgrade.height).toBeGreaterThan(upgrades[i].height);
    });
  });

  it('gives the same branch and expiry a real wallet used at that height', () => {
    // b064e37f… was built at tip 3,700,384 with the 120-block default.
    expect(
      buildZcashSigningTarget({
        upgrades: MAINNET_UPGRADES,
        tipHeight: 3700384,
      }),
    ).toEqual({
      nextHeight: 3700385,
      expiryHeight: GOLDEN_V5_TXS[1].expiryHeight,
      branchId: '42e13092',
      upgrade: 'NU8',
    });
  });
});

describe('buildZcashSigningTarget', () => {
  const UPGRADES = [
    {name: 'A', height: 1000, branchId: 'aaaaaaaa'},
    {name: 'B', height: 2000, branchId: 'bbbbbbbb'},
  ];
  const target = tipHeight =>
    buildZcashSigningTarget({upgrades: UPGRADES, tipHeight});

  it('signs for the new branch when the next block is the activation height', () => {
    expect(target(1999)).toMatchObject({
      nextHeight: 2000,
      branchId: 'bbbbbbbb',
      expiryHeight: 2120,
    });
  });

  it('signs for the old branch below the activation height, expiring before it', () => {
    expect(target(1994)).toMatchObject({
      nextHeight: 1995,
      branchId: 'aaaaaaaa',
      expiryHeight: 1999,
    });
  });

  it('expires 120 blocks after the next block when no upgrade is near', () => {
    expect(target(1500).expiryHeight).toBe(1621);
    expect(target(1950).expiryHeight).toBe(1999); // capped before B
  });

  it('refuses when the upgrade is less than 4 blocks away', () => {
    // Next block 1996: expiry 1999 is 3 blocks after it, still accepted.
    expect(target(1995).expiryHeight).toBe(1999);
    for (const tip of [1996, 1997, 1998]) {
      let error;
      try {
        target(tip);
      } catch (e) {
        error = e;
      }
      expect(error?.message).toBe(ZCASH_UPGRADE_SOON_MESSAGE);
      expect(error?.userTitle).toBe('Transaction not sent');
    }
  });

  it.each([[null], [undefined], [NaN], [0], [-5], [1.5], ['1500'], [500]])(
    'refuses when the height is %p',
    tipHeight => {
      expect(() => target(tipHeight)).toThrow(ZCASH_HEIGHT_UNKNOWN_MESSAGE);
    },
  );

  it('rejects a table that is not oldest first', () => {
    expect(() =>
      buildZcashSigningTarget({
        upgrades: [UPGRADES[1], UPGRADES[0]],
        tipHeight: 2500,
      }),
    ).toThrow('Invalid Zcash network upgrade table');
  });
});

// --- ZcashChain.send -------------------------------------------------------

const TIP = 3700384;
const TO_ADDRESS = 't1QahNjDdibyE4EdYkawUSKBBcVTSqv64CS';

const loadZcashChain = ({
  isSandbox = false,
  upgrades = MAINNET_UPGRADES,
} = {}) => {
  jest.resetModules();
  jest.doMock('dok-wallet-blockchain-networks/config/config', () => ({
    IS_SANDBOX: isSandbox,
    config: {ZCASH_NETWORK_UPGRADES: upgrades},
  }));
  jest.doMock('dok-wallet-blockchain-networks/helper', () => ({
    getExplorerTxUrl: jest.fn(),
    parseBalance: jest.fn(value => value),
  }));
  jest.doMock(
    'dok-wallet-blockchain-networks/service/bitcoinFork/bitcoinFork',
    () => ({
      BitcoinFork: {getUTXO: jest.fn(), createTransaction: jest.fn()},
    }),
  );
  jest.doMock(
    'dok-wallet-blockchain-networks/config/bitcoinFork/cipherscan',
    () => ({
      CipherscanAPI: {get: jest.fn(async () => ({data: {height: TIP}}))},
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
  return {
    zcash: ZcashChain(),
    BitcoinFork:
      require('dok-wallet-blockchain-networks/service/bitcoinFork/bitcoinFork')
        .BitcoinFork,
    CipherscanAPI:
      require('dok-wallet-blockchain-networks/config/bitcoinFork/cipherscan')
        .CipherscanAPI,
    BlockChairAPI:
      require('dok-wallet-blockchain-networks/config/bitcoinFork/blockChair')
        .BlockChairAPI,
    ZecBlockAPI:
      require('dok-wallet-blockchain-networks/config/bitcoinFork/zecblock')
        .ZecBlockAPI,
  };
};

const fixedWallet = (zcash, network = bitcoin.networks.bitcoin) => {
  const keyPair = ECPair.fromPrivateKey(Buffer.alloc(32, 7), {network});
  const privateKey = keyPair.toWIF();
  const {address} = zcash.createWalletByPrivateKey({privateKey});
  return {privateKey, address, keyPair};
};

// The shape of GET /v1/network/info (checked live on both networks).
const zecBlockInfo = (height, network) => ({
  data: {data: {blocks: height, height}, meta: {network}},
});

// Captures the broadcast hex and answers with the tx's own id.
const captureBroadcast = BitcoinFork => {
  const sent = [];
  BitcoinFork.createTransaction.mockImplementation(async ({txHex}) => {
    sent.push(txHex);
    return getZcashV5Txid(parseZcashV5(txHex).tx);
  });
  return sent;
};

const uint32Hex = n => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n, 0);
  return b.toString('hex');
};
const int64Hex = n => {
  const b = Buffer.alloc(8);
  b.writeBigInt64LE(n, 0);
  return b.toString('hex');
};
// 2-byte Zcash prefix + hash160 + checksum -> P2PKH output script.
const p2pkhHex = address =>
  `76a914${Buffer.from(bs58.decode(address))
    .subarray(2, 22)
    .toString('hex')}88ac`;

describe('ZcashChain.send builds v5', () => {
  const UTXOS = [
    {hash: '11'.repeat(32), vout: 1, value: 300000},
    {hash: '22'.repeat(32), vout: 0, value: 400000},
  ];

  it('produces the exact v5 layout with a valid signature per input', async () => {
    const {zcash, BitcoinFork} = loadZcashChain();
    const {privateKey, address, keyPair} = fixedWallet(zcash);
    BitcoinFork.getUTXO.mockResolvedValue(UTXOS);
    const sent = captureBroadcast(BitcoinFork);

    const txid = await zcash.send({
      to: TO_ADDRESS,
      from: address,
      amount: '0.005', // 500000 zatoshi: needs both coins
      privateKey,
      transactionFee: '0.001',
    });

    expect(sent).toHaveLength(1);
    const {tx} = parseZcashV5(sent[0]);
    expect(txid).toBe(getZcashV5Txid(tx));
    // Largest coin first (selectUtxosAndFee); fee 5000 * max(2, 2) = 10000.
    const change = 700000n - 500000n - 10000n;
    const scriptSigs = tx.inputs.map(input => input.scriptSig.toString('hex'));
    const expected = [
      '05000080', // header: v5, fOverwintered
      '0a27a726', // nVersionGroupId 0x26A7270A
      '9230e142', // nConsensusBranchId 0x42E13092 (NU8)
      '00000000', // lock_time
      uint32Hex(TIP + 1 + 120), // nExpiryHeight
      '02',
      '22'.repeat(32) + '00000000',
      (scriptSigs[0].length / 2).toString(16) + scriptSigs[0],
      'fdffffff',
      '11'.repeat(32) + '01000000',
      (scriptSigs[1].length / 2).toString(16) + scriptSigs[1],
      'fdffffff',
      '02',
      int64Hex(500000n) + '19' + p2pkhHex(TO_ADDRESS),
      int64Hex(change) + '19' + p2pkhHex(address),
      '00', // nSpendsSapling
      '00', // nOutputsSapling
      '00', // nActionsOrchard
    ].join('');
    expect(sent[0]).toBe(expected);

    const ownScript = bitcoin.payments.p2pkh({
      pubkey: keyPair.publicKey,
    }).output;
    const spent = [400000n, 300000n].map(value => ({value, script: ownScript}));
    tx.inputs.forEach((_input, index) => {
      const result = verifyInput(tx, spent, index);
      expect(result.valid).toBe(true);
      expect(Buffer.from(result.pubkey)).toEqual(
        Buffer.from(keyPair.publicKey),
      );
    });
  });

  it('signs for the testnet branch and height on testnet', async () => {
    const {zcash, BitcoinFork, BlockChairAPI, CipherscanAPI, ZecBlockAPI} =
      loadZcashChain({isSandbox: true, upgrades: TESTNET_UPGRADES});
    // The deprecated Cipherscan host is gone; ZecBlock answers.
    CipherscanAPI.get.mockRejectedValue(new Error('404'));
    ZecBlockAPI.get.mockResolvedValue(zecBlockInfo(4769666, 'testnet'));
    const {privateKey, address} = fixedWallet(zcash, bitcoin.networks.testnet);
    BitcoinFork.getUTXO.mockResolvedValue(UTXOS);
    const sent = captureBroadcast(BitcoinFork);

    await zcash.send({
      to: address,
      from: address,
      amount: '0.001',
      privateKey,
      transactionFee: '0.001',
    });

    const {tx} = parseZcashV5(sent[0]);
    expect(tx.branchId).toBe('42e13092');
    expect(tx.expiryHeight).toBe(4769667 + 120);
    expect(BlockChairAPI.get).not.toHaveBeenCalled();
  });
});

describe('ZcashChain.send chain height', () => {
  const UTXOS = [{hash: '33'.repeat(32), vout: 0, value: 1000000}];

  it('falls back to ZecBlock and then to Blockchair on Mainnet', async () => {
    const {zcash, BitcoinFork, CipherscanAPI, BlockChairAPI, ZecBlockAPI} =
      loadZcashChain();
    CipherscanAPI.get.mockRejectedValue(new Error('down'));
    ZecBlockAPI.get.mockRejectedValue(new Error('down'));
    BlockChairAPI.get.mockResolvedValue({
      data: {data: {best_block_height: TIP}},
    });
    const {privateKey, address} = fixedWallet(zcash);
    BitcoinFork.getUTXO.mockResolvedValue(UTXOS);
    const sent = captureBroadcast(BitcoinFork);

    await zcash.send({
      to: TO_ADDRESS,
      from: address,
      amount: '0.001',
      privateKey,
      transactionFee: '0.001',
    });

    expect(CipherscanAPI.get.mock.calls.map(c => c[0])).toEqual(['/info']);
    expect(ZecBlockAPI.get.mock.calls.map(c => c[0])).toEqual([
      '/network/info',
    ]);
    expect(BlockChairAPI.get).toHaveBeenCalledWith('zcash/stats');
    expect(parseZcashV5(sent[0]).tx.expiryHeight).toBe(TIP + 121);
  });

  it('reads the ZecBlock /v1 answer when Cipherscan fails', async () => {
    const {zcash, BitcoinFork, CipherscanAPI, BlockChairAPI, ZecBlockAPI} =
      loadZcashChain();
    CipherscanAPI.get.mockRejectedValue(new Error('404'));
    ZecBlockAPI.get.mockResolvedValue(zecBlockInfo(TIP + 10, 'mainnet'));
    const {privateKey, address} = fixedWallet(zcash);
    BitcoinFork.getUTXO.mockResolvedValue(UTXOS);
    const sent = captureBroadcast(BitcoinFork);

    await zcash.send({
      to: TO_ADDRESS,
      from: address,
      amount: '0.001',
      privateKey,
      transactionFee: '0.001',
    });

    expect(parseZcashV5(sent[0]).tx.expiryHeight).toBe(TIP + 10 + 121);
    expect(BlockChairAPI.get).not.toHaveBeenCalled();
  });

  it('ignores a ZecBlock answer for the other network', async () => {
    const {zcash, BitcoinFork, CipherscanAPI, BlockChairAPI, ZecBlockAPI} =
      loadZcashChain();
    CipherscanAPI.get.mockRejectedValue(new Error('404'));
    ZecBlockAPI.get.mockResolvedValue(zecBlockInfo(4769666, 'testnet'));
    BlockChairAPI.get.mockResolvedValue({
      data: {data: {best_block_height: TIP}},
    });
    const {privateKey, address} = fixedWallet(zcash);
    BitcoinFork.getUTXO.mockResolvedValue(UTXOS);
    const sent = captureBroadcast(BitcoinFork);

    await zcash.send({
      to: TO_ADDRESS,
      from: address,
      amount: '0.001',
      privateKey,
      transactionFee: '0.001',
    });

    expect(parseZcashV5(sent[0]).tx.expiryHeight).toBe(TIP + 121);
  });

  it('refuses to sign when no source gives the height', async () => {
    const {zcash, BitcoinFork, CipherscanAPI, BlockChairAPI, ZecBlockAPI} =
      loadZcashChain();
    CipherscanAPI.get.mockResolvedValue({data: {}});
    ZecBlockAPI.get.mockResolvedValue({data: {data: {}}});
    BlockChairAPI.get.mockRejectedValue(new Error('down'));
    const {privateKey, address} = fixedWallet(zcash);
    BitcoinFork.getUTXO.mockResolvedValue(UTXOS);

    await expect(
      zcash.send({
        to: TO_ADDRESS,
        from: address,
        amount: '0.001',
        privateKey,
        transactionFee: '0.001',
      }),
    ).rejects.toMatchObject({
      message: ZCASH_HEIGHT_UNKNOWN_MESSAGE,
      userTitle: 'Transaction not sent',
    });
    expect(BitcoinFork.createTransaction).not.toHaveBeenCalled();
  });

  it('refuses to sign right before the next listed upgrade', async () => {
    const {zcash, BitcoinFork} = loadZcashChain({
      upgrades: [
        ...MAINNET_UPGRADES,
        {name: 'Next', height: TIP + 3, branchId: '01020304'},
      ],
    });
    const {privateKey, address} = fixedWallet(zcash);
    BitcoinFork.getUTXO.mockResolvedValue(UTXOS);

    await expect(
      zcash.send({
        to: TO_ADDRESS,
        from: address,
        amount: '0.001',
        privateKey,
        transactionFee: '0.001',
      }),
    ).rejects.toMatchObject({message: ZCASH_UPGRADE_SOON_MESSAGE});
    expect(BitcoinFork.createTransaction).not.toHaveBeenCalled();
  });
});

describe('ZcashChain.send broadcast answer', () => {
  const UTXOS = [{hash: '44'.repeat(32), vout: 2, value: 1000000}];

  it('accepts its own txid in any letter case', async () => {
    const {zcash, BitcoinFork} = loadZcashChain();
    const {privateKey, address} = fixedWallet(zcash);
    BitcoinFork.getUTXO.mockResolvedValue(UTXOS);
    let own;
    BitcoinFork.createTransaction.mockImplementation(async ({txHex}) => {
      own = getZcashV5Txid(parseZcashV5(txHex).tx);
      return own.toUpperCase();
    });

    const txid = await zcash.send({
      to: TO_ADDRESS,
      from: address,
      amount: '0.001',
      privateKey,
      transactionFee: '0.001',
    });
    expect(txid).toBe(own);
  });

  it.each([['ab'.repeat(32)], [undefined], [{txid: 'x'}]])(
    'rejects the answer %p',
    async answer => {
      const {zcash, BitcoinFork} = loadZcashChain();
      const {privateKey, address} = fixedWallet(zcash);
      BitcoinFork.getUTXO.mockResolvedValue(UTXOS);
      BitcoinFork.createTransaction.mockResolvedValue(answer);

      await expect(
        zcash.send({
          to: TO_ADDRESS,
          from: address,
          amount: '0.001',
          privateKey,
          transactionFee: '0.001',
        }),
      ).rejects.toMatchObject({
        message:
          require('dok-wallet-blockchain-networks/cryptoChain/chains/ZcashChain')
            .ZCASH_BROADCAST_UNCONFIRMED_MESSAGE,
        userTitle: 'Transaction not confirmed',
        // The server answered the broadcast: the payment may be on its way.
        maybeSent: true,
      });
    },
  );

  const sendWith = async error => {
    const {zcash, BitcoinFork} = loadZcashChain();
    const {privateKey, address} = fixedWallet(zcash);
    BitcoinFork.getUTXO.mockResolvedValue(UTXOS);
    BitcoinFork.createTransaction.mockRejectedValue(error);
    return zcash
      .send({
        to: TO_ADDRESS,
        from: address,
        amount: '0.001',
        privateKey,
        transactionFee: '0.001',
      })
      .catch(e => e);
  };

  it.each([
    ['no answer', Object.assign(new Error('timeout'), {code: 'ECONNABORTED'})],
    [
      'a server error',
      Object.assign(new Error('Bad Gateway'), {response: {status: 502}}),
    ],
    [
      'a rate limit',
      Object.assign(new Error('Too Many Requests'), {response: {status: 429}}),
    ],
  ])('reports %s from the broadcast as maybe sent', async (_, error) => {
    expect(await sendWith(error)).toMatchObject({maybeSent: true});
  });

  it('keeps a transaction the server refused as not sent', async () => {
    const error = Object.assign(new Error('Request failed'), {
      response: {status: 400, data: {context: {error: 'Invalid transaction'}}},
    });
    const thrown = await sendWith(error);
    expect(thrown).toBe(error);
    expect(thrown.maybeSent).toBeUndefined();
  });
});
