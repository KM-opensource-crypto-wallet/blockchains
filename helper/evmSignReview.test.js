import {hexlify, keccak256, toUtf8Bytes} from 'ethers';
import {
  getPersonalSignBytes,
  reviewEvmSignMessage,
  markHiddenCharacters,
} from 'dok-wallet-blockchain-networks/helper/evmSignReview';

const hexOf = text => hexlify(toUtf8Bytes(text));

describe('getPersonalSignBytes', () => {
  it('signs hex strings as raw bytes and anything else as UTF-8', () => {
    expect(getPersonalSignBytes('0x00ff')).toEqual(new Uint8Array([0, 255]));
    expect(getPersonalSignBytes('hi')).toEqual(toUtf8Bytes('hi'));
  });
});

describe('markHiddenCharacters', () => {
  it('names what nobody can see and leaves everything else', () => {
    expect(markHiddenCharacters('pay\u202e 12\u200b34')).toBe(
      'pay[U+202E] 12[U+200B]34',
    );
    for (const text of ['two\nlines', 'سلام می‌کنم', '👨‍👩‍👧 1️⃣', '']) {
      expect(markHiddenCharacters(text)).toBe(text);
    }
    expect(markHiddenCharacters(undefined)).toBeUndefined();
  });
});

describe('reviewEvmSignMessage', () => {
  it('flags a 32-byte hex hash as digest-sized and unreadable', () => {
    expect(reviewEvmSignMessage(keccak256(toUtf8Bytes('anything')))).toEqual({
      digestSized: true,
      readable: false,
    });
  });

  it('treats a hex-encoded sign-in message as readable text', () => {
    expect(
      reviewEvmSignMessage(hexOf('Sign in to example.com\nNonce: 4242')),
    ).toEqual({digestSized: false, readable: true});
  });

  it('measures plain text by its UTF-8 bytes', () => {
    const text = 'a'.repeat(32);
    expect(reviewEvmSignMessage(text)).toEqual({
      digestSized: true,
      readable: true,
    });
  });

  it('treats control characters other than whitespace as unreadable', () => {
    expect(reviewEvmSignMessage('0x0102').readable).toBe(false);
    expect(reviewEvmSignMessage('0x09410a42').readable).toBe(true);
  });

  it('treats invisible formatting and bidi characters as unreadable', () => {
    [
      'Sign in​to example.com', // zero-width space
      'Approve ‮txt.exe', // right-to-left override
      'Pay ⁦100⁩ USDC', // bidi isolate
      'Sign in‏to example.com', // right-to-left mark
      '﻿Sign in', // BOM
      'Sign­in', // soft hyphen
      'Sign in \u{E0041}', // tag character
    ].forEach(text => {
      expect(reviewEvmSignMessage(text).readable).toBe(false);
      expect(reviewEvmSignMessage(hexOf(text)).readable).toBe(false);
    });
  });

  it('treats characters that show nothing where they stand as unreadable', () => {
    [
      'Pay 1\u{FE0F}00 USDC', // emoji style behind a plain digit
      'example\u{FE0F}.com', // ... behind a letter
      'exa\u{200D}mple.com', // zero-width joiner in a Latin word
      'exa\u{200C}mple.com', // zero-width non-joiner in a Latin word
      '\u{200D}Sign in', // ... at the start
      'Sign \u{200C}in', // ... behind a space
      'Sign in \u{3164}', // Hangul filler
      'Sign\u{2800}in', // blank Braille pattern
      'Sign\u{34F}in', // combining grapheme joiner
      'Sign\u{E0100}in', // supplementary variation selector
      'Sign\u{2028}in', // line separator
    ].forEach(text => {
      expect([text, reviewEvmSignMessage(text).readable]).toEqual([
        text,
        false,
      ]);
      expect(reviewEvmSignMessage(hexOf(text)).readable).toBe(false);
    });
  });

  it('keeps emoji with a style, a skin tone or a keycap readable', () => {
    [
      'I \u{2764}\u{FE0F} this', // red heart
      '\u{2714}\u{FE0F} Verified', // check mark
      '\u{A9}\u{FE0F} 2026', // copyright
      'Step 1\u{FE0F}\u{20E3}', // keycap
      '\u{1F3F3}\u{FE0F}\u{200D}\u{1F308}', // rainbow flag
      '\u{1F9D1}\u{1F3FD}\u{200D}\u{1F4BB}', // technologist, skin tone
      '\u{1F1EC}\u{1F1E7}', // country flag
      '\u{915}\u{94D}\u{200D}\u{937}', // Devanagari with a joiner
    ].forEach(text => {
      expect([text, reviewEvmSignMessage(text).readable]).toEqual([text, true]);
    });
  });

  it('keeps non-ASCII text, emoji ZWJ sequences and ZWNJ readable', () => {
    [
      'Connexion à example.com',
      '登录 example.com',
      'Hi 👨‍👩‍👧',
      'می‌خواهم',
    ].forEach(text => {
      expect(reviewEvmSignMessage(text).readable).toBe(true);
    });
  });

  it('never throws on malformed hex', () => {
    expect(reviewEvmSignMessage('0xabc')).toEqual({
      digestSized: false,
      readable: false,
    });
  });
});
