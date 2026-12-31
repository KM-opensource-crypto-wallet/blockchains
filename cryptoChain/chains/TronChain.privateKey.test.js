/**
 * TronChain: which private keys an import takes, and that a wallet an older
 * version made from an incomplete key signs with the key of its own address.
 * Uses the real TronWeb and throwaway keys.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/TronChain.privateKey.test.js
 */
import {TronWeb} from 'tronweb';
import {TronChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/TronChain';

jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getPremiumRPCUrl: jest.fn(() => ''),
  getRPCUrl: jest.fn(() => 'http://tron.test'),
}));
jest.mock('dok-wallet-blockchain-networks/service/tronScan', () => ({
  TronScan: {},
}));

const KEY = '4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318';
const ADDRESS = 'TE2H9hWjzYdwzDFRJfx9BFhr4MmjH1CHaz';
// Made by older versions from the key without its last character.
const SHORT_KEY = KEY.slice(0, -1);
const SHORT_KEY_ADDRESS = 'TLV7YgWaZCZKYnTLLpkprPQxHZp6wZP3jZ';

const chain = TronChain();
const tronWeb = new TronWeb({fullHost: 'http://tron.test'});

// A payment of 1 TRX of `from`, as a site asks for it.
const paymentOf = from => {
  const raw_data = {
    contract: [
      {
        type: 'TransferContract',
        parameter: {
          type_url: 'type.googleapis.com/protocol.TransferContract',
          value: {
            owner_address: tronWeb.address.toHex(from),
            to_address: tronWeb.address.toHex(ADDRESS),
            amount: 1000000,
          },
        },
      },
    ],
    ref_block_bytes: 'abcd',
    ref_block_hash: '0011223344556677',
    expiration: 1900000000000,
    timestamp: 1899999900000,
  };
  const {txJsonToPb, txPbToTxID, txPbToRawDataHex} = tronWeb.utils.transaction;
  const pb = txJsonToPb({raw_data});
  return {
    visible: false,
    txID: txPbToTxID(pb).replace(/^0x/, ''),
    raw_data,
    raw_data_hex: txPbToRawDataHex(pb).toLowerCase(),
  };
};

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('import', () => {
  it.each([
    ['64 characters', KEY],
    ['with 0x', `0x${KEY}`],
    ['with 0X', `0X${KEY}`],
    ['in capitals', KEY.toUpperCase()],
  ])('takes a whole key: %s', (_, privateKey) => {
    expect(chain.isValidPrivateKey({privateKey})).toBe(true);
    expect(chain.createWalletByPrivateKey({privateKey}).address).toBe(ADDRESS);
  });

  it.each([
    ['the last character missing', SHORT_KEY],
    ['the first character missing', KEY.slice(1)],
    ['two characters missing', KEY.slice(2)],
    ['half of it', KEY.slice(32)],
    ['a few letters', 'abc'],
    ['one character too many', `${KEY}a`],
    ['0x and one character missing', `0x${SHORT_KEY}`],
    ['another letter in it', `${SHORT_KEY}g`],
    ['zero', '0'.repeat(64)],
    ['nothing', ''],
    ['no text', undefined],
  ])('refuses a key with %s', (_, privateKey) => {
    expect(chain.isValidPrivateKey({privateKey})).toBe(false);
  });
});

describe('signing with a stored key', () => {
  // The addresses a message and a payment are signed by.
  const signersOf = async (privateKey, address) => {
    const {signature} = await chain.signMessage({
      signTypeData: 'hello',
      privateKey,
    });
    const {result} = await chain.signRawTransaction({
      payload: {transactionData: paymentOf(address)},
      privateKey,
    });
    return [
      await tronWeb.trx.verifyMessageV2('hello', signature),
      tronWeb.trx.ecRecover(result),
    ];
  };

  it('stays as it is for a whole key', async () => {
    expect(chain.createWalletByPrivateKey({privateKey: KEY})).toEqual({
      privateKey: KEY,
      address: ADDRESS,
    });
    expect(await signersOf(KEY, ADDRESS)).toEqual([ADDRESS, ADDRESS]);
  });

  it.each([
    ['too short', SHORT_KEY, SHORT_KEY_ADDRESS],
    ['one character too long', `${KEY}a`, ADDRESS],
  ])('is done for the address of a key that is %s', async (_, key, address) => {
    // A backup may hold such a wallet: it has to come back.
    expect(chain.createWalletByPrivateKey({privateKey: key})).toEqual({
      privateKey: key,
      address,
    });
    expect(await signersOf(key, address)).toEqual([address, address]);
  });
});
