/*
 * Review of a WalletConnect personal_sign / eth_sign message (pure, never
 * throws). EVMChain.personalSign signs the EIP-191 prefixed bytes of the
 * message: a hex string as raw bytes, anything else as UTF-8. A message of
 * exactly 32 bytes has the shape of a hash, which the user cannot read and
 * which a contract may accept as approval of something else.
 */
import {getBytes, isHexString, toUtf8Bytes, toUtf8String} from 'ethers';

export const EVM_MESSAGE_SIGN_METHODS = ['personal_sign', 'eth_sign'];

const DIGEST_LENGTH = 32;

// Only a string is a message: a list or an object is never turned into text
// here, because the signer would not sign that text.
export const getPersonalSignBytes = message => {
  if (typeof message !== 'string') {
    throw new TypeError('The message to sign must be text');
  }
  return isHexString(message) ? getBytes(message) : toUtf8Bytes(message);
};

// Invisible formatting characters that hide or reorder what the user reads:
// soft hyphen, Arabic letter mark, Mongolian vowel separator, zero-width
// space, LRM/RLM, bidi embeddings/overrides/isolates, word joiner and
// invisible operators, BOM and tag characters; and letters or marks that are
// drawn as nothing: combining grapheme joiner, Hangul fillers, Khmer inherent
// vowels, Mongolian variation selectors, line and paragraph separators, blank
// Braille, interlinear annotation, shorthand and musical formatting, and the
// supplementary variation selectors. Those that a normal text can need are
// looked at with the character before them (isMisplacedJoiner).
const INVISIBLE_RANGES = [
  [0xad, 0xad],
  [0x34f, 0x34f],
  [0x61c, 0x61c],
  [0x115f, 0x1160],
  [0x17b4, 0x17b5],
  [0x180b, 0x180f],
  [0x200b, 0x200b],
  [0x200e, 0x200f],
  [0x2028, 0x202e],
  [0x2060, 0x206f],
  [0x2800, 0x2800],
  [0x3164, 0x3164],
  [0xfe00, 0xfe0d],
  [0xfeff, 0xfeff],
  [0xffa0, 0xffa0],
  [0xfff0, 0xfffb],
  [0x1bca0, 0x1bca3],
  [0x1d173, 0x1d17a],
  [0xe0000, 0xe0fff],
];
const isInvisibleFormat = code =>
  INVISIBLE_RANGES.some(([from, to]) => code >= from && code <= to);

const ZWNJ = 0x200c;
const ZWJ = 0x200d;
const TEXT_STYLE = 0xfe0e;
const EMOJI_STYLE = 0xfe0f;

// The text without the characters that are drawn as nothing.
export const removeInvisibleCharacters = text =>
  [...text]
    .filter(character => {
      const code = character.codePointAt(0);
      return (
        !isInvisibleFormat(code) &&
        ![ZWNJ, ZWJ, TEXT_STYLE, EMOJI_STYLE].includes(code)
      );
    })
    .join('');

const KEYCAP = 0x20e3;

// Characters that have a text and an emoji form (no \p{Emoji}: not every
// engine knows it, and it counts the plain digits as emoji).
const isEmojiBase = code =>
  [0xa9, 0xae, 0x203c, 0x2049, 0x2122, 0x2139, 0x3030, 0x303d].includes(code) ||
  code === 0x3297 ||
  code === 0x3299 ||
  (code >= 0x2190 && code <= 0x2bff && code !== 0x2800) ||
  (code >= 0x1f000 && code <= 0x1faff);

// The style selectors belong to an emoji (or a keycap such as 1️⃣), and the
// joiners to an emoji sequence or to a script whose letters they shape
// (Arabic, the Indic scripts). Behind a Latin, Greek or Cyrillic letter, a
// digit or a space they show nothing and make two texts look the same.
const isMisplacedJoiner = (code, before, after) => {
  if (code === TEXT_STYLE || code === EMOJI_STYLE) {
    const isKeycap =
      after === KEYCAP &&
      ((before >= 0x30 && before <= 0x39) ||
        before === 0x23 ||
        before === 0x2a);
    return !isKeycap && !isEmojiBase(before);
  }
  if (code === ZWNJ || code === ZWJ) {
    const isShapedScript =
      (before >= 0x600 && before <= 0x109f) ||
      (before >= 0x1780 && before <= 0x18af) ||
      (before >= 0xa800 && before <= 0xabff) ||
      (before >= 0xfb50 && before <= 0xfdff) ||
      (before >= 0xfe70 && before <= 0xfefc) ||
      (before >= 0x10a00 && before <= 0x11fff);
    return !isShapedScript && !isEmojiBase(before) && before !== EMOJI_STYLE;
  }
  return false;
};

// Tabs and line breaks are fine; other C0/C1 control characters and invisible
// formatting characters are not readable text.
const isShown = (code, index, codes) => {
  const isControl =
    (code < 0x20 && code !== 0x0a && code !== 0x0d && code !== 0x09) ||
    (code >= 0x7f && code <= 0x9f);
  return (
    !isControl &&
    !isInvisibleFormat(code) &&
    !isMisplacedJoiner(code, codes[index - 1], codes[index + 1])
  );
};
const codesOf = text => Array.from(text, char => char.codePointAt(0));

export const isPrintable = text =>
  codesOf(text).every((code, index, codes) => isShown(code, index, codes));

/** `text` with a mark such as [U+202E] for every character nobody can see. */
export const markHiddenCharacters = text =>
  typeof text !== 'string' || isPrintable(text)
    ? text
    : codesOf(text)
        .map((code, index, codes) =>
          isShown(code, index, codes)
            ? String.fromCodePoint(code)
            : `[U+${code.toString(16).toUpperCase().padStart(4, '0')}]`,
        )
        .join('');

// Only a code (a hash or longer, in hex): nobody can tell what it stands for.
const BARE_CODE = /^\s*(?:0x)?[0-9a-f]{64,}\s*$/i;

/** Whether the user can read what `text` says. */
export const isReadableText = text =>
  isPrintable(text) && !BARE_CODE.test(text);

// {digestSized, readable}: digestSized when exactly 32 bytes are signed,
// readable when those bytes are UTF-8 text the user can read.
export const reviewEvmSignMessage = message => {
  let bytes;
  try {
    bytes = getPersonalSignBytes(message);
  } catch (e) {
    return {digestSized: false, readable: false};
  }
  let readable = false;
  try {
    readable = isReadableText(toUtf8String(bytes));
  } catch (e) {
    readable = false;
  }
  return {digestSized: bytes.length === DIGEST_LENGTH, readable};
};
