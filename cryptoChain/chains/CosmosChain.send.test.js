/**
 * CosmosChain.send signs a payment once, with a last block it can be
 * included in, and knows its hash before sending it. Sending the same
 * payment again after a lost answer re-sends those bytes, or reports the
 * earlier payment when it is already in a block: it never signs a second
 * one while the first can still land.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/CosmosChain.send.test.js
 */
import {sha256} from 'ethers';
import {TxRaw} from 'cosmjs-types/cosmos/tx/v1beta1/tx';

const mockClient = {
  getHeight: jest.fn(),
  sign: jest.fn(),
  broadcastTxSync: jest.fn(),
};
jest.mock('@cosmjs/stargate', () => ({
  coins: (amount, denom) => [{amount: String(amount), denom}],
  SigningStargateClient: {connectWithSigner: jest.fn(async () => mockClient)},
}));
jest.mock('@cosmjs/proto-signing', () => ({
  DirectSecp256k1Wallet: {
    fromKey: jest.fn(async () => ({
      getAccounts: async () => [{address: 'cosmos1sender'}],
    })),
  },
}));
jest.mock('@cosmjs/encoding', () => ({fromBech32: jest.fn()}));
jest.mock('dok-wallet-blockchain-networks/service/mintscan', () => ({
  CosmosScan: {},
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getRPCUrl: jest.fn(key => `https://${key}.test`),
}));
jest.mock('dok-wallet-blockchain-networks/helper', () => ({
  convertToSmallAmount: jest.fn((value, decimals) =>
    String(Math.round(Number(value) * 10 ** decimals)),
  ),
  parseBalance: jest.fn(),
  fetchRequest: jest.fn(),
  getExplorerTxUrl: jest.fn(),
  isValidStringWithValue: value => typeof value === 'string' && !!value,
}));

const TO = 'cosmos1receiver';
const GAS_FEE = {amount: [{amount: '5000', denom: 'uatom'}], gas: '100000'};
const notFound = () =>
  Promise.reject(
    Object.assign(new Error('tx not found'), {response: {status: 404}}),
  );
const lostAnswer = () =>
  Promise.reject(
    Object.assign(new Error('socket hang up'), {code: 'ECONNRESET'}),
  );
const refusal = (code, log) =>
  Object.assign(
    new Error(`Broadcasting transaction failed with code ${code}`),
    {
      code,
      codespace: 'sdk',
      log,
    },
  );

let signCount;
let fetchRequest;
let chain;

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  signCount = 0;
  mockClient.getHeight.mockResolvedValue(1000);
  // Each signature is different, like a real one over a new body.
  mockClient.sign.mockImplementation(async () => {
    signCount += 1;
    return {
      bodyBytes: new Uint8Array([1, signCount]),
      authInfoBytes: new Uint8Array([2]),
      signatures: [new Uint8Array([3, signCount])],
    };
  });
  mockClient.broadcastTxSync.mockImplementation(async bytes =>
    sha256(bytes).slice(2).toUpperCase(),
  );
  // A fresh module: the payments waiting for an answer start empty.
  jest.isolateModules(() => {
    fetchRequest =
      require('dok-wallet-blockchain-networks/helper').fetchRequest;
    chain =
      require('dok-wallet-blockchain-networks/cryptoChain/chains/CosmosChain').CosmosChain();
  });
  fetchRequest.mockImplementation(notFound);
});
afterEach(() => {
  console.error.mockRestore();
});

const send = () =>
  chain.send({
    to: TO,
    amount: '1.5',
    privateKey: '11'.repeat(32),
    gasFee: GAS_FEE,
    memo: 'note',
  });
const sentBytes = call => mockClient.broadcastTxSync.mock.calls[call][0];

