/**
 * The WalletConnect request screen for Bitcoin (bip122): what leaves the
 * wallet, the fee card and whether Confirm is available.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/walletConnectRequestView.bitcoin.test.js
 */
import ECPairFactory from 'ecpair';
import ecc from '@bitcoinerlab/secp256k1';
import * as bitcoin from 'bitcoinjs-lib';
import {Buffer} from 'buffer';
import {
  BITCOIN_FEE_UNKNOWN_REASON,
  buildWalletConnectRequestView,
  getWalletConnectNetworkFeeGate,
} from 'dok-wallet-blockchain-networks/helper/walletConnectRequestView';
import {reviewBitcoinTransfer} from 'dok-wallet-blockchain-networks/helper/bitcoinTransfer';
import {
  reviewBitcoinAddressRequest,
  reviewBitcoinSignMessage,
} from 'dok-wallet-blockchain-networks/helper/bitcoinAccount';
import {reviewPsbt} from 'dok-wallet-blockchain-networks/helper/psbtReview';

const chainId = 'bip122:000000000019d6689c085ae165831e93';
const network = bitcoin.networks.bitcoin;
const ECPair = ECPairFactory(ecc);
const paymentOf = byte =>
  bitcoin.payments.p2wpkh({
    pubkey: ECPair.fromPrivateKey(Buffer.alloc(32, byte), {network}).publicKey,
    network,
  });
const WALLET = paymentOf(1).address;
const SECOND = paymentOf(2).address;
const STRANGER = paymentOf(3).address;
const bitcoinAddresses = [
  {address: WALLET, balance: '0'},
  {address: SECOND, balance: '500'},
];
const ownAddresses = [WALLET, SECOND];

const nativeCoin = {
  chain_name: 'bitcoin',
  chain_symbol: 'BTC',
  chain_display_name: 'Bitcoin',
  name: 'Bitcoin',
  symbol: 'BTC',
  type: 'coin',
  decimal: 8,
  currencyRate: '100000',
  address: WALLET,
};
const base = {
  requestId: 7,
  chainId,
  nativeCoin,
  coins: [{...nativeCoin, totalAmount: '0.5'}],
  signerName: 'Main wallet',
  fiatSymbol: '$',
  peer: {name: 'Swap', url: 'https://swap.example'},
  gate: {needsAcknowledgement: false, blocked: false},
};
const feeAnswer = fee => ({
  requestId: 7,
  state: 'ready',
  fee: {
    feeSats: '2420',
    amountSats: '150000',
    totalSats: '152420',
    availableSats: '50000000',
    problem: null,
    ...fee,
  },
});
const rowOf = (view, label) =>
  [...view.details.first, ...view.details.more].find(
    row => row.label === label,
  );

