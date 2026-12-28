import {
  currencyFromSlug,
  getCoinSlug,
  getLinkContractQuery,
  hasConflictingPaymentFields,
  isCoinOfLink,
  isSameSlug,
  parseCryptoQrCodeString,
  PAYMENT_LINK_CONFLICT_TOAST,
  readMemoField,
  TON_CODE_TOAST,
} from 'dok-wallet-blockchain-networks/helper/paymentLinkFields';

const LINK =
  'https://app.dokwallet.com/wallet/home/send/ethereum-eth/send-funds';

describe('hasConflictingPaymentFields', () => {
  it.each([
    ['two addresses', `${LINK}?address=A&amount=1&address=B`],
    ['two amounts', `${LINK}?amount=1&address=A&amount=100`],
    ['two memos', `${LINK}?address=A&memo=1&memo=2`],
    ['two currencies', `${LINK}?address=A&currency=a:A&currency=b:B`],
    ['another letter case', `${LINK}?address=A&Address=B`],
    ['an encoded name', `${LINK}?address=A&%61ddress=B`],
    ['an empty second value', `${LINK}?address=A&address=`],
    ['a second value after a #', `${LINK}?address=A#&address=B`],
    ['a query string alone', 'address=A&address=B'],
    ['a code', 'ethereum:0xabc?amount=1&amount=2'],
    ['a memo and another tag', 'XRP:rAddr?memo=1&dt=2'],
    ['a tag and another memo', `${LINK}?address=A&tag=2&memo=1`],
    // Web reads a plain + as a space, the phone reads it as a +.
    ['a + beside an encoded +', `${LINK}?address=A&dt=12%2B4&dt=12+4`],
    ['a + beside a space', `${LINK}?address=A&memo=12+4&tag=12%204`],
  ])('is true for %s', (_, link) => {
    expect(hasConflictingPaymentFields(link)).toBe(true);
  });

  it.each([
    ['one of each', `${LINK}?address=A&amount=1&memo=7&currency=a:A`],
    ['the same value twice', `${LINK}?address=A&amount=1&address=A`],
    ['another field twice', `${LINK}?address=A&utm=1&utm=2`],
    ['no fields', LINK],
    ['nothing', undefined],
    ['broken encoding', `${LINK}?address=%E0%A4%A&amount=1`],
    ['the same memo under two names', 'XRP:rAddr?memo=7&dt=7'],
    ['an empty memo beside a tag', 'XRP:rAddr?memo=&dt=7'],
    ['the same memo with a + twice', `${LINK}?address=A&memo=12+4&dt=12+4`],
  ])('is false for %s', (_, link) => {
    expect(hasConflictingPaymentFields(link)).toBe(false);
  });
});

describe('parseCryptoQrCodeString with a field given twice', () => {
  it('gives nothing to pay', () => {
    expect(parseCryptoQrCodeString('XRP:rAddr?dt=1&dt=2')).toEqual({
      refusal: PAYMENT_LINK_CONFLICT_TOAST,
    });
    expect(parseCryptoQrCodeString('BTC:bc1q?amount=1&amount=9')).toEqual({
      refusal: PAYMENT_LINK_CONFLICT_TOAST,
    });
  });

  it('still reads a code with one of each', () => {
    expect(
      parseCryptoQrCodeString('XRP:rAddr?amount=1&dt=2').parameters,
    ).toEqual({amount: '1', dt: '2'});
  });
});

describe('readMemoField', () => {
  const read = query => {
    const params = new URLSearchParams(query);
    return readMemoField(name => params.get(name));
  };

  it.each([
    ['memo=1', '1'],
    ['dt=2', '2'],
    ['tag=3', '3'],
    ['memo=&dt=2', '2'],
    ['memo=%20&tag=3', '3'],
    ['address=A', undefined],
  ])('of %s is %s', (query, memo) => {
    expect(read(query)).toBe(memo);
  });
});

