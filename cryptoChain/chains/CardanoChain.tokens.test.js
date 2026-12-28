/**
 * Cardano payments from an address that also holds tokens: every token of
 * the spent coins goes back in the change, the change keeps the network's
 * minimum ADA (or the payment is refused with a message), and ADA-only coins
 * are used alone when they are enough. The built transaction is decoded with
 * Mesh's own serializer.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/CardanoChain.tokens.test.js
 */

const FROM =
  'addr1qx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3n0d3vllmyqwsx5wktcd8cc3sq835lu7drv2xwl2wywfgse35a3x';
const TO =
  'addr1q9d34spgg2kdy47n82e7x9pdd6vql6d2engxmpj20jmhuc2047yqd4xnh7u6u5jp4t0q3fkxzckph4tgnzvamlu7k5psuahzcp';
const TOKEN_A =
  'a0028f350aaabe0545fdcb56b039bfb08e4bb4d8c4d7c3c7d481c235484f534b59';
const TOKEN_B =
  '29d222ce763455e3d7a09a665ce554f00ac89d2e99a1a83d267170c64d494e';

let mockUtxos = [];
const mockSigned = [];
const mockSubmit = jest.fn();
let mockPhraseAddress = null;

jest.mock('@meshsdk/core', () => {
  const actual = jest.requireActual('@meshsdk/core');
  class KoiosProvider {
    constructor() {
      this._axiosInstance = {defaults: {}};
    }
  }
  class MeshWallet {
    async init() {}
    async getUtxos() {
      return mockUtxos;
    }
    async getChangeAddress() {
      return mockPhraseAddress ?? FROM;
    }
    async signTx(unsignedTx) {
      mockSigned.push(unsignedTx);
      return unsignedTx;
    }
    async submitTx(tx) {
      return mockSubmit(tx);
    }
  }
  return {...actual, KoiosProvider, MeshWallet};
});
jest.mock('dok-wallet-blockchain-networks/service/cardanoChain', () => ({
  CardanoChainService: {},
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcSession', () => ({
  buildScanProxyUrl: () => 'https://koios.test/api/v1',
  rpcSessionAdapter: jest.fn(),
}));

const {core} = jest.requireActual('@meshsdk/core');
const {
  hideAmounts,
} = require('dok-wallet-blockchain-networks/helper/hideAmounts');
const {
  CardanoChain,
} = require('dok-wallet-blockchain-networks/cryptoChain/chains/CardanoChain');
const {
  getSwapMaxAmount,
} = require('dok-wallet-blockchain-networks/helper/exchangeHelpers');

const utxo = (hashChar, index, lovelace, tokens = []) => ({
  input: {txHash: hashChar.repeat(64), outputIndex: index},
  output: {
    address: FROM,
    amount: [
      {unit: 'lovelace', quantity: String(lovelace)},
      ...tokens.map(([unit, quantity]) => ({unit, quantity: String(quantity)})),
    ],
  },
});

// What the unsigned transaction spends and pays, read from its bytes.
const decode = hex => {
  const body = core.deserializeTx(hex).body();
  const inputs = body
    .inputs()
    .values()
    .map(input => `${input.transactionId()}#${Number(input.index())}`);
  const outputs = body.outputs().map(output => {
    const tokens = {};
    for (const [unit, quantity] of output.amount().multiasset() ?? []) {
      tokens[unit] = quantity;
    }
    return {
      address: output.address().toBech32(),
      lovelace: output.amount().coin(),
      tokens,
    };
  });
  return {inputs, outputs, fee: body.fee()};
};

const spent = inputs =>
  mockUtxos.filter(item =>
    inputs.includes(`${item.input.txHash}#${item.input.outputIndex}`),
  );

const expectBalanced = ({inputs, outputs, fee}) => {
  const used = spent(inputs);
  let lovelaceIn = 0n;
  const tokensIn = {};
  for (const item of used) {
    for (const asset of item.output.amount) {
      if (asset.unit === 'lovelace') {
        lovelaceIn += BigInt(asset.quantity);
      } else {
        tokensIn[asset.unit] =
          (tokensIn[asset.unit] ?? 0n) + BigInt(asset.quantity);
      }
    }
  }
  const lovelaceOut = outputs.reduce((sum, item) => sum + item.lovelace, 0n);
  expect(lovelaceOut + fee).toBe(lovelaceIn);
  const tokensOut = {};
  for (const item of outputs) {
    for (const [unit, quantity] of Object.entries(item.tokens)) {
      tokensOut[unit] = (tokensOut[unit] ?? 0n) + quantity;
    }
  }
  expect(tokensOut).toEqual(tokensIn);
};

