/**
 * TronChain.signMessage: only a text is signed, because only a text is shown.
 * Uses the real TronWeb and a throwaway key.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/TronChain.signMessage.test.js
 */
import {TronChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/TronChain';

jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getPremiumRPCUrl: jest.fn(() => ''),
  getRPCUrl: jest.fn(() => 'http://tron.test'),
}));
jest.mock('dok-wallet-blockchain-networks/service/tronScan', () => ({
  TronScan: {},
}));

const privateKey = '01'.repeat(32);
const sign = signTypeData =>
  TronChain().signMessage({signTypeData, privateKey});

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

it('signs a text', async () => {
  const {signature} = await sign('hello');
  expect(signature).toMatch(/^0x[0-9a-f]{130}$/);
});

it('refuses a list of bytes, which the screen cannot show as text', async () => {
  await expect(sign([104, 101, 108, 108, 111])).rejects.toThrow(
    /message must be text/,
  );
});
