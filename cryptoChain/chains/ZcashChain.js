import ECPairFactory from 'ecpair';
import ecc from '@bitcoinerlab/secp256k1';
import * as bitcoin from 'bitcoinjs-lib';
import bs58 from 'bs58';
import BigNumber from 'bignumber.js';
import {config, IS_SANDBOX} from 'dok-wallet-blockchain-networks/config/config';
import {
  getExplorerTxUrl,
  parseBalance,
} from 'dok-wallet-blockchain-networks/helper';
import {
  buildZcashSigningTarget,
  createZcashV5SignatureDigests,
  getZcashV5Txid,
  serializeZcashV5Transaction,
  varSlice,
  ZCASH_SIGHASH_ALL,
} from 'dok-wallet-blockchain-networks/helper/zcashTransaction';
import {BitcoinFork} from 'dok-wallet-blockchain-networks/service/bitcoinFork/bitcoinFork';
import {CipherscanAPI} from 'dok-wallet-blockchain-networks/config/bitcoinFork/cipherscan';
import {BlockChairAPI} from 'dok-wallet-blockchain-networks/config/bitcoinFork/blockChair';
import {ZecBlockAPI} from 'dok-wallet-blockchain-networks/config/bitcoinFork/zecblock';
import {broadcastStep} from 'dok-wallet-blockchain-networks/helper/sendErrors';
import {refuseFeeAboveShown} from 'dok-wallet-blockchain-networks/helper/shownFee';
import {requireHistory} from 'dok-wallet-blockchain-networks/helper/requireHistory';

const CHAIN_CODE = 'zec';
const ZEC_DECIMALS = 8;

export const ZCASH_BROADCAST_UNCONFIRMED_MESSAGE =
  'The server did not confirm this transaction. Check your history before you try again.';

const toZatoshi = amount => new BigNumber(amount).times(1e8).toFixed(0);

// Transparent P2PKH/P2SH version bytes (mirrors the testnet P2PKH value
// already used in ios/ZcashCoin.swift; the rest are Zcash's well-known
// chainparams values). These are 2 bytes, unlike Bitcoin's single-byte
// pubKeyHash/scriptHash, so they can't be expressed as a bitcoinjs-lib
// `network` object and are base58check-encoded/decoded by hand.
const ZCASH_MAINNET_P2PKH_PREFIX = [0x1c, 0xb8]; // t1...
const ZCASH_TESTNET_P2PKH_PREFIX = [0x1d, 0x25]; // tm...
const ZCASH_MAINNET_P2SH_PREFIX = [0x1c, 0xbd]; // t3...
const ZCASH_TESTNET_P2SH_PREFIX = [0x1c, 0xba]; // t2...

// Locktime is 0, so the sequence number has no effect on finality.
const INPUT_SEQUENCE = 0xfffffffd;

// ZIP-317 fee parameters (https://zips.z.cash/zip-0317). For an all-
// transparent transaction, logical_actions is just max(inputs, outputs);
// verified against a real mainnet transaction's actual paid fee.
const ZIP317_MARGINAL_FEE = 5000n;
const ZIP317_GRACE_ACTIONS = 2n;
const DUST_THRESHOLD = 546n;

const encodeZcashTransparentAddress = (prefix, hash160) => {
  // eslint-disable-next-line no-undef
  const payload = Buffer.concat([Buffer.from(prefix), hash160]);
  const checksum = bitcoin.crypto.hash256(payload).subarray(0, 4);
  // eslint-disable-next-line no-undef
  return bs58.encode(Buffer.concat([payload, checksum]));
};

