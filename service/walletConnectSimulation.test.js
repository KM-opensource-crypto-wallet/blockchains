/**
 * fetchWalletConnectSimulation: picks the chain's simulation by method, never
 * blocks longer than 8 s, and tells "this network has no preview"
 * (unavailable) apart from "the nodes did not answer" (failed). Display only.
 */
import bscUsdt from 'dok-wallet-blockchain-networks/helper/__fixtures__/simulation/evm-bsc-usdt-transfer.json';
import solUsdc from 'dok-wallet-blockchain-networks/helper/__fixtures__/simulation/solana-usdc-transfer.json';
import tronUsdt from 'dok-wallet-blockchain-networks/helper/__fixtures__/simulation/tron-usdt-transfer.json';

const mockEvm = {simulateWalletConnectCalls: jest.fn(), getContract: jest.fn()};
const mockSolana = {simulateWalletConnectTransactions: jest.fn()};
const mockTron = {
  simulateWalletConnectTransaction: jest.fn(),
  getContract: jest.fn(),
};

jest.mock('dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain', () => ({
  EVMChain: jest.fn(() => mockEvm),
}));
jest.mock(
  'dok-wallet-blockchain-networks/cryptoChain/chains/SolanaChain',
  () => ({
    SolanaChain: jest.fn(() => mockSolana),
  }),
);
jest.mock(
  'dok-wallet-blockchain-networks/cryptoChain/chains/TronChain',
  () => ({
    TronChain: jest.fn(() => mockTron),
  }),
);
jest.mock('services/logger', () => ({logger: {info: jest.fn()}}));
jest.mock('dok-wallet-blockchain-networks/service/catalogTokens', () => ({
  findCatalogTokens: jest.fn(async () => ({})),
}));

const {
  fetchWalletConnectSimulation,
  WALLET_CONNECT_SIMULATION_TIMEOUT_MS,
} = require('dok-wallet-blockchain-networks/service/walletConnectSimulation');
const {logger} = require('services/logger');
const {
  findCatalogTokens,
} = require('dok-wallet-blockchain-networks/service/catalogTokens');
const {
  EVMChain,
} = require('dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain');

const BSC_SENDER = '0x8894E0a0c962CB723c1976a4421c95949bE2D4E3';
const BSC_USDT = '0x55d398326f99059ff775485246999027b3197955';
const evmTx = {
  ...bscUsdt.request,
  value: '0x0',
  gasLimit: '0x5208',
  chainId: 56,
};
const evmRequest = {
  requestId: 41,
  method: 'eth_sendTransaction',
  chainName: 'binance_smart_chain',
  evmTx,
  account: BSC_SENDER,
  knownContracts: [BSC_USDT],
};

beforeEach(() => {
  jest.clearAllMocks();
  mockEvm.getContract.mockResolvedValue({
    name: 'Token',
    symbol: 'TKN',
    decimals: 18n,
  });
});

it('has an 8 second limit', () => {
  expect(WALLET_CONNECT_SIMULATION_TIMEOUT_MS).toBe(8000);
});

it('answers unavailable without a network call for a message signature', async () => {
  await expect(
    fetchWalletConnectSimulation({
      requestId: 1,
      method: 'personal_sign',
      chainName: 'ethereum',
      account: BSC_SENDER,
    }),
  ).resolves.toEqual({
    requestId: 1,
    state: 'unavailable',
    result: null,
    tokenMeta: {},
  });
  expect(EVMChain).not.toHaveBeenCalled();
});

