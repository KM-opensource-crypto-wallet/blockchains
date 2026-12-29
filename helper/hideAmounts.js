/*
 * Takes amounts out of a text before it goes into an error report. Our own
 * messages name what the user has or can send, and so do the errors of the
 * networks; the screen shows them as they are, a report needs only the reason.
 * Used by the report filter of both apps (`services/logger/scrub.js`), so it
 * holds for every way into a report.
 *
 * No lookbehind (older Safari cannot read it) and every repeat has a limit, so
 * a long text cannot make it slow.
 */

const NUMBER =
  '\\d{1,60}(?:,\\d{3}){0,20}(?:\\.\\d{1,60})?(?:e[+-]?\\d{1,3})?(?![\\w:])';
const NUMBER_OR_HEX = `(?:0x[0-9a-f]{1,64}(?!\\w)|${NUMBER})`;

// "1.2 ETH", "1.2 stETH", "3 1INCH": the next word has two capitals together,
// as the name of a coin has. Not "502 Bad Gateway" or "429 TOO_MANY_REQUESTS".
const BEFORE_COIN_RE = new RegExp(
  `(^|[^\\w.,:])${NUMBER}(?= [A-Za-z0-9$.₮-]{0,20}[A-Z]{2}[A-Za-z0-9$.₮-]{0,20}(?!\\w))`,
  'g',
);

// The words our messages have in front of an amount: for coins with a name in
// small letters, and for texts that do not name the coin.
const AFTER_WORDS_RE = new RegExp(
  `(\\b(?:asks for|instead of|can send|send up to|more than the|of the|balance (?:is|of)|available:|required:) )${NUMBER}`,
  'gi',
);
const ONLY_OF_RE = new RegExp(`(\\bonly )${NUMBER}(?= of )`, 'gi');

// The same for the software of the networks (geth and its relatives, Besu).
const AFTER_NODE_WORDS_RE = new RegExp(
  `(\\b(?:balance|(?:tx|queued|up-front gas) cost|tx bumped|overshot|transfer value) )${NUMBER_OR_HEX}`,
  'gi',
);
// Two amounts in one sentence: geth and reth, reth, revm, Solana, Cosmos. With
// a comma ("have 21000, want 53000") it is gas, which stays.
const NODE_PAIR_RES = [
  '(\\bhave )N( want )N',
  '(\\bcost )N( > balance )N',
  '(\\black of funds \\()N(\\) for max fee \\()N',
  '(\\binsufficient lamports )N(, need )N',
  '(\\bspendable balance )N(uatom is smaller than )N',
].map(text => new RegExp(text.split('N').join('\\d{1,80}'), 'gi'));

// A field of an error that was written down as text: "value": "0x…" (also with
// \" inside another text), value=1.2, "balance":"[BigInt: 5]".
const FIELD_RE = new RegExp(
  `((?:amount|balance|value)\\\\{0,8}"? ?[:=] ?\\\\{0,8}"?(?:\\[BigInt: )?)${NUMBER_OR_HEX}`,
  'gi',
);

export const hideAmounts = text => {
  const out = NODE_PAIR_RES.reduce(
    (part, pattern) => part.replace(pattern, '$1[AMOUNT]$2[AMOUNT]'),
    text,
  );
  return [
    FIELD_RE,
    BEFORE_COIN_RE,
    AFTER_WORDS_RE,
    ONLY_OF_RE,
    AFTER_NODE_WORDS_RE,
  ].reduce((part, pattern) => part.replace(pattern, '$1[AMOUNT]'), out);
};
