import ECPairFactory from 'ecpair';
import ecc from '@bitcoinerlab/secp256k1';
import * as bitcoin from 'bitcoinjs-lib';
import {BitcoinChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/BitcoinChain';
import {
  broadcastBitcoinTransaction,
  fetchBitcoinTransactionDetails,
} from 'dok-wallet-blockchain-networks/service/bitcoinDataSource';

jest.mock('dok-wallet-blockchain-networks/config/config', () => ({
  IS_SANDBOX: true,
  config: {
    get BITCOIN_NETWORK_STRING() {
      return require('bitcoinjs-lib').networks.testnet;
    },
  },
}));

jest.mock('dok-wallet-blockchain-networks/helper', () => ({
  convertToSmallAmount: jest.fn(),
  getExplorerTxUrl: jest.fn(),
  mergeUniqueAccounts: jest.fn((a, b) => [...(a || []), ...(b || [])]),
  parseBalance: jest.fn(value => value),
  validateNumber: jest.fn(),
}));

jest.mock('dok-wallet-blockchain-networks/service/bitcoinDataSource', () => ({
  isAddressUsageScanAvailable: jest.fn(() => true),
  fetchBitcoinAddressUsage: jest.fn(),
  fetchBitcoinBalances: jest.fn(),
  fetchBitcoinTransactionDetails: jest.fn(),
  fetchBitcoinUTXO: jest.fn(),
  fetchBitcoinTransactions: jest.fn(),
  fetchBitcoinTransaction: jest.fn(),
  broadcastBitcoinTransaction: jest.fn(),
  fetchBitcoinFeeRate: jest.fn(),
}));

const network = bitcoin.networks.testnet;
const ECPair = ECPairFactory(ecc);
bitcoin.initEccLib(ecc);

// Deterministic keys so failures are reproducible.
// eslint-disable-next-line no-undef
const walletKey = ECPair.fromPrivateKey(Buffer.alloc(32, 1), {network});
// eslint-disable-next-line no-undef
const strangerKey = ECPair.fromPrivateKey(Buffer.alloc(32, 2), {network});
const walletWif = walletKey.toWIF();

const p2wpkhOf = key =>
  bitcoin.payments.p2wpkh({pubkey: key.publicKey, network});

// Mirrors what AppKit Lab's BitcoinUtil.createSignPSBTParams builds: one
// witnessUtxo input owned by `ownerKey`, one payment output, no signatures.
const buildUnsignedPsbt = ownerKey => {
  const owner = p2wpkhOf(ownerKey);
  const psbt = new bitcoin.Psbt({network});
  psbt.addInput({
    hash: 'aa'.repeat(32),
    index: 0,
    witnessUtxo: {script: owner.output, value: 10000},
  });
  psbt.addOutput({address: p2wpkhOf(walletKey).address, value: 5000});
  return psbt.toBase64();
};

const p2pkhOf = key => bitcoin.payments.p2pkh({pubkey: key.publicKey, network});
const p2shP2wpkhOf = key =>
  bitcoin.payments.p2sh({
    redeem: bitcoin.payments.p2wpkh({pubkey: key.publicKey, network}),
    network,
  });

// A previous transaction paying `payment` so a legacy input can be given a
// real nonWitnessUtxo (bitcoinjs checks its hash against the prevout).
const buildPrevTx = payment => {
  const tx = new bitcoin.Transaction();
  // eslint-disable-next-line no-undef
  tx.addInput(Buffer.alloc(32, 3), 0);
  tx.addOutput(payment.output, 10000);
  return tx;
};

// Same shape as the segwit fixture but for an arbitrary script type, and
// still witnessUtxo-only: that is what AppKit Lab sends regardless of type.
const buildWitnessOnlyPsbt = (payment, prevTx) => {
  const psbt = new bitcoin.Psbt({network});
  psbt.addInput({
    hash: prevTx.getId(),
    index: 0,
    witnessUtxo: {script: payment.output, value: 10000},
  });
  psbt.addOutput({address: p2wpkhOf(walletKey).address, value: 5000});
  return psbt.toBase64();
};

const decode = base64 => bitcoin.Psbt.fromBase64(base64, {network});

const signPsbt = (data, chain_name = 'bitcoin') =>
  BitcoinChain().signPsbt({
    signTypeData: data,
    privateKey: walletWif,
    chain_name,
  });

describe('BitcoinChain.signPsbt (bip122 WalletConnect)', () => {
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    broadcastBitcoinTransaction.mockReset();
    fetchBitcoinTransactionDetails.mockReset();
  });

  afterEach(() => {
    console.error.mockRestore();
  });

  it('signs and finalizes every wallet-owned input when signInputs is empty', async () => {
    const result = await signPsbt({
      psbt: buildUnsignedPsbt(walletKey),
      signInputs: [],
      broadcast: false,
    });

    const signed = decode(result.psbt);
    expect(signed.data.inputs[0].finalScriptWitness).toBeDefined();
    expect(result.txid).toBeUndefined();
  });

  it('treats a missing signInputs the same as an empty one', async () => {
    const result = await signPsbt({
      psbt: buildUnsignedPsbt(walletKey),
      broadcast: false,
    });

    expect(decode(result.psbt).data.inputs[0].finalScriptWitness).toBeDefined();
  });

  it('broadcasts the finalized transaction when broadcast is true and signInputs is empty', async () => {
    broadcastBitcoinTransaction.mockResolvedValue('deadbeef');

    const result = await signPsbt({
      psbt: buildUnsignedPsbt(walletKey),
      signInputs: [],
      broadcast: true,
    });

    expect(result.txid).toBe('deadbeef');
    expect(broadcastBitcoinTransaction).toHaveBeenCalledTimes(1);
    const {txHex} = broadcastBitcoinTransaction.mock.calls[0][0];
    const tx = bitcoin.Transaction.fromHex(txHex);
    expect(tx.ins).toHaveLength(1);
    expect(tx.ins[0].witness.length).toBeGreaterThan(0);
  });

  it('still honours an explicit signInputs list', async () => {
    const result = await signPsbt({
      psbt: buildUnsignedPsbt(walletKey),
      signInputs: [{index: 0, address: p2wpkhOf(walletKey).address}],
      broadcast: false,
    });

    expect(decode(result.psbt).data.inputs[0].finalScriptWitness).toBeDefined();
  });

  it('refuses when no input belongs to this wallet', async () => {
    await expect(
      signPsbt({
        psbt: buildUnsignedPsbt(strangerKey),
        signInputs: [],
        broadcast: false,
      }),
    ).rejects.toThrow('No PSBT inputs belong to this wallet');
    expect(broadcastBitcoinTransaction).not.toHaveBeenCalled();
  });

  describe('with the wallet’s other addresses', () => {
    // eslint-disable-next-line no-undef
    const secondKey = ECPair.fromPrivateKey(Buffer.alloc(32, 3), {network});
    const PAYMENTS = {
      bitcoin: p2wpkhOf,
      bitcoin_segwit: p2shP2wpkhOf,
      bitcoin_legacy: p2pkhOf,
      bitcoin_taproot: key =>
        bitcoin.payments.p2tr({
          internalPubkey: key.publicKey.subarray(1, 33),
          network,
        }),
    };
    const accountOf = paymentOf => ({
      addresses: [walletKey, secondKey].map(key => ({
        address: paymentOf(key).address,
        derivePath: "m/84'/1'/0'/0/0",
        privateKey: key.toWIF(),
      })),
    });
    // One input of each address, witnessUtxo only, as AppKit builds them.
    const buildTwoInputs = paymentOf => {
      const prevTxs = [walletKey, secondKey].map(key =>
        buildPrevTx(paymentOf(key)),
      );
      const psbt = new bitcoin.Psbt({network});
      [walletKey, secondKey].forEach((key, i) =>
        psbt.addInput({
          hash: prevTxs[i].getId(),
          index: 0,
          witnessUtxo: {script: paymentOf(key).output, value: 10000},
        }),
      );
      psbt.addOutput({address: p2wpkhOf(strangerKey).address, value: 15000});
      fetchBitcoinTransactionDetails.mockImplementation(
        async ({transaction_data}) => ({
          data: transaction_data.map(item => ({
            ...item,
            txhash: prevTxs.find(tx => tx.getId() === item.txid).toHex(),
          })),
        }),
      );
      return psbt.toBase64();
    };
    const sign = (data, chain_name, bitcoinAccount) =>
      BitcoinChain().signPsbt({
        signTypeData: data,
        privateKey: walletWif,
        chain_name,
        bitcoinAccount,
      });

    it.each(Object.keys(PAYMENTS))(
      'signs each input with the key of its own address (%s)',
      async chain_name => {
        const paymentOf = PAYMENTS[chain_name];
        const account = accountOf(paymentOf);
        broadcastBitcoinTransaction.mockResolvedValue('txid-2');
        const psbt = buildTwoInputs(paymentOf);
        for (const signInputs of [
          [],
          account.addresses.map(({address}, index) => ({address, index})),
        ]) {
          broadcastBitcoinTransaction.mockClear();
          await sign({psbt, signInputs, broadcast: true}, chain_name, account);
          const tx = bitcoin.Transaction.fromHex(
            broadcastBitcoinTransaction.mock.calls[0][0].txHex,
          );
          expect(tx.ins).toHaveLength(2);
          const signers = tx.ins.map(
            input => input.witness[1] || input.script.subarray(-33),
          );
          if (chain_name !== 'bitcoin_taproot') {
            expect(signers.map(key => key.toString('hex'))).toEqual(
              [walletKey, secondKey].map(key => key.publicKey.toString('hex')),
            );
          }
        }
      },
    );

    it('signs only what the site lists', async () => {
      const account = accountOf(p2wpkhOf);
      const result = await sign(
        {
          psbt: buildTwoInputs(p2wpkhOf),
          signInputs: [{index: 1, address: account.addresses[1].address}],
        },
        'bitcoin',
        account,
      );
      const {inputs} = decode(result.psbt).data;
      expect(inputs[0].finalScriptWitness).toBeUndefined();
      expect(inputs[1].finalScriptWitness).toBeDefined();
    });

    it.each([
      ['an address that is not ours', () => p2wpkhOf(strangerKey).address],
      ['another of our addresses', () => p2wpkhOf(secondKey).address],
    ])('refuses an input named with %s', async (_, addressOf) => {
      await expect(
        sign(
          {
            psbt: buildTwoInputs(p2wpkhOf),
            signInputs: [{index: 0, address: addressOf()}],
            broadcast: true,
          },
          'bitcoin',
          accountOf(p2wpkhOf),
        ),
      ).rejects.toThrow(/input #0/i);
      expect(broadcastBitcoinTransaction).not.toHaveBeenCalled();
    });
  });

  describe('signature types (sighash)', () => {
    const own = () => p2wpkhOf(walletKey);
    // `inputSighash` is the type stored in the PSBT input; the dApp's
    // signInputs[].sighashTypes allow-list always permits it here.
    const buildPsbt = ({inputSighash, outputs = 1, walletInputIndex = 0}) => {
      const psbt = new bitcoin.Psbt({network});
      for (let i = 0; i <= walletInputIndex; i++) {
        const owner = i === walletInputIndex ? own() : p2wpkhOf(strangerKey);
        psbt.addInput({
          hash: (i + 10).toString(16).padStart(2, '0').repeat(32),
          index: 0,
          witnessUtxo: {script: owner.output, value: 10000},
          ...(i === walletInputIndex && inputSighash !== undefined
            ? {sighashType: inputSighash}
            : {}),
        });
      }
      for (let i = 0; i < outputs; i++) {
        psbt.addOutput({address: p2wpkhOf(strangerKey).address, value: 5000});
      }
      return psbt.toBase64();
    };
    const signWith = (sighash, options = {}) =>
      signPsbt({
        psbt: buildPsbt({inputSighash: sighash, ...options}),
        signInputs: [
          {
            index: options.walletInputIndex ?? 0,
            address: own().address,
            sighashTypes: [sighash],
          },
        ],
        broadcast: false,
      });

    it.each([
      ['SIGHASH_NONE', 0x02],
      ['SIGHASH_NONE|ANYONECANPAY', 0x82],
    ])('refuses %s, which does not cover the outputs', async (_l, type) => {
      await expect(signWith(type)).rejects.toThrow(/not signed/);
      expect(broadcastBitcoinTransaction).not.toHaveBeenCalled();
    });

    it('refuses SIGHASH_SINGLE when no output has the input index', async () => {
      await expect(
        signWith(0x83, {walletInputIndex: 1, outputs: 1}),
      ).rejects.toThrow(/not signed/);
    });

    it.each([
      ['SIGHASH_ALL|ANYONECANPAY', 0x81, {}],
      ['SIGHASH_SINGLE|ANYONECANPAY (marketplace listing)', 0x83, {}],
      ['SIGHASH_SINGLE with a matching output', 0x03, {}],
    ])('still signs %s', async (_l, type, options) => {
      const result = await signWith(type, options);
      expect(
        decode(result.psbt).data.inputs[0].finalScriptWitness,
      ).toBeDefined();
    });
  });

  describe('inputs that lack what the signer needs for the address type', () => {
    it('legacy: fetches the previous transaction and signs a witnessUtxo-only P2PKH input', async () => {
      const legacy = p2pkhOf(walletKey);
      const prevTx = buildPrevTx(legacy);
      fetchBitcoinTransactionDetails.mockResolvedValue({
        status: 200,
        data: [
          {txid: prevTx.getId(), vout: 0, value: 10000, txhash: prevTx.toHex()},
        ],
      });

      const result = await signPsbt(
        {psbt: buildWitnessOnlyPsbt(legacy, prevTx), signInputs: []},
        'bitcoin_legacy',
      );

      expect(fetchBitcoinTransactionDetails).toHaveBeenCalledTimes(1);
      expect(fetchBitcoinTransactionDetails).toHaveBeenCalledWith({
        transaction_data: [
          {txid: prevTx.getId(), vout: 0, fromAddress: legacy.address},
        ],
      });
      const signed = decode(result.psbt);
      expect(signed.data.inputs[0].finalScriptSig).toBeDefined();
      expect(signed.extractTransaction().ins[0].script.length).toBeGreaterThan(
        0,
      );
    });

    it('legacy: does not fetch when the input already carries nonWitnessUtxo', async () => {
      const legacy = p2pkhOf(walletKey);
      const prevTx = buildPrevTx(legacy);
      const psbt = new bitcoin.Psbt({network});
      psbt.addInput({
        hash: prevTx.getId(),
        index: 0,
        nonWitnessUtxo: prevTx.toBuffer(),
      });
      psbt.addOutput({address: legacy.address, value: 5000});

      const result = await signPsbt(
        {psbt: psbt.toBase64(), signInputs: []},
        'bitcoin_legacy',
      );

      expect(fetchBitcoinTransactionDetails).not.toHaveBeenCalled();
      expect(decode(result.psbt).data.inputs[0].finalScriptSig).toBeDefined();
    });

    it('legacy: fails clearly when the previous transaction cannot be fetched', async () => {
      const legacy = p2pkhOf(walletKey);
      const prevTx = buildPrevTx(legacy);
      fetchBitcoinTransactionDetails.mockResolvedValue({status: 200, data: []});

      await expect(
        signPsbt(
          {psbt: buildWitnessOnlyPsbt(legacy, prevTx), signInputs: []},
          'bitcoin_legacy',
        ),
      ).rejects.toThrow(/previous transaction/);
    });

    it('segwit: adds the redeemScript a P2SH-P2WPKH input is missing', async () => {
      const segwit = p2shP2wpkhOf(walletKey);
      const prevTx = buildPrevTx(segwit);

      const result = await signPsbt(
        {psbt: buildWitnessOnlyPsbt(segwit, prevTx), signInputs: []},
        'bitcoin_segwit',
      );

      expect(fetchBitcoinTransactionDetails).not.toHaveBeenCalled();
      const input = decode(result.psbt).data.inputs[0];
      expect(input.finalScriptWitness).toBeDefined();
      expect(input.finalScriptSig).toBeDefined();
    });
  });
});
