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
} from 'dok-wallet-blockchain-networks/helper/buyLink';

const MINE = '0x2222222222222222222222222222222222222222';
const OTHER = '0x9999999999999999999999999999999999999999';
const BTC = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';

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
    for (const problem of Object.values(BUY_LINK_PROBLEMS)) {
      expect(typeof BUY_LINK_MESSAGES[problem]).toBe('string');
    }
  });
});
