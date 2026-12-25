/*
 * The fields of a payment link or code (`?address=..&amount=..&memo=..`).
 *
 * A link can name a field twice. Which one counts then depends on who reads
 * it, so the link does not say clearly what to pay. Such a link is refused,
 * the same way in both apps; the same value twice is harmless.
 */

const PAYMENT_FIELDS = new Set([
  'address',
  'amount',
  'memo',
  'dt',
  'tag',
  'currency',
  'spl-token',
]);

// Names for the same thing: a code's memo is the first of these it has.
const MEMO_FIELDS = ['memo', 'dt', 'tag'];

/** The memo or tag of a link: the first of its names that has a value. */
export const readMemoField = readField =>
  MEMO_FIELDS.map(name => readField(name)).find(value => value?.trim());

export const PAYMENT_LINK_CONFLICT_TOAST = {
  type: 'errorToast',
  title: 'Payment link not used',
  message:
    'The link or code names an address, amount or memo twice with different values. Ask the sender for a new one.',
};

const decode = text => {
  try {
    return decodeURIComponent(text);
  } catch (e) {
    return text;
  }
};

// A browser reads a plain + as a space.
const decodeLikeBrowser = text => decode(text.replace(/\+/g, ' '));

const hasConflict = (text, readValue) => {
  const seen = new Map();
  for (const pair of text.slice(text.indexOf('?') + 1).split('&')) {
    const [rawName, ...rest] = pair.split('=');
    const name = decode(rawName).trim().toLowerCase();
    if (!PAYMENT_FIELDS.has(name)) {
      continue;
    }
    const value = readValue(rest.join('='));
    if (seen.has(name) && seen.get(name) !== value) {
      return true;
    }
    seen.set(name, value);
  }
  const memos = MEMO_FIELDS.map(name => seen.get(name)?.trim()).filter(Boolean);
  return new Set(memos).size > 1;
};

/**
 * Whether a link, a code or a query string gives a payment field two
 * different values, for a memo also under two of its names. Read both ways:
 * the phone keeps a plain +, the web app reads it as a space.
 */
export const hasConflictingPaymentFields = link => {
  const text = String(link ?? '');
  return hasConflict(text, decode) || hasConflict(text, decodeLikeBrowser);
};
