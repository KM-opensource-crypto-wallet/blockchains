import {isUnusedSegwitAddress} from './segwitAddress';

/**
 *   npx jest dok-wallet-blockchain-networks/helper/segwitAddress.test.js
 */
const BODY = 'qurswpc8qurswpc8qurswpc8qurswpc8qurswpc8qurswpc8qurs';

it.each([
  ['version 2', `bc1z${BODY}c3hgeh`],
  ['version 16', `bc1s${BODY}nnyqlw`],
  ['version 2 of Litecoin', `ltc1z${BODY}m4ecrj`],
  ['capitals', `BC1Z${BODY}C3HGEH`.toUpperCase()],
  ['spaces around it', ` bc1z${BODY}c3hgeh `],
])('nobody owns coins there: %s', (_, address) => {
  expect(isUnusedSegwitAddress(address)).toBe(true);
});

it.each([
  ['Taproot', `bc1p${BODY}svw8hu`],
  ['version 0', 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4'],
  ['an old Bitcoin address', '1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2'],
  // The letters of an "L…" address can be the prefix of a SegWit one.
  ['an old Litecoin address', 'LTC1zq5WmYb3kTn8RfHcVdJxPsE7v14L3C'],
  ['an address of another network', `sp1y${BODY}20fz0f`],
  ['nothing', undefined],
])('is in use, or no SegWit address: %s', (_, address) => {
  expect(isUnusedSegwitAddress(address)).toBe(false);
});
