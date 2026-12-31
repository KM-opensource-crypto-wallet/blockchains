/**
 * bip122 signPsbt review: the outputs the PSBT pays, which inputs this wallet
 * signs, and a refusal when an input's signature would not cover the outputs.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/psbtReview.test.js
 */
import ECPairFactory from 'ecpair';
import ecc from '@bitcoinerlab/secp256k1';
import * as bitcoin from 'bitcoinjs-lib';
import {Buffer} from 'buffer';
import {
  getUnsafePsbtInput,
  reviewPsbt,
} from 'dok-wallet-blockchain-networks/helper/psbtReview';

const network = bitcoin.networks.testnet;
const TESTNET = 'bip122:000000000933ea01ad0ee984209779ba';
const ECPair = ECPairFactory(ecc);
const walletKey = ECPair.fromPrivateKey(Buffer.alloc(32, 1), {network});
const otherKey = ECPair.fromPrivateKey(Buffer.alloc(32, 2), {network});
const p2wpkh = key => bitcoin.payments.p2wpkh({pubkey: key.publicKey, network});
const walletAddress = p2wpkh(walletKey).address;

const buildPsbt = ({sighashType, outputs}) => {
  const psbt = new bitcoin.Psbt({network});
  psbt.addInput({
    hash: 'aa'.repeat(32),
    index: 0,
    witnessUtxo: {script: p2wpkh(walletKey).output, value: 200000},
    ...(sighashType !== undefined ? {sighashType} : {}),
  });
  outputs.forEach(output => psbt.addOutput(output));
  return psbt;
};

