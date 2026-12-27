/*
 * Takes amounts out of a text before it goes into an error report. Our own
 * messages name what the user has or can send; the screen shows them as they
 * are, a report needs only the reason. Used by the report filter of both apps
 * (`services/logger/scrub.js`), so it holds for every way into a report.
 *
 * No lookbehind (older Safari cannot read it) and every repeat has a limit, so
 * a long text cannot make it slow.
 */

const NUMBER =
  '\\d{1,60}(?:,\\d{3}){0,20}(?:\\.\\d{1,60})?(?:e[+-]?\\d{1,3})?(?![\\w:])';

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

export const hideAmounts = text =>
  [BEFORE_COIN_RE, AFTER_WORDS_RE, ONLY_OF_RE].reduce(
    (out, pattern) => out.replace(pattern, '$1[AMOUNT]'),
    text,
  );
