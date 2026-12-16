import * as bitcoin from 'bitcoinjs-lib';
import ECPairFactory from 'ecpair';
import ecc from '@bitcoinerlab/secp256k1';
import {toXOnly} from 'bitcoinjs-lib/src/psbt/bip371';
import {
  BITCOIN_FEE_PROBLEMS,
  computeBitcoinTransferFee,
} from 'dok-wallet-blockchain-networks/helper/bitcoinNetworkFee';

const network = bitcoin.networks.bitcoin;
bitcoin.initEccLib(ecc);
const ECPair = ECPairFactory(ecc);
// eslint-disable-next-line no-undef
const key = ECPair.fromPrivateKey(Buffer.alloc(32, 5), {network});
const pubkey = key.publicKey;
const redeem = bitcoin.payments.p2wpkh({pubkey, network});
const PAYMENTS = {
  bitcoin: redeem,
  bitcoin_segwit: bitcoin.payments.p2sh({redeem, network}),
  bitcoin_legacy: bitcoin.payments.p2pkh({pubkey, network}),
  bitcoin_taproot: bitcoin.payments.p2tr({
    internalPubkey: toXOnly(pubkey),
    network,
  }),
};
const TYPES = Object.keys(PAYMENTS);
const SEGWIT = redeem.address;

const coins = (...values) =>
  values.map((value, index) => ({
    txid: `${index}`.padStart(64, '0'),
    vout: index,
    value,
    address: 'own',
  }));

const fee = input =>
  computeBitcoinTransferFee({
    chain_name: 'bitcoin',
    recipient: SEGWIT,
    changeAddress: SEGWIT,
    memo: null,
    feeRate: 10,
    network,
    ...input,
  });

// The size of the same transaction built and signed for real.
const signedSize = ({chain_name, inputs, recipient, memo, withChange}) => {
  const payment = PAYMENTS[chain_name];
  const psbt = new bitcoin.Psbt({network});
  for (let i = 0; i < inputs; i++) {
    const prev = new bitcoin.Transaction();
    // eslint-disable-next-line no-undef
    prev.addInput(Buffer.alloc(32, i + 1), 0);
    prev.addOutput(payment.output, 100000);
    psbt.addInput({
      hash: prev.getId(),
      index: 0,
      ...(chain_name === 'bitcoin_legacy'
        ? {nonWitnessUtxo: prev.toBuffer()}
        : {witnessUtxo: {script: payment.output, value: 100000}}),
      ...(chain_name === 'bitcoin_segwit' ? {redeemScript: redeem.output} : {}),
      ...(chain_name === 'bitcoin_taproot'
        ? {tapInternalKey: toXOnly(pubkey)}
        : {}),
    });
  }
  psbt.addOutput({address: recipient, value: 1000});
  if (memo) {
    psbt.addOutput({
      // eslint-disable-next-line no-undef
      script: bitcoin.payments.embed({data: [Buffer.from(memo, 'hex')]}).output,
      value: 0,
    });
  }
  if (withChange) {
    psbt.addOutput({address: payment.address, value: 1000});
  }
  psbt.signAllInputs(
    chain_name === 'bitcoin_taproot'
      ? key.tweak(bitcoin.crypto.taggedHash('TapTweak', toXOnly(pubkey)))
      : key,
  );
  psbt.finalizeAllInputs();
  return psbt.extractTransaction(true).virtualSize();
};