// Base58check-decodes a Zcash transparent address into its raw 22-byte
// payload (2-byte version prefix + 20-byte hash160), verifying the
// checksum. Returns null instead of throwing so callers can choose how to
// report an invalid address.
const decodeZcashTransparentAddress = address => {
  if (typeof address !== 'string' || !address) {
    return null;
  }
  let decoded;
  try {
    decoded = bs58.decode(address);
  } catch (e) {
    return null;
  }
  // 2-byte version prefix + 20-byte hash160 + 4-byte checksum.
  if (decoded.length !== 26) {
    return null;
  }
  const payload = decoded.subarray(0, 22);
  const checksum = decoded.subarray(22);
  const expectedChecksum = bitcoin.crypto.hash256(payload).subarray(0, 4);
  // eslint-disable-next-line no-undef
  if (!Buffer.from(checksum).equals(Buffer.from(expectedChecksum))) {
    return null;
  }
  return payload;
};

// A regex on the raw string can only check character shape -- it can't catch
// a mistyped/corrupted address (wrong checksum) or one copied from the wrong
// network, since those still fit "t" + shape + length. Decode it for real,
// the same way BitcoinChain/DogecoinOrLitecoinChain validate addresses via
// bitcoinjs-lib: verify the base58check checksum and match the 2-byte version
// prefix against Zcash's transparent P2PKH/P2SH prefixes for the active network.
const isValidZcashTransparentAddress = address => {
  const payload = decodeZcashTransparentAddress(address);
  if (!payload) {
    return false;
  }
  const validPrefixes = IS_SANDBOX
    ? [ZCASH_TESTNET_P2PKH_PREFIX, ZCASH_TESTNET_P2SH_PREFIX]
    : [ZCASH_MAINNET_P2PKH_PREFIX, ZCASH_MAINNET_P2SH_PREFIX];
  return validPrefixes.some(
    prefix => prefix[0] === payload[0] && prefix[1] === payload[1],
  );
};

const p2pkhScript = hash160 =>
  // eslint-disable-next-line no-undef
  Buffer.concat([
    // eslint-disable-next-line no-undef
    Buffer.from([0x76, 0xa9, 0x14]),
    hash160,
    // eslint-disable-next-line no-undef
    Buffer.from([0x88, 0xac]),
  ]);

const p2shScript = hash160 =>
  // eslint-disable-next-line no-undef
  Buffer.concat([
    // eslint-disable-next-line no-undef
    Buffer.from([0xa9, 0x14]),
    hash160,
    // eslint-disable-next-line no-undef
    Buffer.from([0x87]),
  ]);

// The output script of a receiver: a key (t1…) or a script (t3…).
const addressToOutputScript = address => {
  if (!isValidZcashTransparentAddress(address)) {
    throw new Error(`Invalid Zcash transparent address: ${address}`);
  }
  const payload = decodeZcashTransparentAddress(address);
  const [first, second] = IS_SANDBOX
    ? ZCASH_TESTNET_P2SH_PREFIX
    : ZCASH_MAINNET_P2SH_PREFIX;
  // eslint-disable-next-line no-undef
  const hash160 = Buffer.from(payload.subarray(2));
  return payload[0] === first && payload[1] === second
    ? p2shScript(hash160)
    : p2pkhScript(hash160);
};

// Builds and signs a v5 transparent Zcash transaction (ZIP 225,
// signatures per ZIP 244). `branchId` and `expiryHeight` come from
// buildZcashSigningTarget. All inputs are assumed to be spendable by the same
// `privateKey`/address, which matches this wallet's single-address-per-coin
// model. Returns the raw hex and the txid it will have on chain.
const buildAndSignZcashTransaction = ({
  inputs,
  outputs,
  privateKey,
  branchId,
  expiryHeight,
}) => {
  const network = IS_SANDBOX
    ? bitcoin.networks.testnet
    : bitcoin.networks.bitcoin;
  const ECPair = ECPairFactory(ecc);
  const keyPair = ECPair.fromWIF(privateKey, network);
  // eslint-disable-next-line no-undef
  const publicKey = Buffer.from(keyPair.publicKey);
  const ownScript = p2pkhScript(bitcoin.crypto.hash160(publicKey));

  const unsigned = {
    branchId,
    lockTime: 0,
    expiryHeight,
    inputs: inputs.map(input => ({
      txid: input.txid,
      vout: input.vout,
      sequence: INPUT_SEQUENCE,
    })),
    outputs: outputs.map(output => ({
      value: BigInt(output.value),
      script: addressToOutputScript(output.address),
    })),
  };
  // Every input spends one of this wallet's own P2PKH coins.
  const spent = inputs.map(input => ({
    value: BigInt(input.value),
    script: ownScript,
  }));
  const digestOf = createZcashV5SignatureDigests(unsigned, spent);
  const tx = {
    ...unsigned,
    inputs: unsigned.inputs.map((input, idx) => {
      const digest = digestOf(idx);
      const derSignature = bitcoin.script.signature.encode(
        // eslint-disable-next-line no-undef
        Buffer.from(keyPair.sign(digest)),
        ZCASH_SIGHASH_ALL,
      );
      return {
        ...input,
        // eslint-disable-next-line no-undef
        scriptSig: Buffer.concat([varSlice(derSignature), varSlice(publicKey)]),
      };
    }),
  };
  return {
    rawTransaction: serializeZcashV5Transaction(tx).toString('hex'),
    txid: getZcashV5Txid(tx),
  };
};

