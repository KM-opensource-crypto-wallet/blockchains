/**
 * Storage for a signed send that ended without a clear answer.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/signedSendCache.test.js
 */
import {createSignedSendCache} from 'dok-wallet-blockchain-networks/helper/signedSendCache';

describe('createSignedSendCache', () => {
  it('gives the same key for the same payment and another for any difference', () => {
    const cache = createSignedSendCache();
    const key = cache.keyOf(['rFrom', 'rTo', '1.5', 7]);
    expect(cache.keyOf(['rFrom', 'rTo', 1.5, '7'])).toBe(key);
    expect(cache.keyOf(['rFrom', 'rTo', '1.5', null])).not.toBe(key);
    expect(cache.keyOf(['rFrom', 'rTo', '1.50', 7])).not.toBe(key);
    expect(cache.keyOf(['rFrom', 'rOther', '1.5', 7])).not.toBe(key);
    // "no tag" is one thing however it is written; the tag 0 is another.
    expect(cache.keyOf(['a', undefined])).toBe(cache.keyOf(['a', null]));
    expect(cache.keyOf(['a', 0])).not.toBe(cache.keyOf(['a', null]));
  });

  it('stores, returns and removes entries', () => {
    const cache = createSignedSendCache();
    cache.set('k', {hash: 'H'});
    expect(cache.get('k')).toEqual({hash: 'H'});
    expect(cache.size).toBe(1);
    cache.delete('k');
    expect(cache.get('k')).toBeUndefined();
    expect(cache.size).toBe(0);
  });

  it('drops the oldest entry past its limit', () => {
    const cache = createSignedSendCache(2);
    cache.set('a', 1);
    cache.set('b', 2);
    cache.set('a', 3); // refreshed, so "b" is now the oldest
    cache.set('c', 4);
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBe(3);
    expect(cache.get('c')).toBe(4);
  });
});
