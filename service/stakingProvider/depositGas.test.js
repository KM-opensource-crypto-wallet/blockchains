/**
 * A deposit the pool refuses must not be offered with a guessed fee: it would
 * fail on the network and cost the fee.
 *
 *   npx jest dok-wallet-blockchain-networks/service/stakingProvider/depositGas.test.js
 */
import {ethers} from 'ethers';
import {estimateDepositGas} from './depositGas';
import {mapleProvider} from './maple';
import {EvmStakingProvider} from './index';
import mapleRouterAbi from '../../abis/maple_syrup_router.json';

const OWNER = '0x1111111111111111111111111111111111111111';
const SPENDER = '0x2222222222222222222222222222222222222222';
const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
const selector = text => ethers.id(text).slice(0, 10);
const ALLOWANCE = selector('allowance(address,address)');
const word = value => ethers.toBeHex(value, 32);

// A node that answers eth_call by selector; `calls` keeps what was asked.
const fakeNode = answers => {
  const calls = [];
  const provider = new ethers.JsonRpcProvider('http://127.0.0.1:1', 1, {
    staticNetwork: true,
  });
  provider.send = async (method, params) => {
    calls.push({method, data: params?.[0]?.data});
    const key = `${method} ${params?.[0]?.data?.slice(0, 10)}`;
    const answer = answers[key] ?? answers[method];
    if (answer === undefined) {
      throw new Error(`no answer for ${key}`);
    }
    if (answer instanceof Error) {
      throw answer;
    }
    return answer;
  };
  return {provider, calls};
};
const revert = reason =>
  Object.assign(new Error('execution reverted'), {
    code: 'CALL_EXCEPTION',
    reason,
  });
const run = ({estimate, allowance}) =>
  estimateDepositGas({
    estimate,
    fallback: 275_000n,
    providerName: 'Morpho',
    contractAddress: USDC,
    owner: OWNER,
    spender: SPENDER,
    amountInWei: 1000n,
    walletSigner: fakeNode({[`eth_call ${ALLOWANCE}`]: allowance}).provider,
  });

describe('estimateDepositGas', () => {
  it('adds 10 % to what the node measured', async () => {
    expect(await run({estimate: async () => 100_000n})).toBe(110_000n);
  });

  it('takes the fixed limit while the node does not know the approval', async () => {
    expect(
      await run({
        estimate: async () => {
          throw revert('ERC20: transfer amount exceeds allowance');
        },
        allowance: word(999),
      }),
    ).toBe(275_000n);
  });

  it('refuses a deposit the pool does not take, with the reason', async () => {
    await expect(
      run({
        estimate: async () => {
          throw revert('supply cap reached');
        },
        allowance: word(1000),
      }),
    ).rejects.toMatchObject({
      message: expect.stringMatching(
        /^The Morpho pool does not accept this deposit now \(supply cap reached\)/,
      ),
      isPoolRefusal: true,
    });
  });

  // Behind one address the test run and the allowance come from two servers.
  it('takes the fixed limit when only the test run does not know the approval', async () => {
    expect(
      await run({
        estimate: async () => {
          throw revert('ERC20: transfer amount exceeds allowance');
        },
        allowance: word(1000),
      }),
    ).toBe(275_000n);
  });

  // ethers writes "missing revert data" for every one of these.
  it.each([
    'header not found',
    'rate limit exceeded',
    'Request timeout on the free tier',
    'missing trie node',
    'the method eth_estimateGas does not exist',
    'Internal error',
  ])('does not blame the pool when the node says "%s"', async message => {
    const {provider} = fakeNode({});
    const error = provider.getRpcError(
      {method: 'eth_estimateGas', params: [{to: SPENDER, data: '0x12345678'}]},
      {id: 1, error: {code: -32000, message}},
    );
    expect(error.code).toBe('CALL_EXCEPTION');
    await expect(
      run({
        estimate: async () => {
          throw error;
        },
        allowance: word(1000),
      }),
    ).rejects.toBe(error);
  });

  it('reads the refusal of a real answer', async () => {
    const {provider} = fakeNode({});
    for (const error of [
      {code: 3, message: 'execution reverted', data: '0x'},
      {code: -32000, message: 'execution reverted'},
    ]) {
      await expect(
        run({
          estimate: async () => {
            throw provider.getRpcError(
              {method: 'eth_estimateGas', params: [{to: SPENDER}]},
              {id: 1, error},
            );
          },
          allowance: word(1000),
        }),
      ).rejects.toMatchObject({isPoolRefusal: true});
    }
  });

  it.each([
    ['the node gives no answer', new Error('504 Gateway Timeout'), word(0)],
    ['the allowance cannot be read', revert(), new Error('timeout')],
  ])('goes to the next node when %s', async (_, error, allowance) => {
    await expect(
      run({
        estimate: async () => {
          throw error;
        },
        allowance,
      }),
    ).rejects.not.toHaveProperty('isPoolRefusal');
  });
});

