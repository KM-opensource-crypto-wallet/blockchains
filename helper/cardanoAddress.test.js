import {bech32} from 'bech32';
import {isValidCardanoAddress} from 'dok-wallet-blockchain-networks/helper/cardanoAddress';

// Mainnet addresses of every Shelley payment type, from the CIP-19 test
// vectors.
const BASE =
  'addr1qx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3n0d3vllmyqwsx5wktcd8cc3sq835lu7drv2xwl2wywfgse35a3x';
const VALID = [
  ['base (key, key)', BASE],
  [
    'base (script, key)',
    'addr1z8phkx6acpnf78fuvxn0mkew3l0fd058hzquvz7w36x4gten0d3vllmyqwsx5wktcd8cc3sq835lu7drv2xwl2wywfgs9yc0hh',
  ],
  [
    'base (key, script)',
    'addr1yx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzerkr0vd4msrxnuwnccdxlhdjar77j6lg0wypcc9uar5d2shs2z78ve',
  ],
  [
    'base (script, script)',
    'addr1x8phkx6acpnf78fuvxn0mkew3l0fd058hzquvz7w36x4gt7r0vd4msrxnuwnccdxlhdjar77j6lg0wypcc9uar5d2shskhj42g',
  ],
  [
    'pointer (key)',
    'addr1gx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer5pnz75xxcrzqf96k',
  ],
  [
    'pointer (script)',
    'addr128phkx6acpnf78fuvxn0mkew3l0fd058hzquvz7w36x4gtupnz75xxcrtw79hu',
  ],
  [
    'enterprise (key)',
    'addr1vx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzers66hrl8',
  ],
  [
    'enterprise (script)',
    'addr1w8phkx6acpnf78fuvxn0mkew3l0fd058hzquvz7w36x4gtcyjy7wx',
  ],
];

// An address with this header byte and these bytes after it.
const encode = (header, rest, prefix = 'addr') =>
  bech32.encode(
    prefix,
    bech32.toWords(Uint8Array.from([header, ...rest])),
    1023,
  );
const HASH = new Array(28).fill(7);

describe('isValidCardanoAddress', () => {
  it.each(VALID)('accepts a %s address', (_type, address) => {
    expect(isValidCardanoAddress(address)).toBe(true);
  });

  it.each([
    [
      'a wrong checksum',
      `${BASE.slice(0, -1)}${BASE.endsWith('x') ? 'y' : 'x'}`,
    ],
    ['characters outside bech32', `addr1${'b'.repeat(58)}`],
    ['letters in upper case', BASE.toUpperCase()],
    [
      'a stake address',
      'stake1uyehkck0lajq8gr28t9uxnuvgcqrc6070x3k9r8048z8y5gh6ffgw',
    ],
    ['a testnet address', encode(0x60, HASH, 'addr_test')],
    ['a testnet header under the mainnet prefix', encode(0x60, HASH)],
    ['an enterprise address one byte short', encode(0x61, HASH.slice(1))],
    ['a base address one byte long', encode(0x01, [...HASH, ...HASH, 7])],
    ['a pointer address cut short', encode(0x41, [...HASH, 0x81])],
    ['an unknown address type', encode(0x91, HASH)],
    [
      'a Byron address',
      'Ae2tdPwUPEZFRbyhz3cpfC2CumGzNkFBN2L42rcUc2yjQpEkxDbkPodpMAi',
    ],
    ['nothing', ''],
    ['not a string', 42],
  ])('refuses %s', (_case, address) => {
    expect(isValidCardanoAddress(address)).toBe(false);
  });
});