describe('reviewPsbt', () => {
  it('lists every output with its amount and marks this wallet’s own', () => {
    const psbt = buildPsbt({
      outputs: [
        {address: p2wpkh(otherKey).address, value: 150000},
        {address: walletAddress, value: 40000},
      ],
    });
    const review = reviewPsbt(
      {psbt: psbt.toBase64(), signInputs: [{index: 0}]},
      {chainId: TESTNET, walletAddress},
    );
    expect(review.level).toBe('none');
    expect(review.blocked).toBe(false);
    expect(review.rows).toEqual([
      {label: 'Output 1', value: `${p2wpkh(otherKey).address}: 0.0015 BTC`},
      {
        label: 'Output 2',
        value: `${walletAddress}: 0.0004 BTC (this wallet)`,
      },
      {label: 'Network fee', value: '0.0001 BTC'},
      {label: 'Inputs you sign', value: '1 (#0)'},
    ]);
  });

  it('shows the text of a memo output, and other scripts as they are', () => {
    const opReturn = (...parts) =>
      bitcoin.script.compile([bitcoin.opcodes.OP_RETURN, ...parts]);
    const swap = '=:ETH.ETH:0x2222222222222222222222222222222222222222';
    const psbt = buildPsbt({
      outputs: [
        {script: opReturn(Buffer.from(swap)), value: 0},
        {script: opReturn(Buffer.from('ff00', 'hex')), value: 1000},
        {
          script: opReturn(bitcoin.opcodes.OP_13, Buffer.from('beef', 'hex')),
          value: 0,
        },
      ],
    });
    const {rows} = reviewPsbt(
      {psbt: psbt.toBase64(), signInputs: [{index: 0}]},
      {chainId: TESTNET, walletAddress},
    );
    expect(rows.slice(0, 3)).toEqual([
      {label: 'Output 1 Memo', value: `${swap}: 0 BTC`},
      {label: 'Output 2 Memo (hex)', value: 'ff00: 0.00001 BTC'},
      {label: 'Output 3', value: 'script 6a5d02beef: 0 BTC'},
    ]);
  });

  it('needs the tick for an address type that is not in use yet', () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const taproot = bitcoin.address.toBech32(Buffer.alloc(32, 7), 1, 'tb');
    const unused = bitcoin.address.toBech32(Buffer.alloc(32, 7), 2, 'tb');
    bitcoin.initEccLib(ecc);
    const review = (...addresses) =>
      reviewPsbt(
        {
          psbt: buildPsbt({
            outputs: addresses.map(address => ({address, value: 95000})),
          }).toBase64(),
          signInputs: [{index: 0}],
        },
        {chainId: TESTNET, walletAddress},
      );
    expect(review(taproot, walletAddress).level).toBe('none');
    const r = review(taproot, unused);
    expect(r).toMatchObject({level: 'danger', blocked: false});
    expect(r.reasons).toEqual([
      expect.stringMatching(
        /^Output 2 pays to a type of address .* not in use/,
      ),
    ]);
    expect(r.rows[1].value).toContain(unused);
    console.warn.mockRestore();
  });

  // Two requests that pay the same output, one with a normal fee and one
  // that leaves a large part of the input to the miners.
  const payWithInput = (inputValue, outputValue = 1000000) => {
    const psbt = new bitcoin.Psbt({network});
    psbt.addInput({
      hash: 'cc'.repeat(32),
      index: 0,
      witnessUtxo: {script: p2wpkh(walletKey).output, value: inputValue},
    });
    psbt.addOutput({address: p2wpkh(otherKey).address, value: outputValue});
    return reviewPsbt(
      {psbt: psbt.toBase64(), signInputs: [{index: 0}]},
      {chainId: TESTNET, walletAddress},
    );
  };
  const feeRow = review => review.rows.find(r => r.label === 'Network fee');

  it('shows the network fee the inputs leave', () => {
    const review = payWithInput(1010000);
    expect(review.level).toBe('none');
    expect(feeRow(review).value).toBe('0.0001 BTC');
  });

  it('flags a network fee above 10% of the amount spent as danger', () => {
    const review = payWithInput(1500000);
    expect(review.level).toBe('danger');
    expect(review.blocked).toBe(false);
    expect(feeRow(review).value).toBe('0.005 BTC');
    expect(review.reasons.join(' ')).toMatch(/0\.005 BTC, more than 10%/);
  });

  it('does not flag a small fee that is a large share of a small payment', () => {
    const review = payWithInput(20000, 17000);
    expect(review.level).toBe('none');
    expect(feeRow(review).value).toBe('0.00003 BTC');
  });

  it('flags a PSBT that leaves out an input amount as danger', () => {
    const psbt = buildPsbt({
      outputs: [{address: p2wpkh(otherKey).address, value: 150000}],
    });
    psbt.addInput({hash: 'dd'.repeat(32), index: 1});
    const review = reviewPsbt(
      {psbt: psbt.toBase64(), signInputs: [{index: 0}]},
      {chainId: TESTNET, walletAddress},
    );
    expect(review.level).toBe('danger');
    expect(feeRow(review).value).toBe('Unknown');
    expect(review.reasons.join(' ')).toMatch(/amount of input #1/);
  });

  // Two inputs with stated amounts (witnessUtxo only); the wallet is asked
  // to sign the first, and 1,000,000 sats are paid out.
  const twoInputReview = (scripts, values, {sighashType, address} = {}) => {
    const psbt = new bitcoin.Psbt({network});
    scripts.forEach((script, i) =>
      psbt.addInput({
        hash: `${i + 1}`.repeat(64),
        index: 0,
        witnessUtxo: {script, value: values[i]},
        ...(sighashType !== undefined && i === 0 ? {sighashType} : {}),
      }),
    );
    psbt.addOutput({address: p2wpkh(otherKey).address, value: 1000000});
    return reviewPsbt(
      {psbt: psbt.toBase64(), signInputs: [{index: 0}]},
      {chainId: TESTNET, walletAddress: address ?? walletAddress},
    );
  };
  bitcoin.initEccLib(ecc);
  const segwit = p2wpkh(walletKey).output;
  const legacy = bitcoin.payments.p2pkh({pubkey: walletKey.publicKey, network});
  const taproot = bitcoin.payments.p2tr({
    internalPubkey: walletKey.publicKey.subarray(1, 33),
    network,
  });

  it('does not trust the stated amount of an input it is not asked to sign', () => {
    // The site can understate input #1 here and ask for it in a second
    // request, so the fee shown is not one the wallet can stand behind.
    const review = twoInputReview([segwit, segwit], [1000000, 10000]);
    expect(review.level).toBe('danger');
    expect(feeRow(review).value).toBe('0.0001 BTC (not verified)');
    expect(review.reasons.join(' ')).toMatch(/amount of input #1/);
  });

  it('does not trust a stated amount for a legacy wallet, whatever script is stated', () => {
    // A legacy signature commits to no amount, so neither the wallet's own
    // script nor a segwit script stated in its place backs the amount.
    for (const script of [legacy.output, p2wpkh(otherKey).output]) {
      const review = twoInputReview([script], [1010000], {
        address: legacy.address,
      });
      expect(review.level).toBe('danger');
      expect(review.reasons.join(' ')).toMatch(/amount of input #0/);
    }
  });

  it('trusts every stated amount once a taproot wallet signs with ALL', () => {
    const review = twoInputReview([taproot.output, segwit], [1000000, 10000], {
      address: taproot.address,
    });
    expect(review.level).toBe('none');
    expect(feeRow(review).value).toBe('0.0001 BTC');
  });

  it('flags a SINGLE signature that leaves much of its input open', () => {
    // Output 1 is fixed, but 500,000 sats of the signed input are not paid
    // to any output the signature fixes.
    const review = twoInputReview([segwit], [1500000], {sighashType: 0x03});
    expect(review.level).toBe('danger');
    expect(feeRow(review).value).toBe(
      'Set by whoever completes the transaction',
    );
    expect(review.reasons.join(' ')).toMatch(/leaves 0\.005 BTC/);
    expect(
      review.rows.find(r => r.label === 'Not assigned to an output').value,
    ).toBe('0.005 BTC');
  });

  // With only SINGLE signatures more outputs can still be added, so even a
  // small share of the input left open can be taken, not just spent as fee.
  it('flags a SINGLE signature that leaves a small share of its input open', () => {
    // 60,000 of 1,060,000 sats (under 10%) have no fixed output.
    const review = twoInputReview([segwit], [1060000], {sighashType: 0x83});
    expect(review.level).toBe('danger');
    expect(review.reasons.join(' ')).toMatch(
      /leaves 0\.0006 BTC of the inputs you sign without a fixed output/,
    );
    expect(
      review.rows.find(r => r.label === 'Not assigned to an output').value,
    ).toBe('0.0006 BTC');
  });

  it('leaves a SINGLE signature that keeps only dust open without a warning', () => {
    const review = twoInputReview([segwit], [1005000], {sighashType: 0x83});
    expect(review.level).toBe('none');
    expect(
      review.rows.find(r => r.label === 'Not assigned to an output').value,
    ).toBe('0.00005 BTC');
  });

  // ALL|ANYONECANPAY fixes every output, so what its inputs leave can only
  // become fee: the 10% rule of a fixed fee applies.
  it('treats what an ALL|ANYONECANPAY signature leaves as fee', () => {
    const small = twoInputReview([segwit], [1060000], {sighashType: 0x81});
    expect(small.level).toBe('none');
    expect(
      small.rows.find(r => r.label === 'Your inputs add to the fee').value,
    ).toBe('0.0006 BTC');
    const large = twoInputReview([segwit], [1500000], {sighashType: 0x81});
    expect(large.level).toBe('danger');
    expect(large.reasons.join(' ')).toMatch(/goes to the network fee/);
  });

  it('treats a previous transaction that does not match the input as missing', () => {
    const prev = new bitcoin.Transaction();
    prev.addInput(Buffer.alloc(32, 0xee), 0);
    prev.addOutput(segwit, 300000);
    const psbt = new bitcoin.Psbt({network});
    psbt.addInput({
      hash: 'ab'.repeat(32),
      index: 0,
      nonWitnessUtxo: prev.toBuffer(),
    });
    psbt.addOutput({address: p2wpkh(otherKey).address, value: 290000});
    const review = reviewPsbt(
      {psbt: psbt.toBase64(), signInputs: [{index: 0}]},
      {chainId: TESTNET, walletAddress},
    );
    expect(review.level).toBe('danger');
    expect(feeRow(review).value).toBe('Unknown');
    expect(review.reasons.join(' ')).toMatch(
      /attached to input #0 is not the one that input spends/,
    );
  });

  it('reads the input amount from a full previous transaction', () => {
    const prev = new bitcoin.Transaction();
    prev.addInput(Buffer.alloc(32, 0xee), 0);
    prev.addOutput(p2wpkh(walletKey).output, 300000);
    const psbt = new bitcoin.Psbt({network});
    psbt.addInput({
      hash: prev.getId(),
      index: 0,
      nonWitnessUtxo: prev.toBuffer(),
    });
    psbt.addOutput({address: p2wpkh(otherKey).address, value: 290000});
    const review = reviewPsbt(
      {psbt: psbt.toBase64(), signInputs: [{index: 0}]},
      {chainId: TESTNET, walletAddress},
    );
    expect(review.level).toBe('none');
    expect(feeRow(review).value).toBe('0.0001 BTC');
  });

  it('blocks an input signed with SIGHASH_NONE', () => {
    const psbt = buildPsbt({
      sighashType: 0x82,
      outputs: [{address: p2wpkh(otherKey).address, value: 150000}],
    });
    const review = reviewPsbt(
      [{psbt: psbt.toBase64(), signInputs: [{index: 0}]}],
      {chainId: TESTNET, walletAddress},
    );
    expect(review.level).toBe('danger');
    expect(review.blocked).toBe(true);
    expect(review.reasons.join(' ')).toMatch(/does not cover the outputs/);
  });

  it('warns when a SIGHASH_SINGLE signature leaves other outputs unfixed', () => {
    const psbt = buildPsbt({
      sighashType: 0x03,
      outputs: [
        {address: p2wpkh(otherKey).address, value: 100000},
        {address: walletAddress, value: 90000},
      ],
    });
    const review = reviewPsbt(
      {psbt: psbt.toBase64(), signInputs: [{index: 0}]},
      {chainId: TESTNET, walletAddress},
    );
    expect(review.level).toBe('danger');
    expect(review.blocked).toBe(false);
    expect(review.reasons.join(' ')).toMatch(/only Output 1/);
    expect(review.rows[1]).toEqual({
      label: 'Output 2',
      value: `${walletAddress}: 0.0009 BTC (can be changed after you sign)`,
    });
  });

  it('needs no warning for a listing whose only output matches the input', () => {
    const psbt = buildPsbt({
      sighashType: 0x83,
      outputs: [{address: walletAddress, value: 1000000}],
    });
    const review = reviewPsbt(
      {psbt: psbt.toBase64(), signInputs: [{index: 0}]},
      {chainId: TESTNET, walletAddress},
    );
    expect(review.level).toBe('none');
    expect(review.rows[0].value).toBe(
      `${walletAddress}: 0.01 BTC (this wallet)`,
    );
    // The buyer adds inputs and outputs later, so the fee is not fixed yet.
    expect(review.rows[1]).toEqual({
      label: 'Network fee',
      value: 'Set by whoever completes the transaction',
    });
  });

  it('treats every output as fixed when another signed input uses ALL', () => {
    const psbt = buildPsbt({
      sighashType: 0x83,
      outputs: [
        {address: walletAddress, value: 1000000},
        {address: p2wpkh(otherKey).address, value: 50000},
      ],
    });
    psbt.addInput({
      hash: 'bb'.repeat(32),
      index: 0,
      witnessUtxo: {script: p2wpkh(walletKey).output, value: 900000},
    });
    const review = reviewPsbt(
      {psbt: psbt.toBase64(), signInputs: [{index: 0}, {index: 1}]},
      {chainId: TESTNET, walletAddress},
    );
    expect(review.level).toBe('none');
    expect(review.rows[0].value).toMatch(/\(this wallet\)$/);
    // The ALL signature fixes every input and output, so the fee too.
    expect(review.rows[2]).toEqual({label: 'Network fee', value: '0.0005 BTC'});
  });

  it('checks the fee when one input uses ALL and another SINGLE|ANYONECANPAY', () => {
    const psbt = buildPsbt({
      sighashType: 0x83,
      outputs: [{address: p2wpkh(otherKey).address, value: 150000}],
    });
    psbt.addInput({
      hash: 'bb'.repeat(32),
      index: 0,
      witnessUtxo: {script: p2wpkh(walletKey).output, value: 800000},
    });
    const review = reviewPsbt(
      {psbt: psbt.toBase64(), signInputs: [{index: 0}, {index: 1}]},
      {chainId: TESTNET, walletAddress},
    );
    expect(review.level).toBe('danger');
    expect(review.reasons.join(' ')).toMatch(/more than 10%/);
  });

  // A SINGLE|ANYONECANPAY signature covers only its own input and the output
  // at the same index, so that pair can be used without the rest.
  describe('inputs that can be used on their own', () => {
    const pairs = list => {
      const psbt = new bitcoin.Psbt({network});
      list.forEach(([value, out, sighashType], index) => {
        psbt.addInput({
          hash: `${index + 1}`.padStart(2, '0').repeat(32),
          index: 0,
          witnessUtxo: {script: p2wpkh(walletKey).output, value},
          ...(sighashType !== undefined ? {sighashType} : {}),
        });
        psbt.addOutput({address: walletAddress, value: out});
      });
      return reviewPsbt(
        {psbt: psbt.toBase64(), signInputs: list.map((_, index) => ({index}))},
        {chainId: TESTNET, walletAddress},
      );
    };

    it('flags a pair whose input holds much more than its output', () => {
      // Together the inputs and outputs balance, but input #0 with only
      // Output 1 leaves 0.0099 BTC open.
      const review = pairs([
        [1000000, 10000, 0x83],
        [10000, 990000, 0x83],
      ]);
      expect(review.level).toBe('danger');
      expect(review.reasons.join(' ')).toMatch(
        /Input #0 can be used with only Output 1.*0\.0099 BTC/,
      );
      // The net of all pairs is not what can leave, so no total is shown.
      expect(review.moves.complete).toBe(false);
    });

    it('flags such a pair even when another input uses ALL', () => {
      const review = pairs([
        [1000000, 10000, 0x83],
        [10000, 990000],
      ]);
      expect(review.level).toBe('danger');
      expect(review.reasons.join(' ')).toMatch(/Input #0 can be used/);
    });

    it('flags pairs that leave little each but much together', () => {
      // Each of #0-#2 leaves 0.00009 BTC open; #3 pays out the same amount
      // more, so the inputs and outputs balance in all.
      const review = pairs([
        [19000, 10000, 0x83],
        [19000, 10000, 0x83],
        [19000, 10000, 0x83],
        [10000, 37000, 0x83],
      ]);
      expect(review.level).toBe('danger');
      expect(review.reasons.join(' ')).toMatch(
        /Inputs #0, #1, #2 can each be used.*0\.00027 BTC/,
      );
      expect(review.moves.complete).toBe(false);
    });

    it('needs no warning when every pair pays at least its input', () => {
      const review = pairs([
        [10000, 500000, 0x83],
        [20000, 600000, 0x83],
      ]);
      expect(review.level).toBe('none');
    });
  });

  it('flags a PSBT it cannot read as danger without blocking', () => {
    const review = reviewPsbt({psbt: 'not-a-psbt'}, {chainId: TESTNET});
    expect(review.level).toBe('danger');
    expect(review.blocked).toBe(false);
  });
});

describe('reviewPsbt with the wallet’s other addresses', () => {
  const secondKey = ECPair.fromPrivateKey(Buffer.alloc(32, 3), {network});
  const second = p2wpkh(secondKey).address;
  const stranger = p2wpkh(otherKey).address;
  const own = [walletAddress, second];
  const build = (inputs, outputs) => {
    const psbt = new bitcoin.Psbt({network});
    inputs.forEach(([key, value, extra], i) =>
      psbt.addInput({
        hash: `${i + 1}`.repeat(64),
        index: 0,
        ...(value === null
          ? {}
          : {witnessUtxo: {script: p2wpkh(key).output, value}}),
        ...extra,
      }),
    );
    outputs.forEach(([address, value]) => psbt.addOutput({address, value}));
    return psbt.toBase64();
  };
  const review = (psbt, signInputs, walletAddresses = own) =>
    reviewPsbt(
      {psbt, signInputs},
      {chainId: TESTNET, walletAddress, walletAddresses},
    );
  const rowsOf = result =>
    Object.fromEntries(result.rows.map(row => [row.label, row.value]));

  it('marks change to another address of the wallet as its own', () => {
    const result = review(
      build(
        [[walletKey, 200000]],
        [
          [stranger, 150000],
          [second, 40000],
        ],
      ),
      [{index: 0, address: walletAddress}],
    );
    expect(result.level).toBe('none');
    expect(rowsOf(result)['Output 2']).toBe(
      `${second}: 0.0004 BTC (this wallet)`,
    );
  });

  it('signs inputs of every address when the site lists none', () => {
    const result = review(
      build(
        [
          [walletKey, 100000],
          [secondKey, 100000],
        ],
        [[stranger, 190000]],
      ),
      [],
    );
    expect(rowsOf(result)['Inputs you sign']).toBe('2 (#0, #1)');
    expect(result.level).toBe('none');
  });

  it('blocks an input the site wants signed with an address that is not ours', () => {
    const result = review(build([[walletKey, 200000]], [[stranger, 190000]]), [
      {index: 0, address: stranger},
    ]);
    expect(result).toMatchObject({level: 'danger', blocked: true});
    expect(result.reasons).toEqual([
      'The site asks to sign input #0 with an address that does not belong to this wallet. It cannot be signed.',
    ]);
  });

  it('blocks an input that belongs to another of our addresses than the one named', () => {
    const result = review(build([[walletKey, 200000]], [[stranger, 190000]]), [
      {index: 0, address: second},
    ]);
    expect(result).toMatchObject({level: 'danger', blocked: true});
    expect(result.reasons[0]).toMatch(/input #0 belongs to another address/i);
  });

  it('keeps an input with a script that is not an address of ours (a shared one)', () => {
    const result = review(build([[otherKey, 200000]], [[stranger, 190000]]), [
      {index: 0, address: walletAddress},
    ]);
    expect(result.blocked).toBe(false);
  });

  describe('what moves in and out of the wallet', () => {
    it('counts every input and output of the wallet', () => {
      const result = review(
        build(
          [
            [walletKey, 100000],
            [secondKey, 50000],
            [otherKey, 70000],
          ],
          [
            [stranger, 120000],
            [second, 80000],
          ],
        ),
        [{index: 0}, {index: 1}],
      );
      expect(result.moves).toEqual({
        outSats: '150000',
        inSats: '80000',
        complete: true,
      });
      expect(result.fee).toEqual({
        state: 'ready',
        sats: '20000',
        verified: false,
      });
    });

    it('is not complete when the amount of an input it signs is missing', () => {
      const result = review(
        build(
          [
            [walletKey, 100000],
            [secondKey, null],
          ],
          [[stranger, 90000]],
        ),
        [{index: 0}, {index: 1, address: second}],
      );
      expect(result.moves.complete).toBe(false);
      expect(result.fee).toEqual({
        state: 'unknown',
        sats: null,
        verified: false,
      });
    });

    it('is not complete when it signs an input that is not at its own address', () => {
      const result = review(build([[otherKey, 100000]], [[stranger, 90000]]), [
        {index: 0, address: walletAddress},
      ]);
      expect(result.moves.complete).toBe(false);
    });

    it('does not count an output that can still be changed', () => {
      const psbt = build(
        [[walletKey, 100000, {sighashType: 0x83}]],
        [
          [walletAddress, 90000],
          [second, 500000],
        ],
      );
      const result = review(psbt, [{index: 0}]);
      expect(result.moves).toEqual({
        outSats: '100000',
        inSats: '90000',
        complete: true,
      });
      expect(result.fee.state).toBe('open');
    });

    it('gives the fee and that it is verified', () => {
      const result = review(build([[walletKey, 100000]], [[stranger, 99000]]), [
        {index: 0},
      ]);
      expect(result.fee).toEqual({
        state: 'ready',
        sats: '1000',
        verified: true,
      });
    });
  });
});

describe('getUnsafePsbtInput', () => {
  const outputs = [{address: p2wpkh(otherKey).address, value: 1000}];
  // undefined = no sighashType field (ALL, or DEFAULT for taproot).
  it.each([undefined, 0x01, 0x81, 0x03, 0x83])('accepts sighash %s', type => {
    expect(
      getUnsafePsbtInput(buildPsbt({sighashType: type, outputs}), [0]),
    ).toBeNull();
  });

  it.each([0x02, 0x82, 0x04, 0x41])('refuses sighash %s', type => {
    expect(
      getUnsafePsbtInput(buildPsbt({sighashType: type, outputs}), [0]),
    ).toMatchObject({index: 0});
  });

  it('refuses SIGHASH_SINGLE on an input with no matching output', () => {
    expect(
      getUnsafePsbtInput(buildPsbt({sighashType: 0x83, outputs: []}), [0]),
    ).toMatchObject({index: 0});
  });
});