const estimateAndSend = async amount => {
  const chain = CardanoChain();
  const {fee} = await chain.getEstimateFee({
    fromAddress: FROM,
    toAddress: TO,
    amount,
  });
  const hash = await chain.send({
    from: FROM,
    to: TO,
    amount,
    phrase: 'test words',
    transactionFee: fee,
  });
  return {fee, hash, tx: decode(mockSigned[mockSigned.length - 1])};
};

describe('CardanoChain payments with tokens', () => {
  beforeEach(() => {
    mockSigned.length = 0;
    mockSubmit.mockResolvedValue('f'.repeat(64));
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  // Mesh signs for whatever phrase it gets: with another wallet's phrase,
  // that wallet's coins would be spent.
  it('refuses when the phrase is not the one of the sending address', async () => {
    mockUtxos = [utxo('a', 0, 10000000)];
    mockPhraseAddress = TO;
    try {
      await expect(
        CardanoChain().send({
          from: FROM,
          to: TO,
          amount: '3',
          phrase: 'other words',
          transactionFee: '0.2',
        }),
      ).rejects.toMatchObject({userTitle: 'Transaction not sent'});
      expect(mockSigned).toHaveLength(0);
    } finally {
      mockPhraseAddress = null;
    }
  });

  it('pays from ADA-only coins and leaves the token coins alone when they are enough', async () => {
    mockUtxos = [
      utxo('a', 0, 10000000),
      utxo('b', 1, 2000000, [[TOKEN_A, 100]]),
    ];
    const {hash, tx} = await estimateAndSend('3');
    expect(hash).toBe('f'.repeat(64));
    expect(tx.inputs).toEqual([`${'a'.repeat(64)}#0`]);
    expect(tx.outputs[0]).toEqual({
      address: TO,
      lovelace: 3000000n,
      tokens: {},
    });
    expect(tx.outputs[1].address).toBe(FROM);
    expect(tx.outputs[1].tokens).toEqual({});
    expectBalanced(tx);
  });

  // 300 coins of 1 ADA cover 298.5 ADA plus the 1.5 ADA margin, but their
  // fee leaves less change than the network minimum.
  it('spends the token coins too when the fee of many ADA-only coins leaves too little change', async () => {
    mockUtxos = [
      ...Array.from({length: 300}, (_, i) =>
        utxo((i % 16).toString(16), i, 1000000),
      ),
      utxo('b', 300, 10000000, [[TOKEN_A, 100]]),
    ];
    const {tx} = await estimateAndSend('298.5');
    expect(tx.inputs).toHaveLength(301);
    expect(tx.outputs[1].tokens).toEqual({[TOKEN_A]: 100n});
    expectBalanced(tx);
  });

  it('returns every token in the change when the token coins must be spent', async () => {
    mockUtxos = [
      utxo('a', 0, 3000000),
      utxo('b', 1, 2000000, [
        [TOKEN_A, 100],
        [TOKEN_B, 7],
      ]),
      utxo('c', 2, 1500000, [[TOKEN_A, 5]]),
    ];
    const {tx} = await estimateAndSend('4');
    expect(tx.inputs).toHaveLength(3);
    expect(tx.outputs[0]).toEqual({
      address: TO,
      lovelace: 4000000n,
      tokens: {},
    });
    expect(tx.outputs[1].address).toBe(FROM);
    expect(tx.outputs[1].tokens).toEqual({[TOKEN_A]: 105n, [TOKEN_B]: 7n});
    expectBalanced(tx);
  });

  it('pays from coins that hold only tokens and ADA', async () => {
    mockUtxos = [utxo('b', 0, 6000000, [[TOKEN_A, 1]])];
    const {tx} = await estimateAndSend('2');
    expect(tx.outputs[1].tokens).toEqual({[TOKEN_A]: 1n});
    expectBalanced(tx);
  });

  it('refuses when the ADA that must stay with the tokens would be spent', async () => {
    mockUtxos = [
      utxo('a', 0, 2000000),
      utxo('b', 1, 1500000, [[TOKEN_A, 100]]),
    ];
    const chain = CardanoChain();
    const estimate = chain.getEstimateFee({
      fromAddress: FROM,
      toAddress: TO,
      amount: '3',
    });
    await expect(estimate).rejects.toMatchObject({
      userTitle: 'Transaction not sent',
      message: expect.stringMatching(
        /^The tokens on this address need 1\.\d+ ADA to stay with them\. You can send up to 2\.\d+ ADA\.$/,
      ),
    });

    const send = chain.send({
      from: FROM,
      to: TO,
      amount: '3',
      phrase: 'test words',
      transactionFee: '0.2',
    });
    await expect(send).rejects.toMatchObject({
      userTitle: 'Transaction not sent',
      message: expect.stringMatching(/^The tokens on this address need/),
    });
    expect(mockSigned).toHaveLength(0);
  });

  it('says what is there when the ADA is too little', async () => {
    mockUtxos = [utxo('a', 0, 1500000)];
    const {message} = await CardanoChain()
      .getEstimateFee({fromAddress: FROM, toAddress: TO, amount: '3'})
      .catch(e => e);
    expect(message).toMatch(
      /^Insufficient funds\. Available: 1500000 Lovelace, Required: 3\d{6} Lovelace/,
    );
    // An error report keeps the reason, not the amounts.
    expect(hideAmounts(message)).toBe(
      'Insufficient funds. Available: [AMOUNT] Lovelace, Required: [AMOUNT] Lovelace (including fee)',
    );
  });

  it('sends the whole ADA-only balance without a change output', async () => {
    mockUtxos = [utxo('a', 0, 5000000)];
    const chain = CardanoChain();
    const {fee} = await chain.getEstimateFee({
      fromAddress: FROM,
      toAddress: TO,
      amount: '5',
    });
    const amount = (5 - Number(fee)).toFixed(6);
    await chain.send({
      from: FROM,
      to: TO,
      amount,
      phrase: 'test words',
      transactionFee: fee,
    });
    const tx = decode(mockSigned[0]);
    expect(tx.outputs).toHaveLength(1);
    expectBalanced(tx);
  });
});

// The rest must be nothing or enough for a change output.
it('MAX of a swap leaves enough for the change', async () => {
  mockUtxos = [utxo('a', 0, 100000000)];
  const asset = {
    type: 'coin',
    chain_name: 'cardano',
    totalAmount: '100',
    decimal: 6,
  };
  const {fee} = await CardanoChain().getEstimateFee({
    fromAddress: FROM,
    toAddress: FROM,
    amount: getSwapMaxAmount({asset}),
    sendsAll: true,
  });
  const order = {
    fromAddress: FROM,
    toAddress: TO,
    amount: getSwapMaxAmount({asset, fee}),
  };
  expect(Number(order.amount)).toBeGreaterThan(98);
  await expect(CardanoChain().getEstimateFee(order)).resolves.toMatchObject({
    fee: expect.any(String),
  });
});

describe('CardanoChain submit', () => {
  beforeEach(() => {
    mockUtxos = [utxo('a', 0, 10000000)];
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  // Mesh throws Koios' answer as JSON text.
  const koiosAnswer = status =>
    JSON.stringify({data: 'ledger error', headers: {}, status});
  const send = () =>
    CardanoChain().send({
      from: FROM,
      to: TO,
      amount: '3',
      phrase: 'test words',
      transactionFee: '0.2',
    });

  it.each([
    ['no answer', JSON.stringify({code: 'ECONNABORTED', message: 'timeout'})],
    ['a gateway error', koiosAnswer(504)],
  ])('reports %s from the submit as maybe sent', async (_, thrown) => {
    mockSubmit.mockRejectedValue(thrown);
    await expect(send()).rejects.toMatchObject({maybeSent: true});
  });

  it('reports a submit the node refused as not sent', async () => {
    mockSubmit.mockRejectedValue(koiosAnswer(400));
    await expect(send()).resolves.toBeUndefined();
  });
});

describe('CardanoChain addresses', () => {
  it('accepts an enterprise address and refuses a stake address', () => {
    const chain = CardanoChain();
    expect(
      chain.isValidAddress({
        address: 'addr1vx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzers66hrl8',
      }),
    ).toBe(true);
    expect(chain.isValidAddress({address: FROM})).toBe(true);
    expect(
      chain.isValidAddress({
        address: 'stake1uyehkck0lajq8gr28t9uxnuvgcqrc6070x3k9r8048z8y5gh6ffgw',
      }),
    ).toBe(false);
  });
});