it('simulates an EVM transaction with only from, to, data and value', async () => {
  mockEvm.simulateWalletConnectCalls.mockResolvedValue(bscUsdt.answer.result);
  const simulation = await fetchWalletConnectSimulation({
    ...evmRequest,
    customRpcUrl: 'https://my-node.test',
  });
  expect(EVMChain).toHaveBeenCalledWith(
    'binance_smart_chain',
    undefined,
    'https://my-node.test',
  );
  expect(mockEvm.simulateWalletConnectCalls).toHaveBeenCalledWith({
    from: evmTx.from,
    calls: [{from: evmTx.from, to: evmTx.to, data: evmTx.data, value: '0x0'}],
  });
  expect(simulation).toEqual({
    requestId: 41,
    state: 'ready',
    result: {
      status: 'success',
      error: null,
      changes: [
        {
          asset: {type: 'erc20', contract: BSC_USDT},
          delta: '-1000000000000000000',
        },
      ],
    },
    tokenMeta: {},
  });
});

it('simulates every call of a wallet_sendCalls batch from the account', async () => {
  mockEvm.simulateWalletConnectCalls.mockResolvedValue([
    {calls: [{status: '0x1', logs: []}]},
  ]);
  const evmBatch = {
    from: BSC_SENDER,
    chainId: '0x38',
    calls: [
      {to: BSC_USDT, data: '0x01', value: '0x0'},
      {to: evmTx.to, data: '0x', value: '0x5'},
    ],
  };
  await fetchWalletConnectSimulation({
    ...evmRequest,
    method: 'wallet_sendCalls',
    evmTx: undefined,
    evmBatch,
  });
  expect(mockEvm.simulateWalletConnectCalls).toHaveBeenCalledWith({
    from: BSC_SENDER,
    calls: evmBatch.calls.map(call => ({from: BSC_SENDER, ...call})),
  });
});

it('answers unavailable when no node of the chain can simulate', async () => {
  mockEvm.simulateWalletConnectCalls.mockResolvedValue(null);
  await expect(fetchWalletConnectSimulation(evmRequest)).resolves.toMatchObject(
    {
      requestId: 41,
      state: 'unavailable',
      result: null,
    },
  );
});

it('treats a node failure as failed, not reverted', async () => {
  mockEvm.simulateWalletConnectCalls.mockRejectedValue(
    new Error('rate limited'),
  );
  await expect(fetchWalletConnectSimulation(evmRequest)).resolves.toMatchObject(
    {
      state: 'failed',
      result: null,
    },
  );
});

it('gives up after 8 s with failed', async () => {
  jest.useFakeTimers();
  try {
    mockEvm.simulateWalletConnectCalls.mockReturnValue(new Promise(() => {}));
    const pending = fetchWalletConnectSimulation(evmRequest);
    await jest.advanceTimersByTimeAsync(7999);
    let settled = false;
    pending.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toMatchObject({
      requestId: 41,
      state: 'failed',
    });
  } finally {
    jest.useRealTimers();
  }
});

it('keeps a simulated failure as a ready result with status reverted', async () => {
  mockEvm.simulateWalletConnectCalls.mockResolvedValue([
    {
      calls: [
        {status: '0x0', logs: [], error: {message: 'execution reverted'}},
      ],
    },
  ]);
  await expect(fetchWalletConnectSimulation(evmRequest)).resolves.toMatchObject(
    {
      state: 'ready',
      result: {status: 'reverted', error: 'execution reverted', changes: []},
    },
  );
});

it("answers unreadable, not ready, when the node's answer cannot be read", async () => {
  const word = hex => `0x${hex.padStart(64, '0')}`;
  mockEvm.simulateWalletConnectCalls.mockResolvedValue([
    {
      calls: [
        {
          status: '0x1',
          logs: [
            {
              address: '0x3333333333333333333333333333333333333333',
              topics: [
                '0x4a39dc06d4c0dbc64b70af90fd698a233a518aa5d07e595d983b8c0526c8f7fb',
                word('1'),
                word('2'),
                word('3'),
              ],
              data: '0x1234',
            },
          ],
        },
      ],
    },
  ]);
  await expect(fetchWalletConnectSimulation(evmRequest)).resolves.toEqual({
    requestId: 41,
    state: 'unreadable',
    result: null,
    tokenMeta: {},
  });
});

