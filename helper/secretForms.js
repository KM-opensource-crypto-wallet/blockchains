/*
 * How private keys, recovery phrases and addresses look, for the places that
 * must never let one out: the filter of the error reports
 * (services/logger/scrub.js in both apps) and the support chat of the web
 * wallet. One list, so a network added here is covered in all of them.
 * The backend has its own copy of the key forms for its support chat
 * (utils/supportChat/secretDetector.js).
 *
 * Stands alone: the web wallet loads it before anything else.
 */
import englishWords from 'bip39/src/wordlists/english.json';

const B58 = '[1-9A-HJ-NP-Za-km-z]';
const HEX = '[0-9a-fA-F]';
const BECH32 = '[02-9ac-hj-np-z]';
const BECH32_ANY_CASE = '[02-9ac-hj-np-zAC-HJ-NP-Z]';
const XRP = '[rpshnaf39wBUDNEGHJKLM4PQRST7VWXYZ2bcdeCg65jkm8oFqi1tuvAxyz]';

// WIF: Bitcoin and Zcash (5, K, L), testnet (9, c), Dogecoin (Q) and Litecoin
// (T); uncompressed Dogecoin and Litecoin keys start with 6.
export const WIF_FORM = `[5KL9cQT6]${B58}{50,51}`;
// Extended private keys: BIP-32 and SLIP-132, Dogecoin and Litecoin.
export const XPRV_FORM = `(?:[xyztuvYZUV]prv|dgpv|Ltpv)${B58}{100,112}`;
// Every other key that nothing else looks like.
export const KEY_FORM = [
  // Stellar secret seed.
  'S[A-Z2-7]{55}',
  // XRP family seed, secp256k1 and Ed25519.
  `s(?:Ed)?${XRP}{28}`,
  // Tezos: ed25519 seed (54 characters) or full key (98), secp256k1, P-256.
  `(?:edsk|spsk|p2sk)${B58}{50}`,
  `edsk${B58}{94}`,
  // Written with their own prefix: Aptos (AIP-80), Sui, Cardano.
  `(?:ed25519|secp256k1)-priv-0x${HEX}{64}`,
  `suiprivkey1${BECH32}{50,}`,
  `(?:ed25519e?_sk|ed25519_bip32_sk|acct_xsk|root_xsk|xprv)1${BECH32}{50,}`,
  // DER (Hedera): ed25519 and secp256k1.
  `(?:302[eE]020100300506032[bB]657004220420|3030020100300706052[bB]8104000[aA]04220420)${HEX}{64}`,
  // Bytes written as a list of numbers, also as JSON of a Uint8Array.
  '(?:\\d{1,3}\\s*,\\s*){31,}\\d{1,3}',
  '(?:\\\\{0,31}"\\d{1,2}\\\\{0,31}"\\s*:\\s*\\d{1,3}\\s*,\\s*){31,}\\\\{0,31}"\\d{1,2}\\\\{0,31}"\\s*:\\s*\\d{1,3}',
].join('|');
// A hex key that is damaged or written in pieces.
export const DAMAGED_HEX_FORM = [
  // Mistyped. An address is shorter.
  `0[xX](?=${HEX}*[g-zG-Z])[0-9A-Za-z]{44,}`,
  // With spaces, colons or line breaks in it. A first piece as long as an
  // address is one.
  `(?:0[xX])?(?=[\\d\\s:]{0,130}[a-fA-F])(?=${HEX}{2,39}[\\s:])${HEX}(?:[\\s:]{0,2}${HEX}){61,}`,
].join('|');
// Keys that look like a hash as well: 32 or 64 bytes as hex, with the 00 / ED
// in front that XRP adds, or as base64 (THORChain).
export const HASH_LIKE_KEY_FORM = [
  DAMAGED_HEX_FORM,
  `(?:0[xX])?(?:00|[eE][dD])?${HEX}{64}(?:${HEX}{64})?`,
  '[A-Za-z0-9+/]{43}=',
  '[A-Za-z0-9+/]{86}==',
].join('|');

// Public, but an address links a person to their funds.
export const ADDRESS_FORM = [
  // Hex: EVM with and without 0x, Tron (41…).
  `(?:0[xX])?${HEX}{40,63}`,
  // Bech32: Bitcoin, Litecoin, Cosmos, THORChain, Cardano, Lightning, …
  `[a-zA-Z][a-zA-Z0-9_]{0,30}1${BECH32_ANY_CASE}{38,}`,
  // Bitcoin Cash.
  `[qpQP]${BECH32_ANY_CASE}{41}`,
  // Base58: Bitcoin, Dogecoin, Zcash, Tron, XRP, Solana, Polkadot, Tezos, …
  // A word of a program has no digit, or an l, I, O or 0.
  `(?=${B58}*[1-9])(?=${B58}*[A-Z])(?=${B58}*[a-z])${B58}{25,}`,
  // Stellar accounts and contracts, Filecoin.
  '[GCM][A-Z2-7]{55,68}',
  '[ft](?:410f|[0-4])[a-z2-7]{38,}',
  // The id of a Filecoin message.
  'bafy[a-z2-7]{50,}',
  // TON, in both spellings.
  '[EUk0]Q[A-Za-z0-9_+/-]{46}',
  // Hedera; a version such as 0.0.41 is shorter.
  '0\\.0\\.\\d{4,}(?:-[a-z]{5})?',
].join('|');