// ZIP-317: fee = marginal_fee * max(logical_actions, grace_actions). For an
// all-transparent transaction, logical_actions is max(inputs, outputs).
// `marginalFee` defaults to the protocol-required minimum (ZIP317_MARGINAL_FEE)
// but callers may raise it -- via the Advanced Fees "Normal"/Custom options --
// to pay more per action than the network requires; it can never be used to
// pay less, since nodes reject anything under the true minimum.
const calculateZip317Fee = (
  numInputs,
  numOutputs,
  marginalFee = ZIP317_MARGINAL_FEE,
) => {
  const actions = BigInt(Math.max(numInputs, numOutputs, 1));
  const logicalActions =
    actions > ZIP317_GRACE_ACTIONS ? actions : ZIP317_GRACE_ACTIONS;
  return marginalFee * logicalActions;
};

const atLeastMinimumRate = rate =>
  BigInt(Math.max(Math.round(rate), Number(ZIP317_MARGINAL_FEE)));

// The rate is fixed, so only more coins can make the fee higher. A fee the user
// typed is not worked out again on the screen.
const MORE_COINS_MESSAGE =
  'This payment needs more of your coins than the fee you confirmed covers. Nothing was sent. Choose another network fee or a smaller amount and try again.';

// Greedily selects UTXOs (in the order returned by the provider) until the
// running total covers amount + fee, recomputing the ZIP-317 fee (at
// `marginalFee` zatoshi per logical action) as inputs are added. Drops the
// change output if it would be dust, folding the difference into the fee
// instead (never creates a sub-dust output).
const selectUtxosAndFee = (
  utxos,
  amountZatoshiStr,
  marginalFee = ZIP317_MARGINAL_FEE,
) => {
  const amount = BigInt(amountZatoshiStr);
  if (amount <= 0n) {
    throw new Error('Amount must be greater than zero');
  }
  const selected = [];
  let total = 0n;
  const orderedUtxos = [...utxos].sort((a, b) => {
    const aValue = BigInt(a.value);
    const bValue = BigInt(b.value);
    return aValue === bValue ? 0 : aValue > bValue ? -1 : 1;
  });
  for (const utxo of orderedUtxos) {
    selected.push(utxo);
    total += BigInt(utxo.value);

    const feeWithChange = calculateZip317Fee(selected.length, 2, marginalFee);
    const changeWithChange = total - amount - feeWithChange;
    if (changeWithChange >= DUST_THRESHOLD) {
      return {selected, fee: feeWithChange, change: changeWithChange};
    }

    const feeNoChange = calculateZip317Fee(selected.length, 1, marginalFee);
    if (total - amount - feeNoChange >= 0n) {
      // Either no change needed, or change would be dust -- fold the
      // remainder into the fee rather than create a sub-dust output.
      return {selected, fee: total - amount, change: 0n};
    }
  }
  throw new Error('Insufficient balance to broadcast transaction');
};

const sumUtxoValues = utxos =>
  utxos.reduce((sum, utxo) => sum + BigInt(utxo.value), 0n);

