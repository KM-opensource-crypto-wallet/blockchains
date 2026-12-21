// Test support for the Zcash v5 suites: real Mainnet v5 transparent
// transactions (NU8 branch, mined at heights 3,700,388 and 3,700,389), the
// coins their inputs spend (read from the previous transactions), and a small
// ZIP 225 parser for transparent-only v5 transactions.
import {Buffer} from 'buffer';

export const GOLDEN_V5_TXS = [
  {
    // 1 input, 3 outputs (one OP_RETURN), expiry disabled.
    txid: '25c908f19783e80877940a059f94fa20926d2b903a63177221d18f39ddc999f4',
    hex: '050000800a27a7269230e142000000000000000001b77b0987372b735c8ec6a2b58461facdbb5b4ff54835adaf9ee10239baeb41c9010000006a47304402205406b148a069236cdcb3618c04c7ca67f203dbcf6d7ec2ef90205068122134d702206cb0767f920eb442ad80b4ff177780563d003781caf2387c3df3fd6a46d80b47012103c5c998b6882309ff91999d8233a122b0039e7bc7ee8d52f13d25823ed248915dffffffff030065cd1d000000001976a91480be499082e21ed6cb4e6cd3bce058c5d840859188acf0d7f005000000001976a91490a5216d41d7d684efc82e0a11b788e58554457f88ac0000000000000000346a3254524144452b3a74686f72313832797a6a7238786e75686e786d6d7a3475736175776c37326d7866376e6675683972613673000000',
    expiryHeight: 0,
    spent: [
      {
        value: 599690000n,
        script: '76a91490a5216d41d7d684efc82e0a11b788e58554457f88ac',
      },
    ],
  },
  {
    // 1 input, 1 output, expiry 120 blocks after its target height.
    txid: 'b064e37f7ba9f32fb97902a64517f3b704cc478ef1bc9a499daf420ef98e3c96',
    hex: '050000800a27a7269230e142000000001977380001e2b39604ff89ab68891da860935969412089949559a51e8d1e732ce51b172b9b000000006a473044022010853c90988a65fc0fc11be9eadbf664793a6022810ceb54297c197e34851ca902205911f1ea93863be0841a0587afb22470c2f0b87a16aab737ce1ae53bd656f74d012102bb43613af3e119ca67a9e6428a9795146b80823db7e9a3cffef430515d3a5416ffffffff01d8410400000000001976a914eee3cabe379b2c162df1cd4fa76098db2aa62bbb88ac000000',
    expiryHeight: 3700505,
    spent: [
      {
        value: 289000n,
        script: '76a91477a8908f3d4201bd7d5318f3213d9b700bbe653588ac',
      },
    ],
  },
  {
    // 2 inputs from different keys, 2 outputs.
    txid: '2f3a987360c58b5563de439cae6a2df9e84cfd5866fd53ffa71db0a369f80179',
    hex: '050000800a27a7269230e142000000001c7738000221b427b28f6a984af789d71ca6b53b89d9ecf5c1f4e98f838ff568422dcd4c92010000006a473044022050f8ceb99618c595b266f50982d69c8ea0503e6d41476d85b40f97b383ae2920022060af63f8c064615a3d27a6f20496d2f90d67f27ce918755bad5d560dc137f44c012103ab1dcb6c8d45e9a852fe0ee7357651c5999b2c3e56b58cfa991e2c0d3a1f006dffffffff1ad961b3d61d7a1dd8ab101016517c891d833c245b823fef30cd93a8ea54c84f040000006b48304502210089b96d90263ebca256bab962213239d807c18b4fdefa68660702a521d23811f3022049c1982920d7b0a186fdb9e788102acca53359902798528b9950f47da763525a012102a9a40a7bec6b4f9875490a1db5eade4b887617d3bce9fece4a91d2e67d3c7cd8ffffffff0206e38c04000000001976a914e5ef3b7c23075bf7d64f39f4bb036645492498df88acebe66c95000000001976a914787d5a3db212a9230cf4ae98d6d636a6deca14fb88ac000000',
    expiryHeight: 3700508,
    spent: [
      {
        value: 2203003430n,
        script: '76a914787d5a3db212a9230cf4ae98d6d636a6deca14fb88ac',
      },
      {
        value: 380282779n,
        script: '76a91418b6a1db45d478c8c4ccf6488eee08bb0d106be588ac',
      },
    ],
  },
];

// Parses a transparent-only v5 transaction into the shape the helper's
// digests take, plus the raw header fields. Throws on anything else.
export const parseZcashV5 = hex => {
  const b = Buffer.from(hex, 'hex');
  let i = 0;
  const u32 = () => {
    const v = b.readUInt32LE(i);
    i += 4;
    return v;
  };
  const compact = () => {
    const first = b[i];
    i += 1;
    if (first < 0xfd) {
      return first;
    }
    if (first === 0xfd) {
      const v = b.readUInt16LE(i);
      i += 2;
      return v;
    }
    throw new Error('CompactSize above 0xffff not expected here');
  };
  const bytes = n => {
    const v = b.subarray(i, i + n);
    i += n;
    return Buffer.from(v);
  };
  const header = u32();
  const versionGroupId = u32();
  const branchId = bytes(4).reverse().toString('hex');
  const lockTime = u32();
  const expiryHeight = u32();
  const inputs = Array.from({length: compact()}, () => ({
    txid: bytes(32).reverse().toString('hex'),
    vout: u32(),
    scriptSig: bytes(compact()),
    sequence: u32(),
  }));
  const outputs = Array.from({length: compact()}, () => {
    const value = b.readBigInt64LE(i);
    i += 8;
    return {value, script: bytes(compact())};
  });
  const shielded = [compact(), compact(), compact()];
  if (shielded.some(n => n !== 0) || i !== b.length) {
    throw new Error('Not a transparent-only v5 transaction');
  }
  return {
    header,
    versionGroupId,
    tx: {branchId, lockTime, expiryHeight, inputs, outputs},
  };
};

// Splits a P2PKH scriptSig into its DER signature, sighash byte and pubkey.
export const splitP2pkhScriptSig = scriptSig => {
  const sigLength = scriptSig[0];
  const sigWithType = scriptSig.subarray(1, 1 + sigLength);
  const keyLength = scriptSig[1 + sigLength];
  return {
    der: Buffer.from(sigWithType.subarray(0, sigWithType.length - 1)),
    hashType: sigWithType[sigWithType.length - 1],
    pubkey: Buffer.from(
      scriptSig.subarray(2 + sigLength, 2 + sigLength + keyLength),
    ),
  };
};
