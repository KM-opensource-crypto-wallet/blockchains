/*
 * The XRP Ledger destination tag: a whole number from 0 to 4294967295 that
 * tells the receiver (usually an exchange) whose deposit a payment is. A tag
 * that is left out or changed sends the funds to the right address for the
 * wrong customer, so a value that is not a tag is refused, never dropped.
 */
export const XRP_TAG_MAX = 4294967295;
export const XRP_TAG_ERROR =
  'The destination tag must be a whole number from 0 to 4294967295.';

/**
 * The tag a memo field holds: null when the field is empty, the number when
 * it is a valid tag (0 included), undefined when it is anything else.
 */
export const parseXrpDestinationTag = memo => {
  if (memo === undefined || memo === null) {
    return null;
  }
  if (typeof memo === 'number') {
    return Number.isInteger(memo) && memo >= 0 && memo <= XRP_TAG_MAX
      ? memo
      : undefined;
  }
  // Only text is read: a list or an object is not turned into text here.
  if (typeof memo !== 'string') {
    return undefined;
  }
  const text = memo.trim();
  if (text === '') {
    return null;
  }
  if (!/^\d{1,10}$/.test(text)) {
    return undefined;
  }
  const tag = Number(text);
  return tag <= XRP_TAG_MAX ? tag : undefined;
};
