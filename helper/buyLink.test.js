/**
 * A buy link is opened only when it is https and, if it names a delivery
 * address, that address is the user's own.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/buyLink.test.js
 */
import {
  BUY_LINK_MESSAGES,
  BUY_LINK_PROBLEMS,
  getBuyLinkProblem,
  getBuyLinkRequestError,
  getBuyOrder,
} from 'dok-wallet-blockchain-networks/helper/buyLink';
import {
  REQUEST_FIELDS,
  pickListedFields,
} from 'dok-wallet-blockchain-networks/config/requestFields';

const MINE = '0x2222222222222222222222222222222222222222';
const OTHER = '0x9999999999999999999999999999999999999999';
const BTC = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
const ATOM = 'cosmos1fl48vsnmsdzcv85q5d2q4z5ajdha8yu34mf0eh';
const EVM_CHECKSUM = '0x52908400098527886E0F7030069857D2E4169EE7';
const SOL = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';
const TRX = 'TLa2f6VPqDgRE67v1736s7bJ8Ray5wYjU7';
const XRP = 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh';
const XLM = 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ';
const UUID = '3f9c2a7e-5b1d-4c8e-9a6f-2d4b8e1c7f05';
const HEX64 =
  'a3f5c7e9b2d4f6a8c1e3a5c7e9b2d4f6a8c1e3a5c7e9b2d4f6a8c1e3a5c7e9b2';

const enc = encodeURIComponent;
const json = value => enc(JSON.stringify(value));
/** The same address with its first lower-case letter upper-cased. */
const changeCase = address => address.replace(/[a-z]/, c => c.toUpperCase());
/** `link` wrapped `times` times in a page that opens it (`?url=<link>`). */
const wrap = (link, times) =>
  times ? wrap(`https://wrap.example.com/?url=${enc(link)}`, times - 1) : link;

// Transak: the backend wraps the widget link in a page of ours.
const transakWidget = address =>
  'https://global.transak.com/?apiKey=ak_live_1&referrerDomain=' +
  enc('https://dokwallet.com/') +
  `&fiatAmount=100&fiatCurrency=USD&walletAddress=${address}` +
  '&cryptoCurrencyCode=USDT&network=polygon&paymentMethod=' +
  `&partnerOrderId=${UUID}&disableWalletAddressForm=true&redirectURL=` +
  enc(`https://dokwallet.com/success?requestId=${UUID}&sandbox=true&type=tk`);
const transakWrapper = widget =>
  `https://dokwallet.com/buy-tk?url=${enc(widget)}`;

