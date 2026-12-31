import * as bitcoin from 'bitcoinjs-lib';
import ECPairFactory from 'ecpair';
import ecc from '@bitcoinerlab/secp256k1';
import {toXOnly} from 'bitcoinjs-lib/src/psbt/bip371';
import {
  readBitcoinTransfer,
  reviewBitcoinTransfer,
} from 'dok-wallet-blockchain-networks/helper/bitcoinTransfer';

jest.mock('dok-wallet-blockchain-networks/config/config', () => ({
  IS_SANDBOX: false,
  config: {
    get BITCOIN_NETWORK_STRING() {
      return require('bitcoinjs-lib').networks.bitcoin;
    },
  },
}));

const MAINNET = 'bip122:000000000019d6689c085ae165831e93';
const TESTNET = 'bip122:000000000933ea01ad0ee984209779ba';
const network = bitcoin.networks.bitcoin;
bitcoin.initEccLib(ecc);
// eslint-disable-next-line no-undef
const key = ECPairFactory(ecc).fromPrivateKey(Buffer.alloc(32, 5), {network});
const pubkey = key.publicKey;
const SEGWIT = bitcoin.payments.p2wpkh({pubkey, network}).address;
const LEGACY = bitcoin.payments.p2pkh({pubkey, network}).address;
const NESTED = bitcoin.payments.p2sh({
  redeem: bitcoin.payments.p2wpkh({pubkey, network}),
  network,
}).address;
const TAPROOT = bitcoin.payments.p2tr({
  internalPubkey: toXOnly(pubkey),
  network,
}).address;

const read = params => readBitcoinTransfer(params, {network});

describe('readBitcoinTransfer', () => {
  it('reads the receiver, whole satoshis and no memo', () => {
    expect(
      read({account: LEGACY, recipientAddress: SEGWIT, amount: '123000000'}),
    ).toEqual({
      recipient: SEGWIT,
      amountSats: '123000000',
      memo: null,
      error: null,
    });
  });

  it('reads a request sent as a one-item list, and an amount sent as a number', () => {
    expect(read([{recipientAddress: SEGWIT, amount: 1500}])).toMatchObject({
      amountSats: '1500',
      error: null,
    });
  });

  it.each([SEGWIT, LEGACY, NESTED, TAPROOT])('accepts receiver %s', address => {
    expect(read({recipientAddress: address, amount: '1500'}).error).toBeNull();
  });

  it.each([
    ['missing', undefined],
    ['not an address', 'bc1qnope'],
    ['Bitcoin Cash', `bitcoincash:${LEGACY}`],
    ['a testnet address', 'tb1qvux25709r4uw6rzc8wyl7wwecjdhrx0873q8sh'],
    [
      'a SegWit version not in use yet',
      bitcoin.address.toBech32(pubkey.subarray(1), 2, 'bc'),
    ],
  ])('refuses a receiver that is %s', (_, recipientAddress) => {
    expect(read({recipientAddress, amount: '1500'}).error).toBe('recipient');
  });

  // Anything that two readers could read differently is refused.
  it.each([
    undefined,
    '',
    '0',
    '-5',
    '1.5',
    '1e8',
    '0x10',
    ' 1500',
    1.5,
    0,
    '2100000000000001',
  ])('refuses the amount %p', amount => {
    expect(read({recipientAddress: SEGWIT, amount}).error).toBe('amount');
  });

  it('reads a memo of up to 80 bytes', () => {
    const memo = 'ab'.repeat(80);
    expect(
      read({recipientAddress: SEGWIT, amount: '1500', memo}),
    ).toMatchObject({memo, error: null});
    expect(
      read({recipientAddress: SEGWIT, amount: '1500', memo: ''}),
    ).toMatchObject({memo: null, error: null});
  });

  it.each(['ab'.repeat(81), 'abc', '0xab', '=:ETH.ETH', 12, {}])(
    'refuses the memo %p',
    memo => {
      expect(read({recipientAddress: SEGWIT, amount: '1500', memo}).error).toBe(
        'memo',
      );
    },
  );
});

describe('reviewBitcoinTransfer', () => {
  const review = (params, extra) =>
    reviewBitcoinTransfer(params, {chainId: MAINNET, ...extra});

  it('shows the receiver and the amount in BTC', () => {
    expect(review({recipientAddress: SEGWIT, amount: '123000000'})).toEqual({
      level: 'none',
      blocked: false,
      reasons: [],
      rows: [
        {label: 'Receiver', value: SEGWIT},
        {label: 'Amount', value: '1.23 BTC'},
      ],
      transfer: {amountSats: '123000000', toOwnAddress: false},
    });
  });

  it('marks a payment to one of the wallet’s own addresses', () => {
    expect(
      review(
        {recipientAddress: SEGWIT, amount: '1500'},
        {ownAddresses: [LEGACY, SEGWIT]},
      ).transfer,
    ).toEqual({amountSats: '1500', toOwnAddress: true});
  });

  it('shows the memo as sent, and as text when it can be read', () => {
    const rowsOf = memo =>
      review({recipientAddress: SEGWIT, amount: '1500', memo}).rows.slice(2);
    expect(rowsOf('3d3a455448')).toEqual([
      {label: 'Memo', value: '=:ETH'},
      {label: 'Memo (hex)', value: '3d3a455448'},
    ]);
    expect(rowsOf('00ff')).toEqual([{label: 'Memo (hex)', value: '00ff'}]);
  });

  it.each([
    [{recipientAddress: 'nope', amount: '1500'}, /receiver/i],
    [{recipientAddress: SEGWIT, amount: '1.5'}, /amount/i],
    [{recipientAddress: SEGWIT, amount: '1500', memo: 'hello'}, /memo/i],
    [undefined, /receiver/i],
  ])('blocks a request it cannot send as asked (%j)', (params, reason) => {
    const result = review(params);
    expect(result).toMatchObject({level: 'danger', blocked: true});
    expect(result.reasons).toHaveLength(1);
    expect(result.reasons[0]).toMatch(reason);
  });

  it('reads addresses for the network of the request', () => {
    const tb1 = 'tb1qvux25709r4uw6rzc8wyl7wwecjdhrx0873q8sh';
    const params = {recipientAddress: tb1, amount: '1500'};
    expect(reviewBitcoinTransfer(params, {chainId: TESTNET}).blocked).toBe(
      false,
    );
    expect(review(params).blocked).toBe(true);
  });
});