const readHeight = value => {
  const height = Number(value);
  return Number.isSafeInteger(height) && height > 0 ? height : null;
};

// ZecBlock answers {data: {blocks, height}, meta: {network}}; an answer for
// the other network is not used.
const readZecBlockHeight = resp =>
  resp?.data?.meta?.network === (IS_SANDBOX ? 'testnet' : 'mainnet')
    ? readHeight(resp?.data?.data?.height)
    : null;

// The chain tip, first answer wins: Cipherscan (deprecated host, answers
// {blocks, height} at /info), its successor ZecBlock, then Blockchair, which
// has no Zcash testnet.
const TIP_HEIGHT_SOURCES = [
  async () => readHeight((await CipherscanAPI.get('/info'))?.data?.height),
  async () => readZecBlockHeight(await ZecBlockAPI.get('/network/info')),
  async () =>
    IS_SANDBOX
      ? null
      : readHeight(
          (await BlockChairAPI.get('zcash/stats'))?.data?.data
            ?.best_block_height,
        ),
];

const getTipHeight = async () => {
  for (const source of TIP_HEIGHT_SOURCES) {
    try {
      const height = await source();
      if (height) {
        return height;
      }
    } catch (e) {
      console.warn('Zcash block height source failed', e?.message);
    }
  }
  return null;
};

// Only our own txid counts as a successful broadcast: an answer that differs
// means the server did not confirm the transaction we signed. It did answer
// the broadcast, so the payment may still be on its way.
const requireOwnTxid = (answer, txid) => {
  if (typeof answer !== 'string' || answer.toLowerCase() !== txid) {
    throw Object.assign(new Error(ZCASH_BROADCAST_UNCONFIRMED_MESSAGE), {
      userTitle: 'Transaction not confirmed',
      maybeSent: true,
      txHash: txid,
    });
  }
  return txid;
};

// The broadcast server turns a transaction it will not take down with HTTP
// 400. No answer, a rate limit or a server error may still mean it went out.
const isZcashBroadcastRefusal = e => e?.response?.status === 400;