describe('CosmosChain send', () => {
  it('signs once with a last block a few minutes ahead and returns the hash of the bytes sent', async () => {
    const hash = await send();
    expect(mockClient.sign).toHaveBeenCalledWith(
      'cosmos1sender',
      [
        {
          typeUrl: '/cosmos.bank.v1beta1.MsgSend',
          value: {
            fromAddress: 'cosmos1sender',
            toAddress: TO,
            amount: [{amount: '1500000', denom: 'uatom'}],
          },
        },
      ],
      GAS_FEE,
      'note',
      undefined,
      1060n,
    );
    const signed = await mockClient.sign.mock.results[0].value;
    expect(sentBytes(0)).toEqual(TxRaw.encode(signed).finish());
    expect(hash).toBe(sha256(sentBytes(0)).slice(2).toUpperCase());
  });

  it('reports a lost answer as maybe sent and re-sends the same bytes on the next try', async () => {
    mockClient.broadcastTxSync.mockImplementationOnce(lostAnswer);
    await expect(send()).rejects.toMatchObject({maybeSent: true});
    const hash = await send();
    expect(mockClient.sign).toHaveBeenCalledTimes(1);
    expect(sentBytes(1)).toEqual(sentBytes(0));
    expect(hash).toBe(sha256(sentBytes(0)).slice(2).toUpperCase());
  });

  it('says the payment is already sent, and sends nothing, when the earlier one is in a block', async () => {
    mockClient.broadcastTxSync.mockImplementationOnce(lostAnswer);
    await send().catch(() => {});
    const earlier = sha256(sentBytes(0)).slice(2).toUpperCase();
    fetchRequest.mockResolvedValue({tx_response: {code: 0, txhash: earlier}});
    const error = await send().catch(e => e);
    expect(error).toMatchObject({
      userTitle: 'Already sent',
      message:
        'This payment is already in your history. Press Send again to make another one.',
      sentHash: earlier,
    });
    expect(error.maybeSent).toBeUndefined();
    expect(fetchRequest).toHaveBeenCalledWith(
      `https://cosmos_rest.test/cosmos/tx/v1beta1/txs/${earlier}`,
    );
    expect(mockClient.sign).toHaveBeenCalledTimes(1);
    expect(mockClient.broadcastTxSync).toHaveBeenCalledTimes(1);
  });

  it('signs a new payment on the press after "Already sent"', async () => {
    mockClient.broadcastTxSync.mockImplementationOnce(lostAnswer);
    await send().catch(() => {});
    const earlier = sha256(sentBytes(0)).slice(2).toUpperCase();
    fetchRequest.mockResolvedValue({tx_response: {code: 0, txhash: earlier}});
    await expect(send()).rejects.toMatchObject({userTitle: 'Already sent'});
    const next = await send();
    expect(mockClient.sign).toHaveBeenCalledTimes(2);
    expect(next).not.toBe(earlier);
    expect(next).toBe(sha256(sentBytes(1)).slice(2).toUpperCase());
  });

  it('signs a new payment only once the local clock and the node both say the earlier one can no longer be included', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    mockClient.broadcastTxSync.mockImplementation(lostAnswer);
    await send().catch(() => {}); // last block 1060
    const resend = () => send().catch(() => {});

    // The node says the last block is well past, but not enough time has.
    mockClient.getHeight.mockResolvedValue(1066);
    now.mockReturnValue(1_000_000 + 60 * 6000 - 1);
    await resend();
    // Enough time has passed, but the node is not far enough past it.
    mockClient.getHeight.mockResolvedValue(1065);
    now.mockReturnValue(1_000_000 + 60 * 6000);
    await resend();
    expect(mockClient.sign).toHaveBeenCalledTimes(1);
    expect(sentBytes(1)).toEqual(sentBytes(0));
    expect(sentBytes(2)).toEqual(sentBytes(0));

    mockClient.getHeight.mockResolvedValue(1066);
    await resend();
    expect(mockClient.sign).toHaveBeenCalledTimes(2);
    expect(sentBytes(3)).not.toEqual(sentBytes(0));
  });

  // The earlier payment can get into its last block between two questions to
  // the node: the block number is read first, so the lookup after it sees it.
  it('signs no second payment when the first lands just before its last block has passed', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    mockClient.broadcastTxSync.mockImplementationOnce(lostAnswer);
    await send().catch(() => {}); // last block 1060
    now.mockReturnValue(1_000_000 + 60 * 6000);
    let landed = false;
    mockClient.getHeight.mockImplementation(async () => {
      landed = true;
      return 1066;
    });
    fetchRequest.mockImplementation(async () =>
      landed ? {tx_response: {code: 0}} : notFound(),
    );
    await expect(send()).rejects.toMatchObject({userTitle: 'Already sent'});
    expect(mockClient.sign).toHaveBeenCalledTimes(1);
  });

  it('still finds a landed payment when the block height cannot be read', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    mockClient.broadcastTxSync.mockImplementationOnce(lostAnswer);
    await send().catch(() => {});
    now.mockReturnValue(1_000_000 + 60 * 6000);
    mockClient.getHeight.mockRejectedValue(new Error('timeout'));
    // Not found either: nothing new is signed.
    await expect(send()).rejects.toMatchObject({maybeSent: true});
    fetchRequest.mockResolvedValue({tx_response: {code: 0}});
    await expect(send()).rejects.toMatchObject({userTitle: 'Already sent'});
    expect(mockClient.sign).toHaveBeenCalledTimes(1);
    expect(mockClient.broadcastTxSync).toHaveBeenCalledTimes(1);
  });

  it('signs nothing new while the earlier payment cannot be looked up', async () => {
    mockClient.broadcastTxSync.mockImplementationOnce(lostAnswer);
    await send().catch(() => {});
    fetchRequest.mockRejectedValue(new Error('Network Error'));
    await expect(send()).rejects.toMatchObject({maybeSent: true});
    expect(mockClient.sign).toHaveBeenCalledTimes(1);
    expect(mockClient.broadcastTxSync).toHaveBeenCalledTimes(1);
  });

  it('counts a payment the node already holds as sent', async () => {
    mockClient.broadcastTxSync.mockRejectedValueOnce(
      refusal(19, 'tx already in mempool'),
    );
    const hash = await send();
    expect(hash).toBe(sha256(sentBytes(0)).slice(2).toUpperCase());
  });

  it('says nothing was sent when the node refuses the payment, and signs anew next time', async () => {
    mockClient.broadcastTxSync.mockRejectedValueOnce(
      refusal(5, 'insufficient funds'),
    );
    const error = await send().catch(e => e);
    expect(error).toMatchObject({
      userTitle: 'Transaction not sent',
      message: expect.stringMatching(/insufficient funds.*Nothing was sent/),
    });
    expect(error.maybeSent).toBeUndefined();
    await send();
    expect(mockClient.sign).toHaveBeenCalledTimes(2);
  });

  it('keeps a re-sent payment refused for its sequence as maybe sent', async () => {
    mockClient.broadcastTxSync
      .mockImplementationOnce(lostAnswer)
      .mockRejectedValueOnce(refusal(32, 'account sequence mismatch'));
    await send().catch(() => {});
    await expect(send()).rejects.toMatchObject({maybeSent: true});
  });

  describe('the same payment sent again while the first send still waits', () => {
    // A broadcast whose answer the test gives later.
    const holdBroadcast = () => {
      let answer;
      mockClient.broadcastTxSync.mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            answer = {resolve, reject};
          }),
      );
      return () => answer;
    };
    const untilBroadcast = async count => {
      while (mockClient.broadcastTxSync.mock.calls.length < count) {
        await new Promise(resolve => setImmediate(resolve));
      }
    };

    it('keeps the newer copy when the older send is refused late', async () => {
      const start = Date.now();
      const now = jest.spyOn(Date, 'now').mockReturnValue(start);
      const older = holdBroadcast();
      const first = send().catch(e => e);
      await untilBroadcast(1);
      // The first can no longer be included, so the second press signs anew.
      now.mockReturnValue(start + 60 * 60 * 1000);
      mockClient.getHeight.mockResolvedValue(2000);
      mockClient.broadcastTxSync.mockImplementationOnce(lostAnswer);
      await expect(send()).rejects.toMatchObject({maybeSent: true});
      older().reject(refusal(5, 'insufficient funds'));
      await expect(first).resolves.toMatchObject({
        userTitle: 'Transaction not sent',
      });

      await send();
      now.mockRestore();
      expect(mockClient.sign).toHaveBeenCalledTimes(2);
      expect(sentBytes(1)).not.toEqual(sentBytes(0));
      expect(sentBytes(2)).toEqual(sentBytes(1));
    });

    it('sends one payment for two presses that sign at the same time', async () => {
      const older = holdBroadcast();
      mockClient.broadcastTxSync.mockRejectedValueOnce(
        refusal(32, 'account sequence mismatch'),
      );
      const first = send();
      const second = send().catch(e => e);
      await untilBroadcast(2);
      expect(sentBytes(1)).toEqual(sentBytes(0));
      // Its sequence was used by the same bytes: not "nothing was sent".
      await expect(second).resolves.toMatchObject({maybeSent: true});
      older().resolve();
      await expect(first).resolves.toBe(
        sha256(sentBytes(0)).slice(2).toUpperCase(),
      );
    });

    // The other press got the same bytes into a block, so the first one's
    // node says the sequence is used.
    it('does not say "nothing was sent" to the first press either', async () => {
      const older = holdBroadcast();
      mockClient.broadcastTxSync.mockImplementationOnce(lostAnswer);
      const first = send().catch(e => e);
      await untilBroadcast(1);
      await expect(send()).rejects.toMatchObject({maybeSent: true});
      older().reject(refusal(32, 'account sequence mismatch'));
      const error = await first;
      expect(error).toMatchObject({maybeSent: true});
      expect(error.userTitle).toBeUndefined();

      // Its signed copy is still there: the next press signs nothing new.
      await send();
      expect(mockClient.sign).toHaveBeenCalledTimes(1);
      expect(sentBytes(2)).toEqual(sentBytes(0));
    });
  });
});