describe('getBuyLinkProblem', () => {
  it.each([
    [`https://buy.example.com/?walletAddress=${MINE}&currencyCode=eth`],
    [`https://buy.example.com/?a=100&p=USD&wallet_address=${MINE}&c=ETH`],
    [`https://buy.example.com/widget?address=${MINE}&addressSignature=ab12`],
    [`https://buy.example.com/?cryptoAddress=${MINE}&currencyCodeTo=ETH`],
    [
      `https://buy.example.com/?walletAddress=${MINE.toUpperCase().replace(
        '0X',
        '0x',
      )}`,
    ],
    [`https://buy.example.com/#/buy?walletAddress=${MINE}`],
    [`https://buy.example.com/?walletAddress=${encodeURIComponent(MINE)}`],
  ])('lets through a link that delivers to the user: %s', url => {
    expect(getBuyLinkProblem(url, MINE)).toBeNull();
  });

  it.each([
    [`https://buy.example.com/?walletAddress=${OTHER}&currencyCode=eth`],
    [`https://buy.example.com/?a=100&wallet_address=${OTHER}`],
    [`https://buy.example.com/widget?address=${OTHER}`],
    [`https://buy.example.com/?cryptoAddress=${OTHER}`],
    [`https://buy.example.com/?walletAddress=${MINE}&walletAddress=${OTHER}`],
    [`https://buy.example.com/?walletAddress=${MINE}#/buy?address=${OTHER}`],
    [`https://buy.example.com/?Wallet-Address=${OTHER}`],
    [`https://buy.example.com/?walletAddress=${MINE}x`],
  ])('refuses a link that delivers somewhere else: %s', url => {
    expect(getBuyLinkProblem(url, MINE)).toBe(
      BUY_LINK_PROBLEMS.ADDRESS_MISMATCH,
    );
  });

  it('lets through a link that names no delivery address', () => {
    expect(
      getBuyLinkProblem('https://pay.example.com/session/7f3a9c', MINE),
    ).toBeNull();
    expect(
      getBuyLinkProblem(
        'https://pay.example.com/?paymentId=abc&email_address=a%40b.c&contractAddress=0x1',
        MINE,
      ),
    ).toBeNull();
    expect(
      getBuyLinkProblem('https://pay.example.com/?walletAddress=', MINE),
    ).toBeNull();
  });

  it('uses the delivery address the backend reports for such a link', () => {
    const url = 'https://pay.example.com/session/7f3a9c';
    expect(getBuyLinkProblem(url, MINE, MINE)).toBeNull();
    expect(getBuyLinkProblem(url, MINE, OTHER)).toBe(
      BUY_LINK_PROBLEMS.ADDRESS_MISMATCH,
    );
    expect(getBuyLinkProblem(url, MINE, '')).toBeNull();
  });

  it('compares non-EVM addresses too', () => {
    expect(
      getBuyLinkProblem(`https://buy.example.com/?address=${BTC}`, BTC),
    ).toBeNull();
    expect(
      getBuyLinkProblem(`https://buy.example.com/?address=${BTC}`, MINE),
    ).toBe(BUY_LINK_PROBLEMS.ADDRESS_MISMATCH);
  });

  it.each([
    ['http://buy.example.com/?walletAddress=' + MINE],
    ['javascript:alert(1)'],
    ['dokwallet://home'],
    ['buy.example.com'],
    ['https://'],
    [''],
    [null],
    [undefined],
    [{url: 'https://buy.example.com'}],
  ])('refuses a link that is not https: %p', url => {
    expect(getBuyLinkProblem(url, MINE)).toBe(BUY_LINK_PROBLEMS.NOT_HTTPS);
  });

  it('only checks the link type when the app sent no address', () => {
    expect(
      getBuyLinkProblem(`https://buy.example.com/?address=${OTHER}`, undefined),
    ).toBeNull();
    expect(getBuyLinkProblem('http://buy.example.com', undefined)).toBe(
      BUY_LINK_PROBLEMS.NOT_HTTPS,
    );
  });

  it('never throws on a badly encoded link and has a message per problem', () => {
    expect(() =>
      getBuyLinkProblem('https://buy.example.com/?address=%E0%A4%A', MINE),
    ).not.toThrow();
    expect(() =>
      getBuyLinkProblem(
        `https://buy.example.com/?walletAddresses=${'['.repeat(
          20000,
        )}${']'.repeat(20000)}`,
        MINE,
      ),
    ).not.toThrow();
    for (const problem of Object.values(BUY_LINK_PROBLEMS)) {
      expect(typeof BUY_LINK_MESSAGES[problem]).toBe('string');
    }
  });

  describe('links inside the link', () => {
    it.each([
      [transakWrapper(`https://global.transak.com/?walletAddress=${OTHER}`)],
      [transakWrapper(transakWidget(OTHER))],
      [
        `https://dokwallet.com/buy-tk?url=https://global.transak.com/?walletAddress=${OTHER}`,
      ],
      [`https://dokwallet.com/buy-tk?url=${enc(enc(transakWidget(OTHER)))}`],
      [
        `https://buy.example.com/?walletAddress=${MINE}&redirect=${enc(
          `https://other.example.com/#/buy?address=${OTHER}`,
        )}`,
      ],
      [`https://buy.example.com/#url=${enc(transakWidget(OTHER))}`],
      [wrap(`https://buy.example.com/?walletAddress=${OTHER}`, 3)],
      [
        transakWrapper(
          `https://buy.moonpay.com/?walletAddresses=${json({eth: OTHER})}`,
        ),
      ],
    ])('refuses a link whose inner link delivers elsewhere: %s', url => {
      expect(getBuyLinkProblem(url, MINE)).toBe(
        BUY_LINK_PROBLEMS.ADDRESS_MISMATCH,
      );
    });

    // Read the way a browser reads them: an inner link with a malformed
    // escape elsewhere in it, without `//` or with backslashes, or encoded
    // many times over.
    it.each([
      [
        'a malformed escape after it',
        `https://dokwallet.com/buy-tk?url=${enc(
          `https://global.transak.com/?walletAddress=${OTHER}&x=`,
        )}%ZZ`,
      ],
      [
        'one slash',
        `https://dokwallet.com/buy-tk?url=${enc(
          `https:/global.transak.com/?walletAddress=${OTHER}`,
        )}`,
      ],
      [
        'no slash',
        `https://dokwallet.com/buy-tk?url=${enc(
          `https:global.transak.com/?walletAddress=${OTHER}`,
        )}`,
      ],
      [
        'backslashes',
        `https://dokwallet.com/buy-tk?url=${enc(
          `https:\\\\global.transak.com/?walletAddress=${OTHER}`,
        )}`,
      ],
      [
        'no scheme',
        `https://dokwallet.com/buy-tk?url=${enc(
          `//global.transak.com/?walletAddress=${OTHER}`,
        )}`,
      ],
      [
        'an encoded parameter after its own query',
        `https://dokwallet.com/buy-tk?url=${enc(
          `https://global.transak.com/?a=1${enc(`&walletAddress=${OTHER}`)}`,
        )}`,
      ],
      [
        'an encoded parameter in its fragment',
        `https://dokwallet.com/buy-tk?url=${enc(
          `https://global.transak.com/#a=1${enc(`&walletAddress=${OTHER}`)}`,
        )}`,
      ],
      [
        'encoded six times',
        `https://dokwallet.com/buy-tk?url=${enc(
          enc(enc(enc(enc(enc(transakWidget(MINE)))))),
        )}`,
      ],
    ])('refuses an inner link with %s', (_, url) => {
      expect(getBuyLinkProblem(url, MINE)).toBe(
        BUY_LINK_PROBLEMS.ADDRESS_MISMATCH,
      );
    });

    // A browser drops tabs and line breaks from a link before it reads it, so
    // `%7<tab>7` becomes `%77` (w) there.
    const broken = char =>
      [...'walletAddress']
        .map(letter => {
          const hex = letter.charCodeAt(0).toString(16);
          return `%${hex[0]}${char}${hex[1]}`;
        })
        .join('');
    it.each([
      ['tab', '\t'],
      ['line feed', '\n'],
      ['carriage return', '\r'],
    ])('refuses a link with a %s hidden in it', (_, char) => {
      const inner = `https://global.transak.com/?apiKey=k&${broken(
        char,
      )}=${OTHER}`;
      for (const url of [
        `https://dokwallet.com/buy-tk?url=${enc(inner)}`,
        `https://dokwallet.com/buy-tk?url=${enc(enc(inner))}`,
        `https://buy.moonpay.com/?walletAddress=${MINE}&${broken(
          char,
        )}=${OTHER}`,
      ]) {
        // What the browser makes of it: it would deliver to the other address.
        const opened = new URL(url);
        expect(getBuyLinkProblem(opened.href, MINE)).not.toBeNull();
        expect(getBuyLinkProblem(url, MINE)).toBe(
          BUY_LINK_PROBLEMS.ADDRESS_MISMATCH,
        );
      }
    });

    it('still opens such inner links when they deliver to the user', () => {
      for (const inner of [
        `https:/global.transak.com/?walletAddress=${MINE}`,
        `https:\\\\global.transak.com/?walletAddress=${MINE}`,
      ]) {
        expect(
          getBuyLinkProblem(
            `https://dokwallet.com/buy-tk?url=${enc(inner)}`,
            MINE,
          ),
        ).toBeNull();
      }
    });

    it('reads links up to three levels deep and refuses deeper ones', () => {
      const inner = `https://buy.example.com/?walletAddress=${MINE}`;
      expect(getBuyLinkProblem(wrap(inner, 3), MINE)).toBeNull();
      expect(getBuyLinkProblem(wrap(inner, 4), MINE)).toBe(
        BUY_LINK_PROBLEMS.ADDRESS_MISMATCH,
      );
    });
  });

  describe('fields with several addresses', () => {
    it.each([
      [`walletAddress=${MINE}&walletAddresses=${json({eth: OTHER})}`],
      [`walletAddresses=${json({eth: MINE, polygon: OTHER})}`],
      [`addresses=${json({eth: OTHER})}`],
      [`addresses=${json({[OTHER]: ['ethereum', 'base']})}`],
      [
        `destinationWallets=${json([
          {address: OTHER, blockchains: ['ethereum'], assets: ['ETH']},
        ])}`,
      ],
      [`wallets=eth:${OTHER}`],
      [`wallets=${enc(`eth:${MINE},polygon:${OTHER}`)}`],
      [`wallets=${OTHER}`],
      [`wallets=hedera:0.0.98765`],
      [`walletAddresses=${enc('{"eth":"\\u0030x' + OTHER.slice(2) + '"}')}`],
      [`walletAddresses=${enc(`{"eth":"${OTHER}"`)}`],
      // Names not listed that still say where the coins go.
      [`receiveAddress=${OTHER}`],
      [`defaultWalletAddress=${OTHER}`],
      [`walletAddress[polygon]=${OTHER}`],
      [
        `walletAddressesData=${json({
          networks: {ethereum: {address: OTHER}},
        })}`,
      ],
    ])('refuses ?%s', query => {
      expect(getBuyLinkProblem(`https://buy.example.com/?${query}`, MINE)).toBe(
        BUY_LINK_PROBLEMS.ADDRESS_MISMATCH,
      );
    });

    it.each([
      [`walletAddresses=${json({eth: MINE})}`],
      [`walletAddresses=${json({eth: MINE, polygon: MINE})}`],
      [`addresses=${json({[MINE]: ['ethereum', 'base']})}`],
      [
        `destinationWallets=${json([
          {address: MINE, blockchains: ['ethereum'], assets: ['ETH']},
        ])}`,
      ],
      [`wallets=eth:${MINE}`],
      [`wallets=${enc(`ethereum:${MINE}, base:${MINE}`)}`],
      [`addresses=${MINE}`],
      [
        `walletAddressesData=${json({
          networks: {ethereum: {address: MINE}},
          coins: {USDT: {address: MINE, addressAdditionalData: '123456'}},
        })}`,
      ],
      [`walletAddresses=`],
    ])('lets through ?%s', query => {
      expect(
        getBuyLinkProblem(`https://buy.example.com/?${query}`, MINE),
      ).toBeNull();
    });
  });

  describe('fields that name an address but not the delivery address', () => {
    it.each([
      [`contractAddress=${OTHER}`],
      [`tokenAddress=${OTHER}`],
      [`tokenContractAddress=${OTHER}`],
      [`mintAddress=${SOL}`],
      [`addressSignature=${HEX64}`],
      [`walletId=${UUID}`],
      [`walletAddressTag=123456`],
      [`disableWalletAddressForm=true`],
      [`showWalletAddressForm=false`],
      [`hide_address=true&fix_address=true`],
      [`walletType=self_hosted`],
      [`walletName=MetaMask&walletVersion=1.2.3`],
      [`email_address=${enc('jane@example.com')}`],
      [`walletNetwork=ethereum&addressFormat=bech32`],
    ])('does not treat ?%s as a delivery address', query => {
      expect(
        getBuyLinkProblem(
          `https://buy.example.com/?walletAddress=${MINE}&${query}`,
          MINE,
        ),
      ).toBeNull();
    });
  });

  describe('letter case', () => {
    it.each([
      ['EVM, lower-case', EVM_CHECKSUM.toLowerCase(), EVM_CHECKSUM],
      ['EVM, checksum case', EVM_CHECKSUM, EVM_CHECKSUM.toLowerCase()],
      ['bech32, upper-case', BTC.toUpperCase(), BTC],
      ['bech32 (cosmos), upper-case', ATOM.toUpperCase(), ATOM],
      ['surrounding spaces', ` ${SOL} `, SOL],
    ])('lets through the same address: %s', (_, inLink, mine) => {
      expect(
        getBuyLinkProblem(
          `https://buy.example.com/?walletAddress=${enc(inLink)}`,
          mine,
        ),
      ).toBeNull();
    });

    it.each([
      ['Solana', SOL],
      ['Tron', TRX],
      ['XRP', XRP],
    ])('refuses a case-changed %s address', (_, address) => {
      const changed = changeCase(address);
      expect(changed).not.toBe(address);
      expect(
        getBuyLinkProblem(
          `https://buy.example.com/?walletAddress=${changed}`,
          address,
        ),
      ).toBe(BUY_LINK_PROBLEMS.ADDRESS_MISMATCH);
      expect(
        getBuyLinkProblem('https://pay.example.com/s/1', address, changed),
      ).toBe(BUY_LINK_PROBLEMS.ADDRESS_MISMATCH);
    });

    it('refuses a lower-cased Stellar address and mixed-case bech32', () => {
      expect(
        getBuyLinkProblem(
          `https://buy.example.com/?walletAddress=${XLM.toLowerCase()}`,
          XLM,
        ),
      ).toBe(BUY_LINK_PROBLEMS.ADDRESS_MISMATCH);
      expect(
        getBuyLinkProblem(
          `https://buy.example.com/?address=${BTC.replace('qar', 'QAR')}`,
          BTC,
        ),
      ).toBe(BUY_LINK_PROBLEMS.ADDRESS_MISMATCH);
      expect(
        getBuyLinkProblem(
          `https://buy.example.com/?wallets=${enc(`sol:${changeCase(SOL)}`)}`,
          SOL,
        ),
      ).toBe(BUY_LINK_PROBLEMS.ADDRESS_MISMATCH);
    });
  });

  // The links the backend builds (functions/buy-crypto-providers,
  // utils/buy-crypto/*), with the user's own address: these must open.
  describe('real provider links', () => {
    const coinify = address => {
      const url = new URL('https://trade-ui.coinify.com/?partnerId=123');
      url.searchParams.append('buyAmount', '100');
      url.searchParams.append('fiatCurrencies', 'USD');
      url.searchParams.append('cryptoCurrencies', 'ETH');
      url.searchParams.append('partnerContext', UUID);
      url.searchParams.append('walletType', 'self_hosted');
      url.searchParams.append('isBuyAmountWithFees', 'true');
      url.searchParams.append('isBuyAmountFixed', 'true');
      url.searchParams.append('transferInMedia', 'card');
      url.searchParams.append('transferOutMedia', 'blockchain');
      url.searchParams.append('address', address);
      url.searchParams.append('addressSignature', HEX64);
      return url.toString();
    };

    it.each([
      [
        'MoonPay',
        MINE,
        'https://buy.moonpay.com?apiKey=pk_live_1&colorCode=%237d01ff' +
          '&showWalletAddressForm=false&baseCurrencyCode=usd' +
          '&baseCurrencyAmount=100&paymentMethod=credit_debit_card' +
          `&walletAddress=${MINE}&currencyCode=eth` +
          `&signature=${enc('k3J+9a/Zx0q2Lw==')}`,
      ],
      [
        'MoonPay, Solana',
        SOL,
        `https://buy.moonpay.com?apiKey=pk_live_1&baseCurrencyCode=usd&baseCurrencyAmount=50&paymentMethod=mobile_wallet&walletAddress=${SOL}&currencyCode=sol&signature=abc%3D`,
      ],
      [
        'Transak (widget in our page)',
        MINE,
        transakWrapper(transakWidget(MINE)),
      ],
      [
        'Transak (session link)',
        MINE,
        transakWrapper(
          `https://global.transak.com?apiKey=ak_live_1&sessionId=${UUID}`,
        ),
      ],
      [
        'Mercuryo',
        BTC,
        `https://exchange.mercuryo.io/?widget_id=${UUID}&hide_address=true&fix_address=true` +
          `&fiat_amount=100&fiat_currency=USD&address=${BTC}&currency=BTC` +
          `&network=BITCOIN&merchant_transaction_id=${UUID}` +
          `&payment_method=apple&fix_payment_method=true&signature=v2:${HEX64}${HEX64}`,
      ],
      [
        'Paybis',
        TRX,
        `https://widget.paybis.com/?partnerId=${UUID}&currencyCodeFrom=USD&amountFrom=100&cryptoAddress=${TRX}&currencyCodeTo=USDT-TRC20`,
      ],
      [
        'Paybis (quote)',
        MINE,
        `https://widget.paybis.com/?partnerId=${UUID}?requestId=${UUID}`,
      ],
      [
        'Paybis (KIML page)',
        MINE,
        `https://kimlwallet.com/buy-widget?requestId=${UUID}&sandbox=true`,
      ],
      ['Coinify', MINE, coinify(MINE)],
      ['Coinify, bech32', BTC, coinify(BTC)],
      [
        'Finchpay (quote)',
        MINE,
        `https://widget.finchpay.io/?a=100&p=USD&wallet_address=${MINE}&sign=${HEX64}` +
          '&c=USDC&n=BSC&partner_key=pk_1&chat_button_hidden=true&hide_logo=true&page_ui=true',
      ],
      [
        'Finchpay',
        XRP,
        `https://widget.finchpay.io/?a=100&p=USD&wallet_address=${XRP}&c=XRP&partner_key=pk_1`,
      ],
      [
        'Finateco',
        MINE,
        `https://pay.finateco.com/?merchant_id=12&trans_comment=BINANCE_SMART_CHAIN_USDC_${MINE}` +
          '&trans_currency=USD&trans_amount=100&disp_payFor=You will get approx 99 USDC' +
          `&signature=${enc('q8+Zx/1a=')}`,
      ],
      [
        'Pegasi',
        MINE,
        `https://pay.51pegasi.com/?merchant_id=12&trans_comment=BINANCE_SMART_CHAIN_USDC_${MINE}` +
          '&trans_currency=EUR&trans_amount=100&disp_payFor=You will get approx 93 USDC' +
          `&PLID=${enc(`PL1_BINANCE_SMART_CHAIN_USDC_${MINE}_93.5`)}` +
          `&client_email=${enc('ops@dokwallet.com')}&client_fullName=${enc(
            'Dok Wallet',
          )}` +
          `&notification_url=${enc(
            'https://api.dokwallet.com/pegasi/notify?wl=dok',
          )}` +
          `&signature=${enc('q8+Zx/1a=')}`,
      ],
      ['Simplex', MINE, `https://simplex.dokwallet.com/?payment_id=${UUID}`],
      [
        'Guardarian',
        MINE,
        'https://payments.guardarian.com/checkout?tid=4176127949',
      ],
      [
        'a token purchase',
        MINE,
        `https://buy.example.com/?walletAddress=${MINE}&contractAddress=${OTHER}` +
          `&tokenAddress=${OTHER}&network=polygon&cryptoCurrencyCode=USDT&fiatAmount=250.5`,
      ],
    ])('opens the %s link', (_, mine, url) => {
      expect(getBuyLinkProblem(url, mine)).toBeNull();
    });
  });
});

