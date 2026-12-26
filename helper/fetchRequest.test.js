/**
 * fetchRequest puts the reason a node gives into the error. A body without a
 * text must not hide the real error.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/fetchRequest.test.js
 */
import axios from 'axios';
import {fetchRequest} from 'dok-wallet-blockchain-networks/helper';

const failWith = async data => {
  jest.spyOn(axios, 'request').mockRejectedValue(
    Object.assign(new Error('Request failed with status code 400'), {
      response: {status: 400, data},
    }),
  );
  return fetchRequest('https://node.test').catch(error => error);
};
afterEach(() => jest.restoreAllMocks());

it.each([
  [{error: {message: 'no such block'}}, 'no such block (status 400)'],
  [{message: 'account not found'}, 'account not found (status 400)'],
  ['  bad gateway ', 'bad gateway (status 400)'],
])('shows the reason of %j', async (data, message) => {
  const error = await failWith(data);
  expect(error.message).toBe(message);
  expect(error.response.status).toBe(400);
});

it.each([[{error: {code: 3}}], [{code: 5}], [{message: ['a']}], [undefined]])(
  'keeps the first error for %j',
  async data => {
    const error = await failWith(data);
    expect(error.message).toBe('Request failed with status code 400');
    expect(error.response.status).toBe(400);
  },
);