describe('parseCryptoQrCodeString', () => {
  const memoOf = code => parseCryptoQrCodeString(code).memo;

  it.each([
    ['with "=" at its end', 'XLM:GADDR?memo=QUJD==', 'QUJD=='],
    ['with "?" in it', 'XLM:GADDR?memo=what?now', 'what?now'],
    ['with ":" in it', 'cosmos:cosmos1x?memo=a:b', 'a:b'],
    [
      'with a link in it',
      'cosmos:cosmos1x?memo=http://a.b/?c=d',
      'http://a.b/?c=d',
    ],
    ['as destination_tag', 'ripple:rAddr?destination_tag=77', '77'],
    ['as destinationTag', 'ripple:rAddr?destinationTag=77', '77'],
    ['as the text of a TON code', 'ton:EQAddr?text=77', '77'],
  ])('reads a memo %s', (_, code, memo) => {
    expect(memoOf(code)).toBe(memo);
    expect(parseCryptoQrCodeString(code).address).not.toMatch(/\?/);
  });

  it('takes "text" as a note only, outside of TON', () => {
    expect(memoOf('bitcoin:bc1q?text=Thanks')).toBeUndefined();
    expect(memoOf('XRP:rAddr?text=Thanks&dt=7')).toBe('7');
  });

  it('refuses two different memos under any of its names', () => {
    expect(parseCryptoQrCodeString('XRP:rAddr?destinationTag=1&dt=2')).toEqual({
      refusal: PAYMENT_LINK_CONFLICT_TOAST,
    });
    expect(parseCryptoQrCodeString('ton:EQAddr?text=1&memo=2')).toEqual({
      refusal: PAYMENT_LINK_CONFLICT_TOAST,
    });
  });

  // "ton://transfer/", as TON wallets show it: the amount is in nanotons.
  it('reads the code of a TON wallet', () => {
    expect(
      parseCryptoQrCodeString(
        'ton://transfer/EQAddr?amount=1500000000&text=order%207',
      ),
    ).toMatchObject({
      scheme: 'TON',
      address: 'EQAddr',
      parameters: {amount: '1.5'},
      memo: 'order 7',
    });
    expect(parseCryptoQrCodeString('ton://transfer/EQAddr').address).toBe(
      'EQAddr',
    );
  });

  // Read as a plain payment it would send TON: 5 instead of 5 USDT, or without
  // the message the contract needs.
  it.each([
    'jetton=EQToken&amount=5000000',
    'bin=te6cc&amount=1',
    'init=te6cc',
  ])('refuses a TON code with "%s"', query => {
    expect(parseCryptoQrCodeString(`ton://transfer/EQAddr?${query}`)).toEqual({
      refusal: TON_CODE_TOAST,
    });
  });

  // Our own receive codes: the symbol as it is.
  it.each([
    '1INCH',
    '$WIF',
    'USD\u20ae0',
    '1000SATS',
    'A B',
    'x_y(z)',
    'BTC.b',
  ])('reads the code of the token "%s"', symbol => {
    expect(parseCryptoQrCodeString(`${symbol}:0xabc`)).toMatchObject({
      scheme: symbol.toUpperCase(),
      address: '0xabc',
    });
  });

  it('ignores blanks and invisible marks around a code', () => {
    expect(
      parseCryptoQrCodeString('\ufeff bitcoin:bc1q?amount=1\n'),
    ).toMatchObject({address: 'bc1q', parameters: {amount: '1'}});
  });

  it.each([
    '0x1::aptos_coin::AptosCoin',
    '0:83dfd552e63729b472fcbcc8c45ebcc6691702558b68ec7527e1ba403a0f31a8',
    'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
    '',
  ])('leaves a plain address as it is (%s)', address => {
    expect(parseCryptoQrCodeString(address)).toEqual({address});
  });
});

it('refuses two return pages, locks or extra data', () => {
  for (const [name, a, b] of [
    ['redirect_url', 'https://a.b', 'https://c.d'],
    ['fieldDisable', 'true', 'false'],
    ['meta', '1', '2'],
  ]) {
    expect(
      hasConflictingPaymentFields(
        `${LINK}?address=A&${name}=${a}&${name}=${b}`,
      ),
    ).toBe(true);
    expect(
      hasConflictingPaymentFields(
        `${LINK}?address=A&${name}=${a}&${name}=${a}`,
      ),
    ).toBe(false);
  }
});

describe('the name of a coin in a link', () => {
  it.each([
    ['ethereum', 'stETH', 'ethereum-steth'],
    ['bitcoin_cash', 'BCH', 'bitcoin_cash-bch'],
    ['avalanche', 'BTC-b', 'avalanche-btc-b'],
    // "$" as it is, for versions that do not decode the name.
    ['solana', '$A/B #1?', 'solana-$a%2Fb%20%231%3F'],
    ['solana', '$WIF', 'solana-$wif'],
    ['arbitrum', 'USD\u20ae0', 'arbitrum-usd%E2%82%AE0'],
  ])('%s %s is %s and can be read back', (chain_name, symbol, slug) => {
    expect(getCoinSlug({chain_name, symbol})).toBe(slug);
    expect(currencyFromSlug(slug)).toBe(
      `${chain_name}:${symbol.toLowerCase()}`,
    );
    expect(isSameSlug(slug, decodeURIComponent(slug).toUpperCase())).toBe(true);
  });

  it('does not fail for a missing coin or a broken name', () => {
    expect(getCoinSlug(null)).toBeNull();
    expect(getCoinSlug({chain_name: 'solana', symbol: '\ud83d'})).toMatch(
      /^solana-/,
    );
    expect(isSameSlug(null, null)).toBe(false);
    expect(isSameSlug('ethereum-eth', undefined)).toBe(false);
    for (const slug of ['ethereum', 'ethereum-', '-eth']) {
      expect(currencyFromSlug(slug)).toBeNull();
    }
  });
});

describe('the contract in a link', () => {
  const CONTRACT = '0xdAC17F958D2ee523a2206206994597C13D831ec7';
  const usdt = {type: 'token', symbol: 'USDT', contractAddress: CONTRACT};
  const mint = {type: 'token', symbol: 'USDC', contractAddress: 'EPjFWdd5Auf'};

  it('is named for tokens only', () => {
    expect(getLinkContractQuery(usdt)).toBe(`&contract=${CONTRACT}`);
    expect(getLinkContractQuery({type: 'coin', symbol: 'ETH'})).toBe('');
    expect(getLinkContractQuery(undefined)).toBe('');
  });

  it('tells two tokens of one symbol apart', () => {
    expect(isCoinOfLink(usdt, undefined)).toBe(true);
    expect(isCoinOfLink(usdt, CONTRACT.toLowerCase())).toBe(true);
    expect(isCoinOfLink(usdt, `0x${'1'.repeat(40)}`)).toBe(false);
    expect(isCoinOfLink({type: 'coin', symbol: 'ETH'}, CONTRACT)).toBe(false);
    // Outside of hex, capital letters make another address.
    expect(isCoinOfLink(mint, 'EPjFWdd5Auf')).toBe(true);
    expect(isCoinOfLink(mint, 'epjfwdd5auf')).toBe(false);
  });
});