it('reads names and decimals only for unknown tokens, at most five', async () => {
  const TRANSFER =
    '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
  const word = hex => `0x${hex.replace(/^0x/, '').padStart(64, '0')}`;
  const contracts = [
    BSC_USDT,
    ...[1, 2, 3, 4, 5, 6].map(i => `0x${String(i).repeat(40)}`),
  ];
  mockEvm.simulateWalletConnectCalls.mockResolvedValue([
    {
      calls: [
        {
          status: '0x1',
          logs: contracts.map(address => ({
            address,
            topics: [TRANSFER, word('99'), word(BSC_SENDER)],
            data: word('1'),
          })),
        },
      ],
    },
  ]);
  mockEvm.getContract.mockImplementation(async ({contractAddress}) => {
    if (contractAddress === contracts[2]) {
      throw new Error('not a token');
    }
    return {name: 'Token', symbol: 'TKN', decimals: 6n};
  });
  const {tokenMeta} = await fetchWalletConnectSimulation(evmRequest);
  expect(mockEvm.getContract).toHaveBeenCalledTimes(5);
  expect(mockEvm.getContract).not.toHaveBeenCalledWith({
    contractAddress: BSC_USDT,
  });
  expect(Object.keys(tokenMeta)).toEqual([
    contracts[1],
    contracts[3],
    contracts[4],
    contracts[5],
  ]);
  expect(tokenMeta[contracts[1]]).toEqual({
    name: 'Token',
    symbol: 'TKN',
    decimals: 6,
  });
});

it('names an unknown token from our coin list, keeping the decimals the chain reports', async () => {
  const TRANSFER =
    '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
  const word = hex => `0x${hex.replace(/^0x/, '').padStart(64, '0')}`;
  const listed = `0x${'7'.repeat(40)}`;
  const other = `0x${'8'.repeat(40)}`;
  mockEvm.simulateWalletConnectCalls.mockResolvedValue([
    {
      calls: [
        {
          status: '0x1',
          logs: [listed, other].map(address => ({
            address,
            topics: [TRANSFER, word('99'), word(BSC_SENDER)],
            data: word('1'),
          })),
        },
      ],
    },
  ]);
  findCatalogTokens.mockResolvedValueOnce({
    [listed]: {name: 'Listed', symbol: 'LST', decimals: 18, icon: 'lst.png'},
  });
  mockEvm.getContract.mockResolvedValue({
    name: 'Chain',
    symbol: 'CHN',
    decimals: 6n,
  });
  const {tokenMeta} = await fetchWalletConnectSimulation(evmRequest);
  expect(findCatalogTokens).toHaveBeenCalledWith({
    chainName: evmRequest.chainName,
    contracts: [listed, other],
  });
  expect(tokenMeta).toEqual({
    [listed]: {
      name: 'Listed',
      symbol: 'LST',
      decimals: 6,
      icon: 'lst.png',
      listed: true,
    },
    [other]: {name: 'Chain', symbol: 'CHN', decimals: 6},
  });
});

it('names an unknown Solana token from our coin list', async () => {
  const item = {
    addresses: solUsdc.request.addresses,
    pre: solUsdc.preAnswer.result.value,
    post: solUsdc.simulateAnswer.result.value.accounts,
    err: null,
    feeLamports: '5000',
    feePayer: solUsdc.request.payer,
  };
  mockSolana.simulateWalletConnectTransactions.mockResolvedValue([item]);
  findCatalogTokens.mockImplementationOnce(async ({contracts}) => ({
    [contracts[0]]: {
      name: 'USD Coin',
      symbol: 'USDC',
      decimals: 6,
      icon: 'usdc.png',
    },
  }));
  const simulation = await fetchWalletConnectSimulation({
    requestId: 'a',
    method: 'solana_signTransaction',
    chainName: 'solana',
    signTypeData: {transaction: 'AAA'},
    account: solUsdc.request.payer,
  });
  const mint = simulation.result.changes.find(
    change => change.asset.type === 'spl',
  ).asset.contract;
  expect(findCatalogTokens).toHaveBeenCalledWith({
    chainName: 'solana',
    contracts: [mint],
  });
  expect(simulation.tokenMeta).toEqual({
    [mint]: {
      name: 'USD Coin',
      symbol: 'USDC',
      decimals: 6,
      icon: 'usdc.png',
      listed: true,
    },
  });
});

