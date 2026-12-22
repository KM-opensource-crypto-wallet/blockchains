/**
 * TronChain.isSameAddress: Tron accepts an address in base58 and in hex, so
 * the same contract can be typed in two ways. Uses the real TronWeb.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/TronChain.sameAddress.test.js
 */
import {TronChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/TronChain';

jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getPremiumRPCUrl: jest.fn(() => ''),
  getRPCUrl: jest.fn(() => 'http://tron.test'),
}));
jest.mock('dok-wallet-blockchain-networks/service/tronScan', () => ({
  TronScan: {},
}));

const USDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const USDT_HEX = '41a614f803b6fd780986a42c78ec9c7f77e6ded13c';
const FRIEND = 'TEkxiTehnzSmSe2XqrBj4w32RUN966rdz8';

it('knows a Tron address in base58 and in hex', () => {
  const {isSameAddress} = TronChain();
  expect(isSameAddress(USDT, USDT)).toBe(true);
  expect(isSameAddress(USDT, USDT_HEX)).toBe(true);
  expect(isSameAddress(USDT, USDT_HEX.toUpperCase())).toBe(true);
  expect(isSameAddress(USDT, FRIEND)).toBe(false);
  expect(isSameAddress(USDT, 'not an address')).toBe(false);
});