describe('sendTransfer', () => {
  const sendView = (params, networkFee = feeAnswer()) => {
    const signTypeData = {
      account: WALLET,
      recipientAddress: STRANGER,
      amount: '150000',
      ...params,
    };
    return buildWalletConnectRequestView({
      ...base,
      method: 'sendTransfer',
      signTypeData,
      requestReview: reviewBitcoinTransfer(signTypeData, {
        chainId,
        ownAddresses,
      }),
      networkFee,
    });
  };

  it('shows the BTC that leaves, the receiver, the balance and the fee', () => {
    const view = sendView();
    expect(view.title).toBe('Send');
    expect(view.assets).toMatchObject({
      state: 'ready',
      simulated: true,
      note: null,
      totalFiat: '−$150.00',
      items: [
        {direction: 'out', amount: '0.0015', symbol: 'BTC', fiat: '$150.00'},
      ],
    });
    expect(rowOf(view, 'Receiver')).toMatchObject({
      kind: 'address',
      copy: STRANGER,
    });
    expect(rowOf(view, 'Amount').value).toBe('0.0015 BTC');
    expect(rowOf(view, 'Your balance')?.value ?? '').toContain('0.5');
    expect(view.networkFee).toEqual({
      state: 'ready',
      native: '0.0000242',
      note: 'Estimate',
      problem: null,
    });
    expect(view.warning).toEqual({level: 'none', reasons: []});
  });

  it('says that a payment to an own address costs only the fee', () => {
    const view = sendView({recipientAddress: SECOND});
    expect(view.assets.items).toEqual([]);
    expect(view.assets.note).toBe(
      'This payment goes to an address of this wallet. Only the network fee leaves it.',
    );
  });

  it('shows a memo in full, never shortened like an address', () => {
    const memo = '33613a4554483a307831323334353637';
    const view = sendView({memo});
    expect(rowOf(view, 'Memo (hex)')).toMatchObject({
      kind: 'text',
      value: memo,
    });
  });

  it('blocks a payment the wallet cannot cover', () => {
    const networkFee = feeAnswer({availableSats: '151000', problem: 'balance'});
    expect(sendView({}, networkFee).warning).toEqual({
      level: 'danger',
      reasons: [
        'Not enough BTC: this payment needs 0.0015242 BTC with its network fee, and this wallet has 0.00151 BTC.',
      ],
    });
    const gate = answer =>
      getWalletConnectNetworkFeeGate({
        requestId: 7,
        method: 'sendTransfer',
        networkFee: answer,
      });
    expect(gate(networkFee)).toEqual({pending: false, blocked: true});
    expect(gate(feeAnswer())).toEqual({pending: false, blocked: false});
    expect(gate(undefined)).toEqual({pending: true, blocked: false});
  });

  it('warns before a payment whose fee could not be worked out', () => {
    for (const state of ['failed', 'unavailable']) {
      const networkFee = {requestId: 7, state, fee: null};
      const view = sendView({}, networkFee);
      expect(view.networkFee.native).toBeNull();
      expect(view.warning).toEqual({
        level: 'warn',
        reasons: [BITCOIN_FEE_UNKNOWN_REASON],
      });
      expect(
        getWalletConnectNetworkFeeGate({
          requestId: 7,
          method: 'sendTransfer',
          networkFee,
        }),
      ).toEqual({
        pending: false,
        blocked: false,
        warning: BITCOIN_FEE_UNKNOWN_REASON,
      });
    }
  });

  it('has no Assets card for a request it cannot send', () => {
    const view = sendView({amount: '1.5'});
    expect(view.assets.state).toBe('none');
    expect(view.warning.level).toBe('danger');
  });
});

