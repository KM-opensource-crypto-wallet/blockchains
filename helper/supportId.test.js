/**
 * The Support ID is worked out one way from the install id.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/supportId.test.js
 */
import {supportIdOf} from 'dok-wallet-blockchain-networks/helper/supportId';

describe('supportIdOf', () => {
  it('gives the same 32-character id for the same install, and another for another', () => {
    const first = supportIdOf('3f1c2a8e-1111-4222-8333-944455556666');
    expect(first).toMatch(/^[0-9a-f]{32}$/);
    expect(supportIdOf('3f1c2a8e-1111-4222-8333-944455556666')).toBe(first);
    expect(supportIdOf('another-install')).not.toBe(first);
  });

  it('never contains the install id', () => {
    const install = 'abcdef0123456789abcdef0123456789';
    expect(supportIdOf(install)).not.toContain(install.slice(0, 8));
  });

  it('is empty without an install id', () => {
    expect(supportIdOf(undefined)).toBe('');
    expect(supportIdOf('')).toBe('');
    expect(supportIdOf(null)).toBe('');
  });
});
