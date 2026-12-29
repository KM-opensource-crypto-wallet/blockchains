/**
 * AptosChain.send signs, then submits. A submit whose answer was lost may
 * have reached the network, so it is reported as maybe sent; a node that
 * turns the payment down means nothing was sent.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/AptosChain.send.test.js
 */
import {AptosChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/AptosChain';

const mockProvider = {
  transferCoinTransaction: jest.fn(async () => ({raw: 'tx'})),
  transaction: {
    sign: jest.fn(() => 'authenticator'),
    submit: {simple: jest.fn()},
  },
};
jest.mock('@aptos-labs/ts-sdk', () => ({
  Aptos: jest.fn(() => mockProvider),
  AptosConfig: jest.fn(),
  Network: {MAINNET: 'mainnet', TESTNET: 'testnet'},
  Account: {fromPrivateKey: jest.fn(() => ({accountAddress: '0xsender'}))},
  Ed25519PrivateKey: jest.fn(),
}));
jest.mock('dok-wallet-blockchain-networks/helper', () => ({
  convertToSmallAmount: jest.fn(value => String(value)),
  fetchRequest: jest.fn(),
  getExplorerTxUrl: jest.fn(),
  parseBalance: jest.fn(),
}));
jest.mock('dok-wallet-blockchain-networks/config/config', () => ({
  IS_SANDBOX: false,
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getRPCUrl: jest.fn(() => 'https://aptos.test'),
}));

const send = () =>
  AptosChain().send({
    to: '0xreceiver',
    from: '0xsender',
    amount: '1',
    privateKey: '0xkey',
  });

describe('AptosChain send', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    console.error.mockRestore();
  });

  it('submits the transaction it signed and returns its hash', async () => {
    mockProvider.transaction.submit.simple.mockResolvedValue({hash: '0xhash'});
    await expect(send()).resolves.toBe('0xhash');
    expect(mockProvider.transaction.submit.simple).toHaveBeenCalledWith({
      transaction: {raw: 'tx'},
      senderAuthenticator: 'authenticator',
    });
  });

  it('reports a lost submit answer as maybe sent', async () => {
    mockProvider.transaction.submit.simple.mockRejectedValue(
      new Error('Network Error'),
    );
    await expect(send()).rejects.toMatchObject({maybeSent: true});
  });

  describe('for a site', () => {
    const sendForSite = () =>
      AptosChain()
        .sendRawTransaction({
          signTypeData: {
            function: '0x1::aptos_account::transfer',
            type_arguments: [],
            arguments: ['0xreceiver', '1'],
          },
          privateKey: '0xkey',
        })
        .catch(e => e);
    beforeEach(() => {
      mockProvider.transaction.build = {
        simple: jest.fn(async () => ({raw: 'tx'})),
      };
    });

    it('answers with the hash', async () => {
      mockProvider.transaction.submit.simple.mockResolvedValue({
        hash: '0xhash',
      });
      expect(await sendForSite()).toEqual({hash: '0xhash'});
    });

    it('may have been sent when the answer was lost, not when it was refused', async () => {
      mockProvider.transaction.submit.simple.mockRejectedValueOnce(
        new Error('Network Error'),
      );
      expect(await sendForSite()).toMatchObject({maybeSent: true});
      mockProvider.transaction.submit.simple.mockRejectedValueOnce(
        Object.assign(new Error('SEQUENCE_NUMBER_TOO_OLD'), {status: 400}),
      );
      const refused = await sendForSite();
      expect(refused.message).toBe('SEQUENCE_NUMBER_TOO_OLD');
      expect(refused.maybeSent).toBeUndefined();
    });
  });

  it('keeps a refusal by the node, and an error before signing, as not sent', async () => {
    mockProvider.transaction.submit.simple.mockRejectedValue(
      Object.assign(new Error('SEQUENCE_NUMBER_TOO_OLD'), {status: 400}),
    );
    await expect(send()).resolves.toBeUndefined();
    mockProvider.transferCoinTransaction.mockRejectedValueOnce(
      new Error('Network Error'),
    );
    await expect(send()).resolves.toBeUndefined();
  });
});
