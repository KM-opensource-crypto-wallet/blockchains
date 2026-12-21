/**
 * ThorChain.send: the library signs and broadcasts in one call. A send the
 * node took but that was not seen in a block in time may have been sent;
 * a refusal by the node, or an error before the broadcast, was not.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/ThorChain.send.test.js
 */
import {ThorChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/ThorChain';

const mockTransfer = jest.fn();
jest.mock('@xchainjs/xchain-thorchain', () => ({
  AssetRuneNative: {symbol: 'RUNE'},
  Client: jest.fn(() => ({transfer: mockTransfer})),
}));
jest.mock('@xchainjs/xchain-client', () => ({Network: {Mainnet: 'mainnet'}}));
jest.mock('@xchainjs/xchain-util', () => ({
  assetAmount: jest.fn(value => value),
  assetToBase: jest.fn(value => value),
}));
jest.mock('bech32-buffer', () => ({decode: jest.fn()}));
jest.mock('dok-wallet-blockchain-networks/service/thorChain', () => ({
  ThorChainService: {},
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getRPCUrl: jest.fn(() => 'https://thornode.test'),
}));
jest.mock('dok-wallet-blockchain-networks/helper', () => ({
  getExplorerTxUrl: jest.fn(),
  parseBalance: jest.fn(),
}));
jest.mock('utils/wlData', () => ({WL_APP_NAME: 'Wallet'}), {virtual: true});

const send = () =>
  ThorChain().send({to: 'thor1receiver', amount: '1', phrase: 'words'});

describe('ThorChain send', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    console.error.mockRestore();
  });

  it('returns the transaction id', async () => {
    mockTransfer.mockResolvedValue('TXID');
    await expect(send()).resolves.toBe('TXID');
  });

  it('reports a send the node took but no block showed in time as maybe sent', async () => {
    mockTransfer.mockRejectedValue(
      Object.assign(new Error('was submitted but was not yet found'), {
        txId: 'TXID',
      }),
    );
    await expect(send()).rejects.toMatchObject({maybeSent: true});
  });

  it('keeps a refusal by the node, or an error before the broadcast, unmarked', async () => {
    mockTransfer.mockRejectedValueOnce(
      Object.assign(new Error('Broadcasting transaction failed'), {code: 5}),
    );
    const refused = await send().catch(e => e);
    expect(refused.maybeSent).toBeUndefined();
    mockTransfer.mockRejectedValueOnce(new Error('account not found'));
    const early = await send().catch(e => e);
    expect(early.maybeSent).toBeUndefined();
  });
});
