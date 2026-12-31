import {keys, phrases, addresses} from './__fixtures__/secretForms.json';
import {
  ADDRESS_FORM,
  HASH_LIKE_KEY_FORM,
  KEY_FORM,
  WIF_FORM,
  XPRV_FORM,
  createFormFilter,
  createFormTest,
  hidePhrases,
  isPhrase,
} from './secretForms';

// Made-up keys, in the forms in which wallets and libraries write them.
const isKey = createFormTest([WIF_FORM, XPRV_FORM, KEY_FORM].join('|'));
const isHashLikeKey = createFormTest(HASH_LIKE_KEY_FORM);
const hasAddress = createFormTest(ADDRESS_FORM);
// 64 bytes of base58 are a Solana key or a transaction: told apart elsewhere.
const isBase58Of64Bytes = text => /^[1-9A-HJ-NP-Za-km-z]{85,88}$/.test(text);

describe('keys', () => {
  it.each(keys)('$name', ({text}) => {
    expect(isKey(text) || isHashLikeKey(text) || isBase58Of64Bytes(text)).toBe(
      true,
    );
  });

  it.each(addresses.filter(({name}) => name !== 'TON, raw'))(
    'an address is none: $name',
    ({text}) => {
      expect(isKey(text) || isHashLikeKey(text)).toBe(false);
    },
  );

  it.each([
    ['in a URL', '/key%2F'],
    ['after a JSON escape', 'failed\\n'],
    ['after an underscore', 'key_'],
  ])('are found %s', (_, before) => {
    expect(isKey(`${before}${keys[0].text}_`)).toBe(true);
  });

  // Things with the letters of a key that are none.
  it.each([
    ['two addresses', `${'c3a1'.repeat(10)} ${'c3a1'.repeat(10)}`],
    ['an address and an amount', `0x${'c3a1'.repeat(10)} 1000000 1766000000`],
    ['a word right behind an address', `0x${'c3a1'.repeat(10)}Z`],
    ['many numbers', '1766000000 '.repeat(12)],
    ['an id with dashes', '3f2b8c1e-7a4d-4e9b-9c2f-1d5e6a7b8c9d '.repeat(3)],
    ['a server address', '2001:0db8:85a3:0000:0000:8a2e:0370:7334'],
    ['a time', '2026-12-31 10:20:30.123 ab 10:20:31.456 cd'],
  ])('are not found in %s', (_, text) => {
    expect(isKey(text) || isHashLikeKey(text)).toBe(false);
  });

  it('are searched in a long text without a delay', () => {
    const started = Date.now();
    ['12 '.repeat(40000), 'ab '.repeat(40000), '0x'.repeat(60000)].forEach(
      isHashLikeKey,
    );
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('are not found inside of something longer', () => {
    expect(isKey(`A${keys[0].text}`)).toBe(false);
  });
});

describe('addresses', () => {
  it.each(addresses.filter(({name}) => name !== 'TON, raw'))(
    '$name',
    ({text}) => {
      expect(hasAddress(`to ${text}, amount 5`)).toBe(true);
    },
  );

  it.each([
    'calculateEstimateFeeForPendingTransaction',
    'TypeError: undefined is not an object (evaluating "a.b.c")',
    'chunk 4bd1b696-f785427dddbba9fb.js',
    'version 0.0.41 on iPhone18,4',
    '0123456789abcdef0123456789abcdef',
    '0xa9059cbb',
    'binance_smart_chain',
  ])('"%s" is none', text => {
    expect(hasAddress(text)).toBe(false);
  });
});

it('replaces every one of several, and keeps the text around them', () => {
  const hide = createFormFilter(ADDRESS_FORM, '[A]');
  const [one, two] = addresses.map(({text}) => text);
  expect(hide(`${one},${two} (${one})`)).toBe('[A],[A] ([A])');
});

it('keeps what stands behind the text to keep', () => {
  const [{text: address}] = addresses.filter(({name}) => name === 'Solana');
  const hide = createFormFilter(ADDRESS_FORM, '[A]', 'Program ');
  expect(hide(`Program ${address} failed for ${address}`)).toBe(
    `Program ${address} failed for [A]`,
  );
  expect(hide(address)).toBe('[A]');
});

describe('phrases', () => {
  it.each(phrases)('written with $name', ({text}) => {
    const out = hidePhrases(`<< ${text} >>`, '[P]');
    expect(out).toMatch(/^<< .{0,20}\[P\].{0,60} >>$/s);
  });

  it.each([
    ['a list', w => w.map(word => ({word}))],
    ['a list with numbers', w => w.map((word, id) => ({word, id}))],
    ['named fields', w => Object.fromEntries(w.map((v, i) => [`word${i}`, v]))],
    ['another field name', w => w.map((v, i) => ({position: i + 1, value: v}))],
    ['the field names', w => Object.fromEntries(w.map((v, i) => [v, i]))],
  ])('hides one in JSON: %s', (_, shape) => {
    const words = phrases[0].text.split(' ');
    const json = JSON.stringify(shape(words));
    [json, JSON.stringify(json), JSON.stringify({a: json})].forEach(text => {
      const out = hidePhrases(text, '[P]');
      expect(words.filter(word => out.includes(`"${word}`))).toEqual([]);
      expect(out).toContain('[P]');
    });
  });

  // "true" and "false" are words of a phrase too.
  it.each([
    ['a list', w => w.join(', ')],
    ['wide gaps', w => w.join(`,${' '.repeat(20)}`)],
    ['numbers', w => w.map((word, i) => `${i + 1}: ${word}`).join(',\n')],
    ['a list without quotes', w => `[${w.join(',')}]`],
  ])('hides one with "true" and "false" in it: %s', (_, write) => {
    const words = 'true false abandon ability able about above absent absorb';
    const phrase = `${words} abstract absurd abuse`.split(' ');
    const out = hidePhrases(write(phrase), '[P]');
    expect(phrase.filter(word => out.includes(word))).toEqual([]);
    expect(isPhrase(phrase.map(word => `${word},`))).toBe(true);
  });

  it('hides two of them', () => {
    const {text} = phrases[0];
    expect(
      hidePhrases(`${text} | and the wallet has the | ${text}`, '[P]'),
    ).toBe('[P] | and the wallet has the | [P]');
  });

  it.each([
    'Please check the network and try again: the server did not answer in time',
    '{"type":"coin","name":"Bitcoin","status":"error","reason":"timeout"}',
    'abandon ability able about above absent absorb abstract absurd abuse',
    JSON.stringify(Array(12).fill({status: 'success', type: 'coin', ok: true})),
    '{ ability: true, able: false, about: true, above: true, absent: false }',
  ])('leaves "%s" alone', text => {
    expect(hidePhrases(text, '[P]')).toBe(text);
  });

  it('is fast on a long text', () => {
    const started = Date.now();
    hidePhrases('abandon the '.repeat(50000), '[P]');
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
