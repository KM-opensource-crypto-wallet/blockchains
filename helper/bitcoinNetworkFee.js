/*
 * The coins and network fee of a bip122 sendTransfer (pure, no keys, never
 * throws). The request screen shows this result and the signer sends exactly
 * it (BitcoinChain.estimateWalletConnectFee / sendRawTransaction); only the
 * fee rate and the coins can move between the two.
 *
 * Input: `utxos` [{txid, vout, value (sats), address}] in the order of the
 * addresses to spend from, `amountSats`, `recipient`, `memo` (hex or null),
 * `changeAddress`, `feeRate` (sat/vB), `chain_name` (the address type spent
 * from) and `network`.
 *
 * Output (decimal strings), or null when a figure is missing:
 *   selected      – the coins to spend: the connected address first, the
 *                   largest coin of each address first; [] when they do not
 *                   cover the payment;
 *   feeSats       – the fee, change too small to send included;
 *   changeSats, amountSats, totalSats (amount + fee), availableSats, vsize;
 *   problem       – BALANCE when the coins do not cover amount + fee.
 */
import * as bitcoin from 'bitcoinjs-lib';
import {Buffer} from 'buffer';
import {ensureEccInit} from 'dok-wallet-blockchain-networks/service/bitcoinEcc';

export const BITCOIN_FEE_PROBLEMS = {BALANCE: 'balance'};

// Below this an output is dust: nodes do not relay it.
const DUST_SATS = 546n;

// Bytes of one signed input: `base` counts four times in the weight, `witness`
// once. ECDSA signatures are 71 or 72 bytes; 72 is assumed.
const ECDSA_WITNESS = 1 + (1 + 72) + (1 + 33);
const INPUT_SIZES = {
  bitcoin: {base: 41, witness: ECDSA_WITNESS},
  bitcoin_segwit: {base: 64, witness: ECDSA_WITNESS},
  bitcoin_legacy: {base: 148, witness: 0},
  bitcoin_taproot: {base: 41, witness: 1 + (1 + 64)},
};

const varintSize = count => (count < 0xfd ? 1 : 3);
const outputSize = script => 8 + varintSize(script.length) + script.length;

// An old key (WIF 5…) writes its public key in 65 bytes instead of 33.
const UNCOMPRESSED_EXTRA = 32;

/**
 * The size of a signed payment that spends `inputCount` coins of one address
 * type, at most: signatures can be a byte shorter. `outputs`: their scripts.
 */
export const getPaymentSize = ({
  chain_name,
  isUncompressed,
  inputCount,
  outputs,
}) => {
  const input = INPUT_SIZES[chain_name];
  const base =
    8 + // version and lock time
    varintSize(inputCount) +
    varintSize(outputs.length) +
    (input.base + (isUncompressed ? UNCOMPRESSED_EXTRA : 0)) * inputCount +
    outputs.reduce((sum, script) => sum + outputSize(script), 0);
  const witness = input.witness ? 2 + input.witness * inputCount : 0;
  return Math.ceil((base * 4 + witness) / 4);
};

// Largest coin first within each address; the addresses keep their order.
const inSpendingOrder = utxos => {
  const addresses = [...new Set(utxos.map(utxo => utxo.address))];
  return addresses.flatMap(address =>
    utxos
      .filter(utxo => utxo.address === address)
      .sort((a, b) => Number(b.value) - Number(a.value)),
  );
};

export const computeBitcoinTransferFee = ({
  utxos,
  amountSats,
  recipient,
  memo,
  changeAddress,
  feeRate,
  chain_name,
  network,
}) => {
  try {
    if (!Array.isArray(utxos) || !INPUT_SIZES[chain_name] || !(feeRate > 0)) {
      return null;
    }
    ensureEccInit();
    const amount = BigInt(amountSats);
    const toScript = address =>
      bitcoin.address.toOutputScript(address, network);
    const outputs = [
      toScript(recipient),
      ...(memo
        ? [bitcoin.payments.embed({data: [Buffer.from(memo, 'hex')]}).output]
        : []),
    ];
    const withChange = [...outputs, toScript(changeAddress)];
    const feeOf = (inputCount, scripts) => {
      const vsize = getPaymentSize({
        chain_name,
        inputCount,
        outputs: scripts,
      });
      return {vsize, fee: BigInt(Math.ceil(vsize * feeRate))};
    };
    const coins = inSpendingOrder(utxos);
    const available = coins.reduce((sum, utxo) => sum + BigInt(utxo.value), 0n);
    const result = ({selected, fee, vsize, change = 0n, problem = null}) => ({
      selected,
      feeSats: String(fee),
      changeSats: String(change),
      amountSats: String(amount),
      totalSats: String(amount + fee),
      availableSats: String(available),
      vsize,
      problem,
    });

    let total = 0n;
    for (let count = 1; count <= coins.length; count++) {
      total += BigInt(coins[count - 1].value);
      const selected = coins.slice(0, count);
      const full = feeOf(count, withChange);
      const change = total - amount - full.fee;
      if (change >= DUST_SATS) {
        return result({selected, ...full, change});
      }
      const exact = feeOf(count, outputs);
      if (total >= amount + exact.fee) {
        return result({selected, vsize: exact.vsize, fee: total - amount});
      }
    }
    return result({
      selected: [],
      ...feeOf(Math.max(coins.length, 1), outputs),
      problem: BITCOIN_FEE_PROBLEMS.BALANCE,
    });
  } catch (e) {
    return null;
  }
};
