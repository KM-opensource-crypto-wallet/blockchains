/**
 * XRP destination tag: a whole number 0..4294967295, or it is not a tag.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/xrpTag.test.js
 */
import {
  parseXrpDestinationTag,
  XRP_TAG_MAX,
} from 'dok-wallet-blockchain-networks/helper/xrpTag';

describe('parseXrpDestinationTag', () => {
  it('reads an empty field as "no tag"', () => {
    for (const memo of [undefined, null, '', '   ']) {
      expect(parseXrpDestinationTag(memo)).toBeNull();
    }
  });

  it('reads whole numbers, the tag 0 included', () => {
    expect(parseXrpDestinationTag('0')).toBe(0);
    expect(parseXrpDestinationTag(0)).toBe(0);
    expect(parseXrpDestinationTag(' 12345 ')).toBe(12345);
    expect(parseXrpDestinationTag(String(XRP_TAG_MAX))).toBe(XRP_TAG_MAX);
    expect(parseXrpDestinationTag('007')).toBe(7);
  });

  it('reads anything else as "not a tag"', () => {
    for (const memo of [
      '1e3',
      '0x1F',
      '-1',
      '1.5',
      '12 34',
      'invoice 42',
      String(XRP_TAG_MAX + 1),
      '99999999999',
      {},
      [1],
    ]) {
      expect(parseXrpDestinationTag(memo)).toBeUndefined();
    }
  });
});
