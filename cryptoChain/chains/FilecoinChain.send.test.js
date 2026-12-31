/**
 * FilecoinChain.send: a payment is signed once with the nonce the user saw,
 * and every node gets the same signed message. The fee estimate holds what
 * the network keeps back, so Max leaves enough.
 *
 * Runner: node-env jest config (same as SolanaChain.signAllTransactions).
 */
import BigNumber from 'bignumber.js';
import {LotusClient, MnemonicWalletProvider} from 'filecoin.js';
import {HDNodeWallet} from 'ethers';
import {FilecoinChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/FilecoinChain';

jest.mock('dok-wallet-blockchain-networks/config/config', () => ({
  IS_SANDBOX: false,
}));
jest.mock('dok-wallet-blockchain-networks/helper', () => {
  const mockBigNumber = require('bignumber.js');
  return {
    getExplorerTxUrl: () => '',
    parseBalance: (amount, decimals) =>
      new mockBigNumber(amount).shiftedBy(-decimals).toFixed(),
    convertToSmallAmount: (amount, decimals) =>
      new mockBigNumber(amount).shiftedBy(decimals).toFixed(0),
  };
});
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getFreeRPCUrl: () => ['A', 'B'],
}));
jest.mock('dok-wallet-blockchain-networks/service/filScan', () => ({
  FilScan: {
    getTransactionFees: async () => ({baseFee: '100', gasUsed: '500000'}),
  },
}));

// What each node answers, by JSON-RPC method.
let mockNodes;
jest.mock('filecoin.js', () => {
  // The ready-made bundle, which both apps load. It expects a browser's global.
  global.window = global.window ?? global;
  global.self = global.self ?? global;
  const actual = jest.requireActual('filecoin.js/builds/bundle/filecoin.js');
  return {
    ...actual,
    HttpJsonRpcConnector: class {
      constructor(node) {
        this.node = node;
      }
      async request({method, params}) {
        return mockNodes[this.node](method.split('.').pop(), params);
      }
      async connect() {}
      async disconnect() {}
      on() {}
    },
  };
});

const PHRASE =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const TO = 'f1abjxfbp274xpdqcpuaykwkfb43omjotacm2p3za';
const GAS = {gasLimit: 1000000, gasFeeCap: '1000', gasPremium: '100'};

let from;
let pushed;
let nextNonce;
const node =
  (name, push = message => ({'/': `cid-${message.Nonce}`})) =>
  (method, params) => {
    if (method === 'MpoolGetNonce') {
      return nextNonce();
    }
    if (method === 'MpoolPush') {
      pushed.push({name, signed: params[0]});
      return push(params[0].Message);
    }
    if (method === 'GasEstimateMessageGas') {
      return {
        ...params[0],
        GasLimit: GAS.gasLimit,
        GasFeeCap: GAS.gasFeeCap,
        GasPremium: GAS.gasPremium,
      };
    }
    throw new Error(`not faked: ${method}`);
  };
const drops = () => {
  throw new Error('socket hang up');
};
const refuses = () => {
  throw Object.assign(new Error('message nonce too low'), {code: 1});
};
const send = nonce =>
  FilecoinChain('filecoin')
    .send({
      to: TO,
      from,
      amount: '10',
      phrase: PHRASE,
      estimateGas: {nonce, ...GAS},
    })
    .catch(e => e);

