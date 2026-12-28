/**
 * Sign-in texts (EIP-4361, CAIP-122): the site in the text must be the one
 * that asks, on every network.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/signInReview.test.js
 */
import {Buffer} from 'buffer';
import bs58 from 'bs58';
import {reviewSignInText} from 'dok-wallet-blockchain-networks/helper/signInReview';

const siteText = (domain, uri = `https://${domain}`, network = 'Ethereum') =>
  [
    `${domain} wants you to sign in with your ${network} account:`,
    '0x2222222222222222222222222222222222222222',
    '',
    'Welcome',
    '',
    ...(uri ? [`URI: ${uri}`] : []),
    'Version: 1',
    'Nonce: 8f3k2j4h',
  ].join('\n');
// Confirmed by WalletConnect Verify.
const verified = origin => ({
  verified: {origin, validation: 'VALID', verifyUrl: ''},
});
const review = (text, {method = 'personal_sign', ...request} = {}) =>
  reviewSignInText({
    method,
    signTypeData: text,
    peerUrl: 'https://app.uniswap.org',
    ...request,
  });

describe('reviewSignInText', () => {
  it('has nothing to say about another text', () => {
    for (const text of ['Hello', '', undefined, null, 7, '0xzz', '0xff']) {
      expect(review(text)).toBeNull();
    }
    expect(review(siteText('app.uniswap.org'), {method: 'nope'})).toBeNull();
  });

  it('names the site, without a warning when Verify confirmed it', () => {
    expect(
      review(siteText('app.uniswap.org'), {
        verifyContext: verified('https://app.uniswap.org'),
      }),
    ).toEqual({
      level: 'none',
      reasons: [],
      rows: [{label: 'Signs you in at', value: 'app.uniswap.org'}],
    });
  });

  it('warns when nobody confirmed the site that asks', () => {
    const result = review(siteText('app.uniswap.org'));
    expect(result.level).toBe('warn');
    expect(result.reasons[0]).toMatch(/could not confirm/);
  });

  it.each([
    ['another site', siteText('opensea.io')],
    ['a name that only starts the same', siteText('app.uniswap.org.evil.io')],
    ['a name that only ends the same', siteText('notapp.uniswap.org.io')],
    ['a user name in front', siteText('app.uniswap.org@opensea.io')],
  ])('is danger for %s', (_, text) => {
    for (const verifyContext of [
      undefined,
      verified('https://app.uniswap.org'),
    ]) {
      const result = review(text, {verifyContext});
      expect(result.level).toBe('danger');
      expect(result.reasons[0]).toMatch(/can open your account/);
    }
  });

  it("goes by the site Verify saw, not by the site's own word", () => {
    const result = review(siteText('app.uniswap.org'), {
      verifyContext: {
        verified: {origin: 'https://evil.io', validation: 'INVALID'},
      },
    });
    expect(result.level).toBe('danger');
    expect(result.reasons[0]).toMatch(/request comes from evil\.io/);
  });

  it('is danger when the wallet cannot tell who asks', () => {
    expect(review(siteText('opensea.io'), {peerUrl: undefined}).level).toBe(
      'danger',
    );
  });

  it('is a warning for a subdomain of the same site', () => {
    const result = review(siteText('login.app.uniswap.org'), {
      verifyContext: verified('https://app.uniswap.org'),
    });
    expect(result.level).toBe('warn');
    expect(result.reasons[0]).toMatch(/same site/);
  });

  it('is a warning for an address line on another host', () => {
    for (const uri of [
      'https://api.uniswap.org/login',
      'https://localhost/login',
      'HTTPS://opensea.io',
    ]) {
      const result = review(siteText('app.uniswap.org', uri), {
        verifyContext: verified('https://app.uniswap.org'),
      });
      expect(result.level).toBe('warn');
      expect(result.reasons[0]).toMatch(/also names .* same site/);
    }
  });

  it('does not take other kinds of addresses for a site', () => {
    for (const uri of ['did:key:z6MkhaXg', 'lit:session:0xabc']) {
      expect(
        review(siteText('app.uniswap.org', uri), {
          verifyContext: verified('https://app.uniswap.org'),
        }).level,
      ).toBe('none');
    }
  });

  it.each([
    ['signMessage', text => ({message: text})],
    ['signMessage', text => [{message: text}]],
    // BitcoinChain signs these two as well.
    ['signMessage', text => text],
    ['signMessage', text => [text]],
    ['tron_signMessage', text => text],
    ['stellar_signMessage', text => text],
    ['xrpl_signMessage', text => text],
    ['hedera_signMessage', text => ({message: text})],
    ['aptos_signMessage', text => ({message: text, nonce: '1'})],
    ['aptos_signMessage', text => text],
    ['ton_signData', text => [{type: 'text', text}]],
    ['solana_signMessage', text => bs58.encode(Buffer.from(text, 'utf8'))],
    [
      'tezos_sign',
      text => ({payload: Buffer.from(text, 'utf8').toString('hex')}),
    ],
    ['eth_sign', text => `0x${Buffer.from(text, 'utf8').toString('hex')}`],
  ])('reads the text of %s like the signer', (method, toParams) => {
    const result = review(toParams(siteText('app.uniswap.org')), {
      method,
      peerUrl: 'https://evil.example',
    });
    expect(result.level).toBe('danger');
  });

  it('reads a Polkadot text in its usual <Bytes> frame', () => {
    const framed = `<Bytes>${siteText('app.uniswap.org')}</Bytes>`;
    for (const message of [
      framed,
      `0x${Buffer.from(framed).toString('hex')}`,
    ]) {
      expect(
        review(
          {message},
          {
            method: 'polkadot_signMessage',
            verifyContext: verified('https://app.uniswap.org'),
          },
        ).level,
      ).toBe('none');
    }
  });

  it('is fast for a long text without spaces', () => {
    const long = 'a'.repeat(400000);
    const started = Date.now();
    expect(review(long)).toBeNull();
    expect(review(`${long} ${siteText('opensea.io')}`).level).toBe('danger');
    expect(review(siteText(long)).level).toBe('danger');
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('reads one site in its usual spellings', () => {
    for (const domain of [
      'www.App.Uniswap.org',
      'https://app.uniswap.org',
      'app.uniswap.org:443',
    ]) {
      expect(
        review(siteText(domain, null), {
          verifyContext: verified('https://app.uniswap.org'),
        }).level,
      ).toBe('none');
    }
  });

  const text = siteText('opensea.io');
  const bytes = Buffer.from(text);
  it.each([
    ['personal_sign', `0x${bytes.toString('hex')}`],
    ['eth_sign', text],
    ['solana_signMessage', bs58.encode(bytes)],
    ['polkadot_signMessage', {message: text}],
    ['polkadot_signMessage', text],
    ['hedera_signMessage', {message: text}],
    ['aptos_signMessage', {message: text}],
    ['ton_signData', [{type: 'text', text}]],
    ['signMessage', {message: text}],
    ['tron_signMessage', text],
    ['stellar_signMessage', text],
    ['xrpl_signMessage', text],
    [
      'tezos_sign',
      `0501${bytes.length.toString(16).padStart(8, '0')}${bytes.toString(
        'hex',
      )}`,
    ],
  ])('reads the text of %s as the signer does', (method, signTypeData) => {
    expect(review(signTypeData, {method})).toMatchObject({
      level: 'danger',
      rows: [{label: 'Signs you in at', value: 'opensea.io'}],
    });
  });
});
