/**
 * Readability of non-EVM WalletConnect sign-message requests, so the review
 * screen can show the same "unreadable code" warning + acknowledgement as
 * for personal_sign.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/signMessageReview.test.js
 */
import {Buffer} from 'buffer';
import bs58 from 'bs58';
import {
  decodeTezosSignMessage,
  readSignMessageText,
  reviewNonEvmSignMessage,
} from 'dok-wallet-blockchain-networks/helper/signMessageReview';

const hex = text => Buffer.from(text).toString('hex');
const micheline = text =>
  '0501' + Buffer.from(text).length.toString(16).padStart(8, '0') + hex(text);
const BINARY = Buffer.from([0x01, 0x00, 0xff, 0x13, 0x80, 0x02]);

describe('reviewNonEvmSignMessage', () => {
  it('returns null for methods it does not review', () => {
    expect(reviewNonEvmSignMessage('ton_signData', [{}])).toBeNull();
    expect(reviewNonEvmSignMessage('toString', 'hi')).toBeNull();
    expect(reviewNonEvmSignMessage('solana_signTransaction', {})).toBeNull();
  });

  it.each([
    ['solana_signMessage', bs58.encode(Buffer.from('Sign in to example.com'))],
    ['polkadot_signMessage', {message: '0x' + hex('<Bytes>hello</Bytes>')}],
    ['polkadot_signMessage', {message: 'plain text'}],
    ['tezos_sign', {payload: micheline('Tezos Signed Message: hi')}],
    ['tezos_sign', [{payload: hex('hello')}]],
    ['aptos_signMessage', {message: 'Welcome to the dApp', nonce: '1'}],
    ['aptos_signMessage', 'Welcome'],
    ['xrpl_signMessage', 'Log in to site'],
  ])('reads %s text as readable', (method, signTypeData) => {
    expect(reviewNonEvmSignMessage(method, signTypeData)).toEqual({
      digestSized: false,
      readable: true,
    });
  });

  it.each([
    ['solana_signMessage', bs58.encode(BINARY)],
    ['solana_signMessage', 'not-base58-0OIl'],
    ['polkadot_signMessage', {message: '0x' + BINARY.toString('hex')}],
    ['tezos_sign', {payload: BINARY.toString('hex')}],
    ['tezos_sign', {payload: undefined}],
    ['aptos_signMessage', {message: 'a‮b', nonce: '1'}],
    ['aptos_signMessage', {message: {x: 1}}],
    ['xrpl_signMessage', 'a\u202Eb'],
    ['xrpl_signMessage', undefined],
    // The nonce is part of the signed text too.
    ['aptos_signMessage', {message: 'Welcome', nonce: 'a\u202Eb'}],
  ])('flags %s binary or hidden content as unreadable', (method, data) => {
    expect(reviewNonEvmSignMessage(method, data)).toEqual({
      digestSized: false,
      readable: false,
    });
  });
});

describe('what the user can read', () => {
  // Each network's params for a message that is signed as `text`.
  const PARAMS = {
    solana_signMessage: text => bs58.encode(Buffer.from(text, 'utf8')),
    tron_signMessage: text => text,
    xrpl_signMessage: text => text,
    stellar_signMessage: text => text,
    hedera_signMessage: text => ({message: text}),
    aptos_signMessage: text => ({message: text}),
    polkadot_signMessage: text => ({message: `0x${hex(text)}`}),
    tezos_sign: text => ({payload: hex(text)}),
    signMessage: text => [{message: text}],
  };

  it.each(Object.keys(PARAMS))('%s', method => {
    const review = text =>
      reviewNonEvmSignMessage(method, PARAMS[method](text)).readable;
    expect(review('Log in to example.org\nNonce: 4711')).toBe(true);
    expect(readSignMessageText(method, PARAMS[method]('Log in'))).toBe(
      'Log in',
    );
    // Hidden, reversed and control characters; a bare code.
    expect(review('Pay \u202e001')).toBe(false);
    expect(review('Log\u200bin')).toBe(false);
    expect(review('Log\u0000in')).toBe(false);
    expect(review('ab'.repeat(32))).toBe(false);
    expect(review(`0x${'AB'.repeat(65)}`)).toBe(false);
    expect(review(`Nonce: ${'ab'.repeat(32)}`)).toBe(true);
    // Not a text at all.
    for (const data of [{}, {a: 1}, [1, 2], 7, null, undefined]) {
      expect(reviewNonEvmSignMessage(method, data).readable).toBe(false);
      expect(readSignMessageText(method, data)).toBeNull();
    }
  });
});

describe('decodeTezosSignMessage', () => {
  it('reads the text of a Micheline-packed string or plain bytes', () => {
    expect(
      decodeTezosSignMessage({payload: micheline('Tezos Signed Message: hi')}),
    ).toBe('Tezos Signed Message: hi');
    expect(decodeTezosSignMessage([{payload: hex('hello')}])).toBe('hello');
    expect(decodeTezosSignMessage('0x' + hex('hello'))).toBe('hello');
  });

  it('gives null for binary or missing payloads', () => {
    expect(
      decodeTezosSignMessage({payload: BINARY.toString('hex')}),
    ).toBeNull();
    expect(decodeTezosSignMessage({payload: undefined})).toBeNull();
    expect(decodeTezosSignMessage({payload: 'zz'})).toBeNull();
  });
});
