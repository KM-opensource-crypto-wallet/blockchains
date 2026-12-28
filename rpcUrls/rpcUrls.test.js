/**
 * The server list: a failed try rejects, so the caller asks again, and it
 * never holds the next one back.
 */
jest.mock('dok-wallet-blockchain-networks/service/dokApi', () => ({
  fetchRpcUrls: jest.fn(),
}));

import {fetchRpcUrls} from 'dok-wallet-blockchain-networks/service/dokApi';
import {
  fetchRPCUrl,
  getFreeRPCUrl,
  getRPCUrl,
} from 'dok-wallet-blockchain-networks/rpcUrls/rpcUrls';

it('asks again right after a failed try', async () => {
  const builtIn = getRPCUrl('ethereum');
  fetchRpcUrls.mockRejectedValueOnce(new Error('Network Error'));
  await expect(fetchRPCUrl()).rejects.toThrow('Network Error');
  expect(getRPCUrl('ethereum')).toBe(builtIn);

  fetchRpcUrls.mockResolvedValueOnce({
    data: {
      url: {ethereum: 'https://node.example'},
      free_url: {ethereum: ['https://free.example', 'http://plain.example']},
    },
  });
  await fetchRPCUrl();
  expect(getRPCUrl('ethereum')).toBe('https://node.example');
  expect(getFreeRPCUrl('ethereum')).toEqual(['https://free.example']);
});

it.each([undefined, null, [], '<html>'])(
  'an answer without a list (%p) is a failure and changes nothing',
  async data => {
    const before = getRPCUrl('ethereum');
    fetchRpcUrls.mockResolvedValueOnce({data});
    await expect(fetchRPCUrl()).rejects.toThrow('The server sent no node list');
    expect(getRPCUrl('ethereum')).toBe(before);
  },
);