// A letter or digit beside it means that it is part of something longer. A
// URL-encoded character (`%22`) or a JSON escape (`\n`) before it does not.
const bounded = (form, flags) =>
  new RegExp(
    `(^|[^0-9A-Za-z]|%[0-9a-fA-F]{2}|\\\\[nrt])(${form})(?![0-9A-Za-z])`,
    flags,
  );

/** Whether a text holds something of this form. */
export const createFormTest = form => {
  const pattern = bounded(form);
  return text => pattern.test(text);
};

/** Everything of this form in a text: [{index, value}]. */
export const createFormSearch = form => {
  const pattern = bounded(form, 'g');
  return text =>
    [...text.matchAll(pattern)].map(match => ({
      index: match.index + match[1].length,
      value: match[2],
    }));
};

/**
 * Puts `replacement` in the place of everything of this form, except of what
 * stands right behind the text `keepAfter`.
 */
export const createFormFilter = (form, replacement, keepAfter) => {
  const pattern = bounded(form, 'g');
  return text =>
    text.replace(pattern, (found, before, value, index) =>
      keepAfter && text.slice(0, index + before.length).endsWith(keepAfter)
        ? found
        : `${before}${replacement}`,
    );
};

export const PHRASE_WORDS = new Set(englishWords);
const PHRASE_WINDOW = 12;
const MIN_PHRASE_WORDS = 11;
// Between two words: a space, a number and a dot, quotes, a comma, …
const MAX_GAP = 12;
// The same for the values of a list like [{"word":"…","id":1}, …], also in JSON
// inside JSON: there the other fields lie between, and a field name is no word.
const MAX_GAP_IN_LIST = 60;
const FIELD_NAME_END = /^\w{0,8}\\{0,15}["']\s{0,3}:/;
// `true` and `false` are words of a phrase too. Only as the value of a field,
// `"ok":true,`, they are none; "12: true" is a word with its number.
const FLAG = /^(?:true|false)$/;
const FLAG_START = /["'a-z_]\s{0,3}:\s{0,3}$/i;
const FLAG_END = /^\s{0,3}[,}\]]/;
// Many lists say "success" or "token" in every entry. A phrase hardly ever has
// fewer different words than this.
const MIN_DIFFERENT_WORDS = 8;

const hideRuns = (text, replacement, isInList) => {
  const maxGap = isInList ? MAX_GAP_IN_LIST : MAX_GAP;
  const isFound = hits =>
    hits.length >= MIN_PHRASE_WORDS &&
    (!isInList ||
      new Set(hits.map(({value}) => value)).size >= MIN_DIFFERENT_WORDS);
  const pattern = /[a-zA-Z]{3,}/g;
  let recent = [];
  let lastEnd = 0;
  let found = null;
  let out = '';
  let done = 0;
  const close = () => {
    if (found) {
      out += text.slice(done, found.start) + replacement;
      done = found.end;
      found = null;
    }
  };
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const end = match.index + match[0].length;
    if (isInList && FIELD_NAME_END.test(text.slice(end, end + 30))) {
      continue;
    }
    const value = match[0].toLowerCase();
    const word = {
      start: match.index,
      end,
      value,
      isHit: PHRASE_WORDS.has(value),
    };
    if (word.start - lastEnd > maxGap) {
      recent = [];
    }
    lastEnd = end;
    if (
      isInList &&
      FLAG.test(value) &&
      FLAG_START.test(text.slice(Math.max(0, match.index - 8), match.index)) &&
      FLAG_END.test(text.slice(end, end + 5))
    ) {
      continue;
    }
    recent.push(word);
    if (recent.length > PHRASE_WINDOW) {
      recent.shift();
    }
    const hits = recent.filter(({isHit}) => isHit);
    if (isFound(hits)) {
      const [{start}] = hits;
      if (found && start > found.end) {
        close();
      }
      found = {
        start: found ? found.start : start,
        end: hits[hits.length - 1].end,
      };
    }
  }
  close();
  return out + text.slice(done);
};

/**
 * Puts `replacement` in the place of a recovery phrase, however its words are
 * written: with capitals, numbers, quotes, commas, line breaks or as the values
 * of a list in JSON. 11 of 12 words in a row are enough, so a mistyped word does
 * not hide it.
 */
export const hidePhrases = (text, replacement) =>
  hideRuns(hideRuns(text, replacement, true), replacement, false);

/** Whether the words of a list are a phrase. */
export const isPhrase = words => {
  const text = words.join(' ');
  return hideRuns(text, '', true) !== text;
};
