/**
 * TonScan.getTokenDecimals reads a token's decimals from the index: from its
 * contract, from the file the contract links to, or the TEP-64 default (9).
 * The answers are cut down from toncenter's /api/v3/jetton/masters.
 *
 *   npx jest dok-wallet-blockchain-networks/service/tonScan.decimals.test.js
 */
import {TonScan} from 'dok-wallet-blockchain-networks/service/tonScan';
import {TonScanAPI} from 'dok-wallet-blockchain-networks/config/tonScan';

jest.mock('dok-wallet-blockchain-networks/config/tonScan', () => ({
  TonScanAPI: {get: jest.fn()},
}));

const answer = (content, file) => ({
  data: {
    jetton_masters: [{address: '0:AB', jetton_content: content}],
    metadata: {'0:AB': {is_indexed: true, token_info: [file]}},
  },
});

it.each([
  [
    'in the contract',
    answer({decimals: '6', uri: 'https://x'}, {valid: true}),
    6,
  ],
  ['0 in the contract', answer({decimals: '0'}, {valid: true}), 0],
  [
    'in the linked file',
    answer({uri: 'https://x'}, {valid: true, extra: {decimals: 4}}),
    4,
  ],
  [
    'left out in the linked file',
    answer({uri: 'https://x'}, {valid: true, extra: {}}),
    9,
  ],
  ['left out in the contract', answer({symbol: 'X'}, {valid: true}), 9],
  [
    'in a file that could not be read',
    answer({uri: 'https://x'}, {valid: false}),
    null,
  ],
  ['the index has read nothing of', answer(null, undefined), null],
  ['of an empty contract answer', answer({}, {valid: false}), null],
  ['of an empty text', answer({decimals: '', symbol: 'X'}, undefined), 9],
  ['that are no number', answer({decimals: 'six'}, undefined), null],
  ['of a token the index does not know', {data: {jetton_masters: []}}, null],
])('decimals %s', async (_, response, expected) => {
  TonScanAPI.get.mockResolvedValueOnce(response);
  expect(await TonScan.getTokenDecimals({contractAddress: 'EQ'})).toBe(
    expected,
  );
});

it('gives null when the index does not answer', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  TonScanAPI.get.mockRejectedValueOnce(new Error('timeout'));
  expect(await TonScan.getTokenDecimals({contractAddress: 'EQ'})).toBeNull();
});