describe('Maple', () => {
  const maple = new ethers.Interface(mapleRouterAbi);
  const sent = async isSyrupLender => {
    global.fetch = jest.fn(async (_, {body}) => ({
      json: async () =>
        body.includes('isSyrupLender')
          ? {data: {account: {isSyrupLender}}}
          : {
              data: {
                getPoolSignature: {
                  bitmap: '1',
                  deadline: '1800000000',
                  v: 0,
                  r: '11'.repeat(32),
                  s: '22'.repeat(32),
                },
              },
            },
    }));
    const {provider, calls} = fakeNode({eth_estimateGas: '0x186a0'});
    const answer = await mapleProvider.getEstimateFeeForStaking({
      from: OWNER,
      amountInWei: 1000n,
      contractAddress: USDC,
      walletSigner: new ethers.VoidSigner(OWNER, provider),
    });
    expect(answer.estimateGas).toBe(110_000n);
    return maple.parseTransaction({
      data: calls.find(({method}) => method === 'eth_estimateGas').data,
    }).name;
  };
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  it('measures the call that is really sent', async () => {
    expect(await sent(true)).toBe('deposit');
    expect(await sent(false)).toBe('authorizeAndDeposit');
  });
});

describe('the list of providers', () => {
  const VAULT = {
    [selector('totalAssets()')]: 5_000_000n,
    [selector('totalSupply()')]: 5_000_000n,
    [selector('balanceOf(address)')]: 2_000_000n,
    [selector('convertToAssets(uint256)')]: 2_000_000n,
    [selector('convertToExitAssets(uint256)')]: 2_000_000n,
  };
  const read = async answers => {
    const list = await EvmStakingProvider.getlistOfProviders({
      contractAddress: USDC,
      walletAddress: OWNER,
      evmProvider: fakeNode(answers).provider,
    });
    return Object.fromEntries(list.map(item => [item.name, item]));
  };
  const realFetch = global.fetch;
  beforeEach(() => {
    ['warn', 'error', 'log'].forEach(name =>
      jest.spyOn(console, name).mockImplementation(() => {}),
    );
    // The side servers (yearly rate, rewards) are down.
    global.fetch = jest.fn(async () => {
      throw new Error('Network request failed');
    });
  });
  afterEach(() => {
    jest.restoreAllMocks();
    global.fetch = realFetch;
  });

  it('shows a deposit also when the server with the yearly rate is down', async () => {
    const list = await read(
      Object.fromEntries(
        Object.entries(VAULT).map(([key, value]) => [
          `eth_call ${key}`,
          word(value),
        ]),
      ),
    );
    for (const name of ['Morpho', 'Maple']) {
      expect(list[name]).toMatchObject({
        stakedAmount: '2.0',
        apy: '0% APY',
      });
      expect(list[name].isUnread).toBeUndefined();
    }
  });

  it('marks a provider that could not be read', async () => {
    const list = await read({eth_call: new Error('timeout')});
    expect(Object.values(list).every(({isUnread}) => isUnread)).toBe(true);
  });
});