describe('signPsbt', () => {
  const buildPsbt = (inputs, outputs) => {
    const psbt = new bitcoin.Psbt({network});
    inputs.forEach(([byte, value, extra], i) =>
      psbt.addInput({
        hash: `${i + 1}`.repeat(64),
        index: 0,
        ...(value === null
          ? {}
          : {witnessUtxo: {script: paymentOf(byte).output, value}}),
        ...extra,
      }),
    );
    outputs.forEach(([address, value]) => psbt.addOutput({address, value}));
    return psbt.toBase64();
  };
  const psbtView = (psbt, params) => {
    const signTypeData = {account: WALLET, psbt, signInputs: [], ...params};
    return buildWalletConnectRequestView({
      ...base,
      method: 'signPsbt',
      signTypeData,
      requestReview: reviewPsbt(signTypeData, {
        chainId,
        walletAddress: WALLET,
        walletAddresses: ownAddresses,
      }),
      networkFee: {requestId: 7, state: 'none', fee: null},
    });
  };
  const COLLECTIBLES = 'Inscriptions and runes on these coins are not shown.';

  it('shows what leaves the wallet after its own change, and the fee apart', () => {
    const view = psbtView(
      buildPsbt(
        [
          [1, 100000],
          [2, 100000],
        ],
        [
          [STRANGER, 150000],
          [SECOND, 49000],
        ],
      ),
      {broadcast: true},
    );
    expect(view.assets).toMatchObject({
      state: 'ready',
      simulated: true,
      note: `Includes the network fee. ${COLLECTIBLES}`,
      items: [{direction: 'out', amount: '0.00151', symbol: 'BTC'}],
    });
    expect(view.networkFee).toEqual({
      state: 'ready',
      native: '0.00001',
      note: null,
      problem: null,
    });
    expect(rowOf(view, 'Network fee')).toBeUndefined();
    expect(rowOf(view, 'Inputs you sign').value).toBe('2 (#0, #1)');
  });

  it('says that the fee is charged only if the site sends it', () => {
    const psbt = buildPsbt([[1, 100000]], [[STRANGER, 99000]]);
    expect(psbtView(psbt).networkFee.note).toBe(
      'Charged only if the site sends it',
    );
    expect(psbtView(psbt, {broadcast: true}).networkFee.note).toBeNull();
  });

  it('shows BTC that comes in', () => {
    const view = psbtView(
      buildPsbt(
        [
          [1, 10000],
          [3, 500000],
        ],
        [[WALLET, 400000]],
      ),
    );
    expect(view.assets.items).toMatchObject([
      {direction: 'in', amount: '0.0039'},
    ]);
    expect(view.networkFee.note).toBe(
      'Not verified · Charged only if the site sends it',
    );
  });

  it('never guesses when the amount of an input is left out', () => {
    const view = psbtView(
      buildPsbt(
        [
          [1, 100000],
          [2, null],
        ],
        [[STRANGER, 90000]],
      ),
      {signInputs: [{index: 0}, {index: 1}]},
    );
    expect(view.assets).toMatchObject({
      state: 'unreadable',
      items: [],
      note: `What leaves this wallet could not be worked out from this transaction. ${COLLECTIBLES}`,
    });
    expect(view.networkFee).toMatchObject({
      native: null,
      note: 'Could not be worked out',
    });
  });

  it('says who sets an open fee', () => {
    const view = psbtView(
      buildPsbt([[1, 100000, {sighashType: 0x83}]], [[WALLET, 100000]]),
    );
    expect(view.networkFee).toMatchObject({
      native: null,
      note: 'Set by whoever completes the transaction',
    });
    expect(view.assets).toMatchObject({
      items: [],
      note: `No BTC leaves or enters this wallet. ${COLLECTIBLES}`,
    });
  });

  it('never holds or blocks Confirm for the fee: the inputs pay it', () => {
    expect(
      getWalletConnectNetworkFeeGate({
        requestId: 7,
        method: 'signPsbt',
        networkFee: undefined,
      }),
    ).toEqual({pending: false, blocked: false});
  });

  it('has no Assets card for a PSBT it cannot read', () => {
    const view = psbtView('nope');
    expect(view.assets.state).toBe('none');
    expect(view.networkFee.note).toBe('Could not be worked out');
  });
});

describe('getAccountAddresses', () => {
  const view = addresses =>
    buildWalletConnectRequestView({
      ...base,
      method: 'getAccountAddresses',
      signTypeData: {account: WALLET},
      requestReview: reviewBitcoinAddressRequest(addresses),
    });

  it('lists the addresses the site will get', () => {
    const shown = view(bitcoinAddresses);
    expect(shown.title).toBe('Share addresses');
    expect(rowOf(shown, 'Address 1')).toMatchObject({copy: WALLET});
    expect(rowOf(shown, 'Address 2')).toMatchObject({copy: SECOND});
    expect(shown.warning).toEqual({
      level: 'warn',
      reasons: [
        'The site will see these 2 addresses, their balances and their payment history, and that they belong to one wallet.',
      ],
    });
  });

  it('needs no warning for the connected address alone', () => {
    const shown = view([bitcoinAddresses[0], {address: SECOND, balance: '0'}]);
    expect(rowOf(shown, 'Address 2')).toBeUndefined();
    expect(shown.warning.level).toBe('none');
  });
});

describe('signMessage', () => {
  const review = address =>
    reviewBitcoinSignMessage({message: 'hi', address}, bitcoinAddresses);

  it('has nothing to add for the connected address', () => {
    expect(review(undefined)).toBeNull();
    expect(review(WALLET)).toBeNull();
    expect(
      buildWalletConnectRequestView({
        ...base,
        method: 'signMessage',
        signTypeData: {message: 'hi'},
        requestReview: null,
      }).title,
    ).toBe('Sign message');
  });

  it('names another address of the wallet that signs', () => {
    expect(review(SECOND)).toEqual({
      level: 'none',
      blocked: false,
      reasons: [],
      rows: [{label: 'Signs with', value: SECOND}],
    });
  });

  it('blocks an address that is not the wallet’s', () => {
    expect(review(STRANGER)).toMatchObject({
      level: 'danger',
      blocked: true,
      reasons: [
        'The site asks to sign with an address that does not belong to this wallet. It cannot be signed.',
      ],
    });
  });
});
