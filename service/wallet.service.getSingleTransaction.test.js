/**
 * What the chain says about one transaction, on its way to the page.
 *
 *   npx jest dok-wallet-blockchain-networks/service/wallet.service.getSingleTransaction.test.js
 */
import {getCoin} from 'dok-wallet-blockchain-networks/cryptoChain';
import {getSingleTransaction} from 'dok-wallet-blockchain-networks/service/wallet.service';

jest.mock('dok-wallet-blockchain-networks/cryptoChain', () => ({
  getCoin: jest.fn(),
}));

const USDC = {
  type: 'token',
  chain_name: 'ethereum',
  symbol: 'USDC',
  decimal: '6',
  contractAddress: '0xToken',
  currencyRate: '1',
};
const lookup = async data => {
  getCoin.mockResolvedValue({getTransaction: async () => ({data})});
  return getSingleTransaction({customRpc: {}}, USDC, {clientId: 'w1'}, '0xabc');
};

it('works out the amount of a transfer', async () => {
  const {data} = await lookup({link: '0xabc', amount: '25500000'});
  expect(data).toMatchObject({link: '0xabc', amount: '25.5'});
  expect(data.totalCourse).toBeDefined();
});

it('passes a status without an amount on as it is', async () => {
  const data = {isStatusOnly: true, link: '0xabc', status: 'SUCCESS'};
  expect(await lookup(data)).toEqual({data});
  expect(await lookup(null)).toEqual({data: null});
});
