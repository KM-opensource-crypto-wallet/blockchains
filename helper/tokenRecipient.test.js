/**
 * A token payment to the token's own address, or to a token account, is
 * refused: nobody can get those tokens back.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/tokenRecipient.test.js
 */
import {getIcapAddress} from 'ethers';
import {
  isTokenOwnAddress,
  refuseTokenRecipient,
} from 'dok-wallet-blockchain-networks/helper/tokenRecipient';

const USDT = '0xdAC17F958D2ee523a2206206994597C13D831ec7';
const FRIEND = '0x1796F4516d6e70bfCC8CEF9d40251F590ff4810b';
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

describe('isTokenOwnAddress', () => {
  const own = (contractAddress, to, chain) =>
    isTokenOwnAddress({chain, contractAddress, to});

  it('ignores the letter case of a 0x address, and spaces around it', () => {
    expect(own(USDT, USDT)).toBe(true);
    expect(own(USDT, USDT.toLowerCase())).toBe(true);
    expect(own(USDT, ` ${USDT} `)).toBe(true);
    expect(own(USDT, FRIEND)).toBe(false);
  });

  it('knows a 0x address in every spelling the send form accepts', () => {
    const bare = USDT.slice(2);
    expect(own(USDT, bare)).toBe(true);
    expect(own(USDT, bare.toLowerCase())).toBe(true);
    expect(own(bare, USDT)).toBe(true);
    expect(own(USDT, getIcapAddress(USDT))).toBe(true);
    expect(own(USDT, FRIEND.slice(2))).toBe(false);
    expect(own(USDT, getIcapAddress(FRIEND))).toBe(false);
    // Leading zeros are still left out on both sides.
    const zeros = `0x${'0'.repeat(38)}ab`;
    expect(own(zeros, zeros.slice(2))).toBe(true);
    expect(own('0xab', zeros.slice(2))).toBe(true);
  });

  it('compares other addresses exactly', () => {
    expect(own(USDC_MINT, USDC_MINT)).toBe(true);
    expect(own(USDC_MINT, USDC_MINT.toLowerCase())).toBe(false);
  });

  it('reads the account of an Aptos coin type, however its zeros are written', () => {
    const long = `0x${'0'.repeat(62)}ab`;
    expect(own('0xab::asset::USDT', long)).toBe(true);
    expect(own(long, '0xab')).toBe(true);
    expect(own('0xab::asset::USDT', '0xac')).toBe(false);
  });

  it('asks a chain that writes one address in several ways', () => {
    const chain = {isSameAddress: jest.fn(() => true)};
    expect(own('TContract', '41c0ffee', chain)).toBe(true);
    expect(chain.isSameAddress).toHaveBeenCalledWith('TContract', '41c0ffee');
  });

  it('is false while one of the two is missing', () => {
    expect(own(undefined, FRIEND)).toBe(false);
    expect(own(USDT, undefined)).toBe(false);
    expect(own('', '')).toBe(false);
  });
});

describe('refuseTokenRecipient', () => {
  const token = {symbol: 'USDT', contractAddress: USDT};

  it('refuses the address of the token itself, with a message the Transfer screen shows', async () => {
    await expect(
      refuseTokenRecipient({chain: {}, token, to: USDT.toLowerCase()}),
    ).rejects.toMatchObject({
      userTitle: 'Transaction not sent',
      message:
        'The receiver is the address of the USDT token itself, not a wallet. Tokens sent there are lost.',
    });
  });

  it('refuses a token account on a chain that can tell', async () => {
    const chain = {isTokenAccount: jest.fn(async () => true)};
    await expect(
      refuseTokenRecipient({chain, token, to: FRIEND}),
    ).rejects.toMatchObject({
      userTitle: 'Transaction not sent',
      message:
        'The receiver is a TON token account, not a wallet. Ask for the wallet address.',
    });
    expect(chain.isTokenAccount).toHaveBeenCalledWith({address: FRIEND});
  });

  it('lets a wallet address pass', async () => {
    const chain = {isTokenAccount: jest.fn(async () => false)};
    await expect(
      refuseTokenRecipient({chain, token, to: FRIEND}),
    ).resolves.toBeUndefined();
    await expect(
      refuseTokenRecipient({chain: {}, token, to: FRIEND}),
    ).resolves.toBeUndefined();
  });

  it('asks nothing without a receiver', async () => {
    const chain = {isTokenAccount: jest.fn()};
    await refuseTokenRecipient({chain, token, to: undefined});
    expect(chain.isTokenAccount).not.toHaveBeenCalled();
  });
});