// What the app says when the backend could not make a provider link.
describe('getBuyLinkRequestError', () => {
  const failed = message => ({response: {data: {status: 'failure', message}}});

  it("passes on the backend's own word that the provider did not open a purchase", () => {
    expect(
      getBuyLinkRequestError(
        failed('Transak did not open a purchase: Invalid wallet address'),
      ),
    ).toBe('Transak did not open a purchase: Invalid wallet address');
  });

  it('says only to try again for anything else', () => {
    const generic = 'The provider could not be reached. Please try again.';
    expect(
      getBuyLinkRequestError(failed('Request failed with status code 400')),
    ).toBe(generic);
    expect(getBuyLinkRequestError(new Error('Network Error'))).toBe(generic);
    expect(getBuyLinkRequestError(undefined)).toBe(generic);
    expect(getBuyLinkRequestError(failed({nested: true}))).toBe(generic);
  });

  it('keeps the message short', () => {
    const long = `Transak did not open a purchase: ${'x'.repeat(500)}`;
    expect(getBuyLinkRequestError(failed(long)).length).toBeLessThanOrEqual(
      240,
    );
  });
});

describe('getBuyOrder', () => {
  const offer = {
    provider_name: 'transak',
    title: 'Transak',
    src: 'https://logo',
    api_base_url: 'https://provider',
    fromAmount: 100,
    toAmount: 0.001,
    extraData: {quote_id: 'q', user_id: 'u', wallet_id: 'w'},
  };
  const selectedCoin = {
    symbol: 'BTC',
    chain_name: 'bitcoin',
    walletAddress: 'bc1qown',
    type: 'coin',
    title: 'Bitcoin',
    currencyRate: '1',
    privateKey: 'THE-KEY',
  };
  const order = getBuyOrder(offer, {
    selectedCoin,
    fiatCurrency: 'EUR',
    amount: '100',
    payment_method: 'apple_pay',
    appVersion: '1.2.3',
  });

  it('holds what our server reads and nothing else', () => {
    expect(order).toEqual({
      provider_name: 'transak',
      toAmount: 0.001,
      extraData: offer.extraData,
      selectedCoin: {
        symbol: 'BTC',
        chain_name: 'bitcoin',
        walletAddress: 'bc1qown',
        type: 'coin',
      },
      fiatCurrency: 'EUR',
      amount: '100',
      payment_method: 'apple_pay',
      appVersion: '1.2.3',
    });
    expect(
      pickListedFields(REQUEST_FIELDS['POST /get-buy-crypto-url'], order),
    ).toEqual({data: order, left: []});
  });

  it('tells the user why an order was not started', () => {
    const {walletAddress, ...coin} = selectedCoin;
    let error;
    try {
      pickListedFields(
        REQUEST_FIELDS['POST /get-buy-crypto-url'],
        getBuyOrder(offer, {
          selectedCoin: coin,
          fiatCurrency: 'EUR',
          amount: '1',
        }),
      );
    } catch (e) {
      error = e;
    }
    expect(getBuyLinkRequestError(error)).toBe(
      'The order was not started, because the address that gets the coins is missing. Nothing was paid.',
    );
  });
});