beforeAll(async () => {
  from = await new MnemonicWalletProvider(
    new LotusClient({connect: async () => {}}),
    PHRASE,
    "m/44'/461'/0'/0/0",
  ).newAddress();
});
beforeEach(() => {
  pushed = [];
  // The network counts a payment as soon as one node has it.
  nextNonce = () => new Set(pushed.map(p => p.signed.Message.Nonce)).size;
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

it.each([0, 5])(
  'gives every node the same signed payment (nonce %s)',
  async nonce => {
    mockNodes = {A: node('A', drops), B: node('B')};
    expect(await send(nonce)).toBe(`cid-${nonce}`);
    expect(pushed.map(({name}) => name)).toEqual(['A', 'B']);
    expect(pushed[1].signed).toEqual(pushed[0].signed);
    expect(pushed[0].signed.Message).toMatchObject({
      Nonce: nonce,
      Value: '10000000000000000000',
      To: TO,
      From: from,
      GasLimit: GAS.gasLimit,
      GasFeeCap: GAS.gasFeeCap,
      GasPremium: GAS.gasPremium,
      Method: 0,
    });
  },
);

it('may have been sent when a node gave no answer and the next refused', async () => {
  mockNodes = {A: node('A', drops), B: node('B', refuses)};
  expect(await send(5)).toMatchObject({maybeSent: true});
});

it('was not sent when both nodes refused', async () => {
  mockNodes = {A: node('A', refuses), B: node('B', refuses)};
  const error = await send(5);
  expect(error.message).toBe('message nonce too low');
  expect(error.maybeSent).toBeUndefined();
});

it('shows the likely fee and keeps back what the network does', async () => {
  mockNodes = {A: node('A'), B: node('B')};
  const estimate = await FilecoinChain('filecoin').getEstimateFee({
    toAddress: TO,
    fromAddress: from,
    amount: '1',
  });
  const heldBack = new BigNumber(GAS.gasLimit)
    .times(GAS.gasFeeCap)
    .shiftedBy(-18);
  expect(estimate.fee).toBe(heldBack.toFixed());
  expect(Number(estimate.estimatedFee)).toBeLessThan(heldBack.toNumber());
  expect(Number(estimate.estimatedFee)).toBeGreaterThan(0);
});

describe('waiting for a payment that is out', () => {
  const waitWith = receipt => {
    const answers = method => {
      if (method === 'StateWaitMsg') {
        return receipt;
      }
      throw new Error(`not faked: ${method}`);
    };
    mockNodes = {A: answers, B: answers};
    return FilecoinChain('filecoin').waitForConfirmation({
      transaction: 'cid-5',
      interval: 50,
      retries: 2,
    });
  };

  it.each([
    ['it went through', {Receipt: {ExitCode: 0}}, {Receipt: {ExitCode: 0}}],
    ['the network failed it', {Receipt: {ExitCode: 6}}, {status: 'failed'}],
    ['the node has no receipt', null, 'pending'],
    ['the answer has no exit code', {Receipt: {}}, 'pending'],
  ])('says so when %s', async (_, receipt, expected) => {
    expect(await waitWith(receipt)).toEqual(expected);
  });
});

// Such a wallet has no phrase to sign with.
describe('a wallet made from a private key', () => {
  const key = HDNodeWallet.fromPhrase(
    PHRASE,
    undefined,
    "m/44'/461'/0'/0/0",
  ).privateKey.slice(2);
  const sendWithKey = async (privateKey, sender = from) => {
    pushed = [];
    mockNodes = {A: node('A'), B: node('B')};
    return FilecoinChain('filecoin')
      .send({
        to: TO,
        from: sender,
        amount: '10',
        privateKey,
        estimateGas: {nonce: 5, ...GAS},
      })
      .catch(e => e);
  };

  it('signs the same payment as the phrase of that account', async () => {
    mockNodes = {A: node('A'), B: node('B')};
    await send(5);
    const [byPhrase] = pushed;
    for (const written of [key, `0x${key}`]) {
      expect(await sendWithKey(written)).toBe('cid-5');
      expect(pushed).toEqual([byPhrase]);
    }
  });

  it('signs nothing with the key of another address', async () => {
    expect(await sendWithKey('11'.repeat(32))).toMatchObject({
      userTitle: 'Transaction not sent',
    });
    expect(pushed).toEqual([]);
  });
});

describe('import of a private key', () => {
  const chain = FilecoinChain('filecoin');
  const key =
    '4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318';
  // The start of '{"Type":"secp256k1", …' in hex.
  const lotusExport = `7b2254797065223a22736563703235366b31222c${key}`;

  // The web wallet used to leave out zeros at the start of a key.
  it('says what is wrong with a short key', () => {
    const problemOf = privateKey => chain.getPrivateKeyProblem({privateKey});
    expect(problemOf(key.slice(2))).toMatch(/put zeros in front of it/);
    expect(problemOf(`0x${key.slice(4)}`)).toMatch(/put zeros in front of it/);
    for (const other of [key, `0x${key}`, lotusExport, key.slice(1), '', 'x']) {
      expect(problemOf(other)).toBeNull();
    }
  });

  it.each([
    ['64 characters', key],
    ['with 0x', `0x${key}`],
    ['in capitals', key.toUpperCase()],
  ])('takes a whole key: %s', async (_, privateKey) => {
    expect(await chain.isValidPrivateKey({privateKey})).toBe(true);
    expect((await chain.createWalletByPrivateKey({privateKey})).address).toBe(
      'f1utzlswpqelskilx7nxzz3ocwjrsc3ejwwhooyhq',
    );
  });

  it.each([
    ['one character missing', key.slice(1)],
    ['two characters missing', key.slice(2)],
    ['two characters too many', `${key}aa`],
    ['the text that Lotus exports', lotusExport],
    ['nothing', ''],
  ])('refuses a key with %s', async (_, privateKey) => {
    expect(await chain.isValidPrivateKey({privateKey})).toBe(false);
  });

  it('still opens and signs for a wallet made from a shorter key', async () => {
    const privateKey = key.slice(2);
    const {address} = await chain.createWalletByPrivateKey({privateKey});
    pushed = [];
    mockNodes = {A: node('A'), B: node('B')};
    const sent = await chain.send({
      to: TO,
      from: address,
      amount: '10',
      privateKey,
      estimateGas: {nonce: 5, ...GAS},
    });
    expect(sent).toBe('cid-5');
  });
});
