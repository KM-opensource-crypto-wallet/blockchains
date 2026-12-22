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
    const entry = {hash: 'H'};
    expect(cache.keep('k', entry)).toBe(entry);
    expect(cache.get('k')).toBe(entry);
    expect(cache.size).toBe(1);
    cache.delete('k', entry);
    expect(cache.get('k')).toBeUndefined();
    expect(cache.size).toBe(0);
  });

  it('keeps the first signed copy when a second one comes for the same payment', () => {
    const cache = createSignedSendCache();
    const first = {hash: 'H1'};
    cache.keep('k', first);
    expect(cache.keep('k', {hash: 'H2'})).toBe(first);
    expect(cache.get('k')).toBe(first);
  });

  it('removes only the copy it is given, never a newer one', () => {
    const cache = createSignedSendCache();
    const older = {hash: 'H1'};
    const newer = {hash: 'H2'};
    cache.keep('k', older);
    cache.delete('k', older);
    cache.keep('k', newer);
    cache.delete('k', older);
    cache.delete('k', undefined);
    expect(cache.get('k')).toBe(newer);
  });

  // Any of them may still land: a forgotten one would be signed again.
  it('forgets none, however many payments wait for an answer', () => {
    const cache = createSignedSendCache();
    for (let i = 0; i < 50; i += 1) {
      cache.keep(`payment ${i}`, i);
    }
    expect(cache.size).toBe(50);
    expect(cache.get('payment 0')).toBe(0);
  });
});
