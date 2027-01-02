/**
 * Maple keeps the shares of an unstaking in its queue until it pays out.
 *
 *   npx jest dok-wallet-blockchain-networks/service/stakingProvider/maple.test.js
 */
import {AbiCoder, Interface} from 'ethers';
import {EvmStakingProvider} from 'dok-wallet-blockchain-networks/service/stakingProvider';
import {mapleProvider} from 'dok-wallet-blockchain-networks/service/stakingProvider/maple';

const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
const USER = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
const MANAGER = '0x7aD5fFa5fdF509E30186F4609c2f6269f4B6158F';
const QUEUE = '0x1bc47a0Dd0FdaB96E9eF982fdf1F34DC6207cfE3';
const abi = new Interface([
  'function manager() view returns (address)',
  'function withdrawalManager() view returns (address)',
  'function userEscrowedShares(address) view returns (uint256)',
  'function balanceOf(address) view returns (uint256)',
  'function totalAssets() view returns (uint256)',
  'function convertToExitAssets(uint256) view returns (uint256)',
]);

const nodeWith = waitingShares => ({
  provider: true,
  call: async ({to, data}) => {
    const {name, args} = abi.parseTransaction({data});
    const answers = {
      manager: MANAGER,
      withdrawalManager: to === MANAGER && QUEUE,
      userEscrowedShares: to === QUEUE && args[0] === USER && waitingShares,
      balanceOf: 0n,
      totalAssets: 9_000_000n,
      convertToExitAssets: name === 'convertToExitAssets' && args[0] * 2n,
    };
    const type = /manager/i.test(name) ? 'address' : 'uint256';
    return AbiCoder.defaultAbiCoder().encode([type], [answers[name]]);
  },
});

const read = evmProvider =>
  mapleProvider.fetchData({
    evmProvider,
    contractAddress: USDC,
    walletAddress: USER,
    tokenDecimals: 6,
  });

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  global.fetch = jest.fn(async () => ({
    json: async () => ({data: {poolV2: {weeklyApy: '1'}}}),
  }));
});
afterEach(() => jest.restoreAllMocks());

it('tells what an unstaking will still pay out', async () => {
  expect(await read(nodeWith(1_250_000n))).toMatchObject({
    stakedAmountRaw: '0',
    waitingAmount: '2500000',
  });
});

it('tells when nothing is waiting', async () => {
  expect((await read(nodeWith(0n))).waitingAmount).toBe('0');
});

it('still shows the deposit when the queue cannot be read', async () => {
  const node = nodeWith(0n);
  const call = async tx => {
    if (tx.to === QUEUE) {
      throw new Error('timeout');
    }
    return node.call(tx);
  };
  expect(await read({...node, call})).toMatchObject({
    stakedAmountRaw: '0',
    waitingAmount: null,
  });
});

it('hands the amount on with the list of providers', async () => {
  const list = await EvmStakingProvider.getlistOfProviders({
    contractAddress: USDC,
    walletAddress: USER,
    tokenDecimals: 6,
    evmProvider: nodeWith(1_250_000n),
  });
  expect(list.find(item => item.name === 'Maple').waitingAmount).toBe(
    '2500000',
  );
});

// The coin list names the decimals as text.
it('reads a coin whose decimals are text', async () => {
  const list = await EvmStakingProvider.getlistOfProviders({
    contractAddress: USDC,
    walletAddress: USER,
    tokenDecimals: '6',
    evmProvider: nodeWith(1_250_000n),
  });
  expect(list.find(item => item.name === 'Maple')).toMatchObject({
    totalStaked: '9.0',
    waitingAmount: '2500000',
  });
});