export const ZcashChain = () => {
  return {
    // t1.../t3... = mainnet P2PKH/P2SH, tm.../t2... = testnet P2PKH/P2SH.
    isValidAddress: ({address}) => isValidZcashTransparentAddress(address),
    isValidPrivateKey: ({privateKey}) => {
      try {
        const ECPair = ECPairFactory(ecc);
        const network = IS_SANDBOX
          ? bitcoin.networks.testnet
          : bitcoin.networks.bitcoin;
        const keyPair = ECPair.fromWIF(privateKey, network);
        return !!keyPair?.publicKey;
      } catch (e) {
        return false;
      }
    },
    createWalletByPrivateKey: ({privateKey}) => {
      const ECPair = ECPairFactory(ecc);
      const network = IS_SANDBOX
        ? bitcoin.networks.testnet
        : bitcoin.networks.bitcoin;
      const keyPair = ECPair.fromWIF(privateKey, network);
      const hash160 = bitcoin.crypto.hash160(keyPair.publicKey);
      const prefix = IS_SANDBOX
        ? ZCASH_TESTNET_P2PKH_PREFIX
        : ZCASH_MAINNET_P2PKH_PREFIX;
      return {
        address: encodeZcashTransparentAddress(prefix, hash160),
        privateKey: keyPair.toWIF(),
      };
    },
    getBalance: async ({address}) => {
      try {
        return await BitcoinFork.getBalance({chain: CHAIN_CODE, address});
      } catch (e) {
        console.error('error in get balance from zcash', e);
        throw e;
      }
    },
    getTransactions: async ({address}) => {
      try {
        const transactions = await BitcoinFork.getTransactions({
          chain: CHAIN_CODE,
          address,
        });
        return requireHistory(transactions).map(item => ({
          amount: item?.amount?.toString(),
          link: item?.hash,
          url: getExplorerTxUrl('zcash', item?.hash),
          status: item?.status ? 'SUCCESS' : 'Pending',
          date: new Date(item?.timestamp),
          from: item?.from,
          to: item?.to,
          totalCourse: '0$',
          transactionType: 'regular',
          blockNumber: item?.blockNumber ?? null,
          confirmations: item?.confirmations ?? null,
        }));
      } catch (e) {
        console.error('error getting transactions for zcash', e);
        throw e;
      }
    },
    getTransaction: async ({txHash, address}) => {
      try {
        const response = await BitcoinFork.getTransaction({
          transactionId: txHash,
          chain: CHAIN_CODE,
          address,
        });
        if (!response) return {data: null};
        return {
          data: {
            amount: response?.amount?.toString(),
            link: txHash,
            url: getExplorerTxUrl('zcash', txHash),
            status: response?.status ? 'SUCCESS' : 'Pending',
            date: response?.timestamp ? new Date(response?.timestamp) : null,
            from: response?.from,
            to: response?.to,
            totalCourse: '0$',
            blockNumber: response?.blockNumber ?? null,
            confirmations: response?.confirmations ?? null,
          },
        };
      } catch (e) {
        console.error('error getting transaction for zcash', e);
        return {data: null};
      }
    },
    // Advanced Fees support: unlike Bitcoin's sat/vByte (a congestion-driven
    // market rate), ZIP-317's marginal fee is a network-defined *minimum* --
    // paying more doesn't buy priority the way it does on Bitcoin, so
    // "Recommended" stays pinned to exactly that minimum (feeMultiplier
    // defaults to 1x, i.e. today's unchanged fee for anyone who never opens
    // Advanced Fees) and "Normal" is a purely elective higher rate. Both are
    // expressed in zatoshi per ZIP-317 "logical action" -- the same unit
    // `send` receives back as `gasFee` -- so the generic
    // transactionFee = gasPrice * estimateGas math in currentTransferSlice
    // reproduces calculateZip317Fee's own formula unmodified.
    // `typedAmount`: what the user typed, when `amount` can be what the last
    // estimate lowered it to. Fewer coins can pay the lowered one, so the fee
    // and the amount would jump with every refresh.
    getEstimateFee: async ({
      fromAddress,
      amount,
      typedAmount,
      feeMultiplier,
      feesType,
      sendsAll,
    }) => {
      try {
        const utxos = await BitcoinFork.getUTXO({
          chain: CHAIN_CODE,
          address: fromAddress,
        });
        if (!utxos?.length) {
          throw new Error('Insufficient balance to broadcast transaction');
        }
        const recommendedMultiplier = feeMultiplier?.recommended || 1;
        const normalMultiplier = feeMultiplier?.normal || 1.5;
        const recommendedMarginalFee = atLeastMinimumRate(
          Number(ZIP317_MARGINAL_FEE) * recommendedMultiplier,
        );
        const normalMarginalFee = atLeastMinimumRate(
          Number(ZIP317_MARGINAL_FEE) * normalMultiplier,
        );
        const feesOptions = [
          {title: 'Recommended', gasPrice: Number(recommendedMarginalFee)},
          {title: 'Normal', gasPrice: Number(normalMarginalFee)},
        ];
        const marginalFee =
          feesType === 'normal' ? normalMarginalFee : recommendedMarginalFee;

        const available = sumUtxoValues(utxos);
        const typedZatoshi = toZatoshi(typedAmount || 0);
        const amountZatoshi =
          typedAmount && BigInt(typedZatoshi) <= available
            ? typedZatoshi
            : toZatoshi(amount);
        // Spending every coin into one output: what `send` builds for "Max",
        // and what is left to do when amount and fee together are more than
        // the coins (the caller then takes the fee off the amount).
        const everything = {
          fee: calculateZip317Fee(utxos.length, 1, marginalFee),
          selected: utxos,
        };
        const isPayable =
          BigInt(amountZatoshi) <= available && available > everything.fee;
        let plan = everything;
        if (!sendsAll || !isPayable) {
          try {
            plan = selectUtxosAndFee(utxos, amountZatoshi, marginalFee);
          } catch (err) {
            // An amount above the balance, or a balance that does not even
            // cover the fee.
            if (!isPayable) {
              throw err;
            }
          }
        }
        return {
          fee: parseBalance(plan.fee.toString(), ZEC_DECIMALS),
          // The saved balance can be old: more than this cannot be sent.
          spendableBalance: parseBalance(available.toString(), ZEC_DECIMALS),
          // The zat/action rate actually used, echoed back so `send` can
          // reapply the same rate to whatever UTXO set it ends up choosing.
          gasFee: Number(marginalFee),
          // Logical actions -- stable across Recommended/Normal/Custom since
          // they only change the per-action rate, not which UTXOs get used.
          estimateGas: Math.max(plan.selected.length, 2),
          feesOptions,
        };
      } catch (e) {
        console.error('Error in zcash gas fee', e);
        throw e;
      }
    },
    send: async ({to, from, amount, privateKey, gasFee, transactionFee}) => {
      try {
        const utxos = await BitcoinFork.getUTXO({
          chain: CHAIN_CODE,
          address: from,
        });
        if (!utxos?.length) {
          throw new Error('Insufficient balance to broadcast transaction');
        }
        const amountZatoshi = toZatoshi(amount);
        // `gasFee` is the zat/action rate selected via Advanced Fees. It can
        // only raise the fee above the ZIP-317 protocol minimum, never lower
        // it -- an under-minimum fee would just make the node reject the
        // broadcast.
        const marginalFee = atLeastMinimumRate(Number(gasFee) || 0);
        const {selected, fee, change} = selectUtxosAndFee(
          utxos,
          amountZatoshi,
          marginalFee,
        );

        // The coins may have changed since the estimate, and more of them cost
        // more. A rest too small to send back goes to the fee on top.
        refuseFeeAboveShown({
          fee: fee.toString(),
          shown: toZatoshi(transactionFee),
          margin: DUST_THRESHOLD.toString(),
          message: MORE_COINS_MESSAGE,
        });

        const outputs = [{address: to, value: BigInt(amountZatoshi)}];
        if (change > 0n) {
          outputs.push({address: from, value: change});
        }
        // Read right before signing: UTXO discovery can take a while.
        const {branchId, expiryHeight} = buildZcashSigningTarget({
          upgrades: config.ZCASH_NETWORK_UPGRADES,
          tipHeight: await getTipHeight(),
        });
        const {rawTransaction, txid} = buildAndSignZcashTransaction({
          inputs: selected.map(utxo => ({
            txid: utxo.hash,
            vout: utxo.vout,
            value: BigInt(utxo.value),
          })),
          outputs,
          privateKey,
          branchId,
          expiryHeight,
        });

        const answer = await broadcastStep(
          () =>
            BitcoinFork.createTransaction({
              chain: CHAIN_CODE,
              txHex: rawTransaction,
              txid,
            }),
          isZcashBroadcastRefusal,
          txid,
        );
        return requireOwnTxid(answer, txid);
      } catch (e) {
        console.error('Error in send zcash transaction', e);
        throw e;
      }
    },
    waitForConfirmation: async ({transaction, address}) => {
      const transactionID = transaction;
      if (!transactionID) {
        console.error('No transaction id found for zcash');
        return null;
      }
      return new Promise(resolve => {
        let numberOfRetries = 0;
        const timer = setInterval(async () => {
          try {
            numberOfRetries += 1;
            const isConfirmed = await BitcoinFork.getTransaction({
              chain: CHAIN_CODE,
              transactionId: transactionID,
              address,
            });
            if (isConfirmed?.status && Number(isConfirmed?.blockNumber) > 0) {
              clearInterval(timer);
              resolve(isConfirmed);
            } else if (numberOfRetries >= 15) {
              clearInterval(timer);
              resolve('pending');
            }
          } catch (e) {
            console.error('Error in get transaction', e);
            if (numberOfRetries >= 15) {
              clearInterval(timer);
              resolve('pending');
            }
          }
        }, 5000);
      });
    },
  };
};