describe('computeBitcoinTransferFee', () => {
  describe.each(TYPES)('size of a %s transaction', chain_name => {
    it.each([
      [1, null],
      [3, null],
      [1, 'ab'.repeat(20)],
      [2, 'ab'.repeat(80)],
    ])('%i input(s), memo %p', (inputs, memo) => {
      for (const recipient of TYPES.map(type => PAYMENTS[type].address)) {
        const result = fee({
          chain_name,
          recipient,
          changeAddress: PAYMENTS[chain_name].address,
          memo,
          utxos: coins(...Array(inputs).fill(100000)),
          amountSats: String(100000 * inputs - 60000),
          feeRate: 1,
        });
        expect(result.selected).toHaveLength(inputs);
        expect(result.changeSats).not.toBe('0');
        const real = signedSize({
          chain_name,
          inputs,
          recipient,
          memo,
          withChange: true,
        });
        // An ECDSA signature is 71 or 72 bytes; the larger one is assumed, so
        // the fee never falls below the asked rate.
        expect(result.vsize).toBeGreaterThanOrEqual(real);
        expect(result.vsize - real).toBeLessThanOrEqual(inputs + 1);
      }
    });
  });

  it('adds up: coins spent = amount + fee + change', () => {
    const result = fee({utxos: coins(50000, 70000), amountSats: '60000'});
    expect(result).toMatchObject({
      amountSats: '60000',
      availableSats: '120000',
      problem: null,
    });
    const {feeSats, changeSats, totalSats, vsize} = result;
    expect(BigInt(feeSats)).toBe(BigInt(vsize) * 10n);
    expect(BigInt(totalSats)).toBe(60000n + BigInt(feeSats));
    const spent = result.selected.reduce((sum, u) => sum + BigInt(u.value), 0n);
    expect(spent).toBe(BigInt(totalSats) + BigInt(changeSats));
  });

  it('spends the connected address before the others, its largest coin first', () => {
    const own = (address, ...values) =>
      coins(...values).map(item => ({...item, address}));
    const utxos = [...own('a', 2000, 30000), ...own('b', 90000)];
    const pick = amountSats =>
      fee({utxos, amountSats, feeRate: 1}).selected.map(
        item => `${item.address}:${item.value}`,
      );
    expect(pick('10000')).toEqual(['a:30000']);
    expect(pick('31000')).toEqual(['a:30000', 'a:2000']);
    expect(pick('40000')).toEqual(['a:30000', 'a:2000', 'b:90000']);
  });

  it('adds change too small to send to the fee', () => {
    // 1 input, 1 output = 110 vB at 10 sat/vB = 1100; 300 sats are left.
    const result = fee({utxos: coins(50000), amountSats: '48600'});
    expect(result).toMatchObject({
      changeSats: '0',
      feeSats: '1400',
      problem: null,
    });
  });

  it('can send everything that is left after the fee', () => {
    const {vsize} = fee({utxos: coins(50000), amountSats: '48600'});
    const amountSats = String(50000 - vsize * 10);
    expect(fee({utxos: coins(50000), amountSats})).toMatchObject({
      changeSats: '0',
      problem: null,
    });
    expect(
      fee({utxos: coins(50000), amountSats: String(Number(amountSats) + 1)}),
    ).toMatchObject({problem: BITCOIN_FEE_PROBLEMS.BALANCE});
  });

  it('reports a balance that is too low, with what is needed and held', () => {
    const result = fee({utxos: coins(10000, 5000), amountSats: '20000'});
    expect(result).toMatchObject({
      problem: BITCOIN_FEE_PROBLEMS.BALANCE,
      availableSats: '15000',
      selected: [],
    });
    expect(BigInt(result.totalSats)).toBeGreaterThan(20000n);
  });

  it('still gives a fee for a wallet without coins', () => {
    const result = fee({utxos: [], amountSats: '20000'});
    expect(result.problem).toBe(BITCOIN_FEE_PROBLEMS.BALANCE);
    expect(BigInt(result.feeSats)).toBeGreaterThan(1000n);
  });

  it('answers null when a figure is missing or cannot be read', () => {
    expect(fee({utxos: undefined, amountSats: '1'})).toBeNull();
    expect(fee({utxos: coins(50000), amountSats: undefined})).toBeNull();
    expect(
      fee({utxos: coins(50000), amountSats: '1000', feeRate: null}),
    ).toBeNull();
    expect(
      fee({utxos: coins(50000), amountSats: '1000', recipient: 'nope'}),
    ).toBeNull();
  });
});
