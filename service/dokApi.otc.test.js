/**
 * An OTC request the server does not take must say so: a page that hears
 * nothing looks as if it had been sent.
 *
 *   npx jest dok-wallet-blockchain-networks/service/dokApi.otc.test.js
 */
import {DokApi} from 'dok-wallet-blockchain-networks/config/dokApi';
import {addOTC} from 'dok-wallet-blockchain-networks/service/dokApi';

jest.mock('dok-wallet-blockchain-networks/config/dokApi', () => ({
  DokApi: {post: jest.fn()},
}));
jest.mock('uuid', () => ({v4: () => 'uuid'}));

beforeEach(() => jest.spyOn(console, 'error').mockImplementation(() => {}));
afterEach(() => jest.restoreAllMocks());

const failWith = response =>
  DokApi.post.mockRejectedValue(Object.assign(new Error('failed'), {response}));

it('says that the request arrived', async () => {
  DokApi.post.mockResolvedValue({status: 200, data: {id: 1}});
  await expect(addOTC({})).resolves.toEqual({status: 200, data: {id: 1}});
});

it('tells which field the server does not take', async () => {
  failWith({status: 400, data: {message: 'email is not valid'}});
  await expect(addOTC({})).resolves.toEqual({
    status: 400,
    error: 'email is not valid',
  });
});

it.each([
  ['no answer', undefined],
  ['an error of the server', {status: 500, data: {message: 'Mongo timeout'}}],
  ['a refusal without a text', {status: 400, data: {message: {a: 1}}}],
])('shows its own text for %s', async (_, response) => {
  failWith(response);
  expect((await addOTC({})).error).toMatch(/^Your request could not be sent/);
});