it('simulates Solana transactions and passes the account', async () => {
  const item = {
    addresses: solUsdc.request.addresses,
    pre: solUsdc.preAnswer.result.value,
    post: solUsdc.simulateAnswer.result.value.accounts,
    err: null,
    feeLamports: '5000',
    feePayer: solUsdc.request.payer,
  };
  mockSolana.simulateWalletConnectTransactions.mockResolvedValue([item]);
  const account = solUsdc.request.payer;
  const simulation = await fetchWalletConnectSimulation({
    requestId: 'a',
    method: 'solana_signAllTransactions',
    chainName: 'solana',
    signTypeData: {transactions: ['AAA', 'BBB']},
    account,
  });
  expect(mockSolana.simulateWalletConnectTransactions).toHaveBeenCalledWith({
    transactions: ['AAA', 'BBB'],
    account,
  });
  expect(simulation.state).toBe('ready');
  expect(simulation.result.changes[1].delta).toBe('-1000000');
});

it('simulates a Tron contract call', async () => {
  mockTron.simulateWalletConnectTransaction.mockResolvedValue(tronUsdt.answer);
  mockTron.getContract.mockResolvedValue({
    name: 'Tether USD',
    symbol: 'USDT',
    decimals: 6,
  });
  const transaction = {
    visible: true,
    raw_data: {
      contract: [
        {type: 'TriggerSmartContract', parameter: {value: tronUsdt.request}},
      ],
    },
  };
  const simulation = await fetchWalletConnectSimulation({
    requestId: 'b',
    method: 'tron_signTransaction',
    chainName: 'tron',
    signTypeData: transaction,
    account: tronUsdt.request.owner_address,
    knownContracts: [],
  });
  expect(mockTron.simulateWalletConnectTransaction).toHaveBeenCalledWith({
    transaction,
  });
  expect(simulation.state).toBe('ready');
  expect(simulation.result.changes).toEqual([
    {
      asset: {type: 'trc20', contract: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'},
      delta: '-1000000',
    },
  ]);
  expect(simulation.tokenMeta).toEqual({
    TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t: {
      name: 'Tether USD',
      symbol: 'USDT',
      decimals: 6,
    },
  });
});

it('reads a plain Tron send without a node answer', async () => {
  mockTron.simulateWalletConnectTransaction.mockResolvedValue({});
  const transaction = {
    visible: true,
    raw_data: {
      contract: [
        {
          type: 'TransferContract',
          parameter: {
            value: {
              owner_address: tronUsdt.request.owner_address,
              to_address: 'TVNLtx5mRE9VoKybXCAW17oS3qpoN6yPW5',
              amount: 7,
            },
          },
        },
      ],
    },
  };
  const simulation = await fetchWalletConnectSimulation({
    requestId: 'c',
    method: 'tron_sendTransaction',
    chainName: 'tron',
    signTypeData: transaction,
    account: tronUsdt.request.owner_address,
  });
  expect(simulation.result.changes).toEqual([
    {asset: {type: 'native', contract: null}, delta: '-7'},
  ]);
});

it('logs only the chain, method, state, status and time', async () => {
  mockEvm.simulateWalletConnectCalls.mockResolvedValue(bscUsdt.answer.result);
  await fetchWalletConnectSimulation(evmRequest);
  expect(logger.info).toHaveBeenCalledTimes(1);
  const [message, attrs] = logger.info.mock.calls[0];
  expect(message).toBe('walletconnect.simulation');
  expect(Object.keys(attrs).sort()).toEqual([
    'chain',
    'method',
    'ms',
    'state',
    'status',
  ]);
  expect(attrs).toMatchObject({
    chain: 'binance_smart_chain',
    method: 'eth_sendTransaction',
    state: 'ready',
    status: 'success',
  });
});
