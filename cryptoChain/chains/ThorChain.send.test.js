/**
 * ThorChain.send: the library signs and broadcasts in one call. A send the
 * node took but that was not seen in a block in time may have been sent;
 * a refusal by the node, or an error before the broadcast, was not.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/ThorChain.send.test.js
 */
import {ThorChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/ThorChain';

const mockTransfer = jest.fn();
const mockGetAddress = jest.fn(async () => 'thor1sender');
jest.mock('@xchainjs/xchain-thorchain', () => ({
  AssetRuneNative: {symbol: 'RUNE'},
  Client: jest.fn(() => ({
    transfer: mockTransfer,
    getAddressAsync: mockGetAddress,
  })),
}));
jest.mock('@xchainjs/xchain-client', () => ({Network: {Mainnet: 'mainnet'}}));
jest.mock('@xchainjs/xchain-util', () => ({
  assetAmount: jest.fn(value => value),
  assetToBase: jest.fn(value => value),
}));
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
  ThorChain().send({
    from: 'thor1sender',
    to: 'thor1receiver',
    amount: '1',
    phrase: 'words',
  });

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

  // The library signs for whatever phrase it gets: with another wallet's
  // phrase, that wallet would pay.
  it('refuses when the phrase is not the one of the sending address', async () => {
    mockGetAddress.mockResolvedValueOnce('thor1otherwallet');
    const error = await send().catch(e => e);
    expect(error.userTitle).toBe('Transaction not sent');
    expect(error.maybeSent).toBeUndefined();
    expect(mockTransfer).not.toHaveBeenCalled();
  });

  it('reports a send the node took but no block showed in time as maybe sent', async () => {
    mockTransfer.mockRejectedValue(
      Object.assign(new Error('was submitted but was not yet found'), {
        txId: 'TXID',
      }),
    );
    await expect(send()).rejects.toMatchObject({maybeSent: true});
  });

  // xchain's roundRobinBroadcast catches every node error, the lost answer
  // with its txId included, and throws this one instead: the signed
  // transaction may have reached the node.
  it('reports a failed broadcast as maybe sent', async () => {
    mockTransfer.mockRejectedValue(
      new Error('No clients available. Can not broadcast transaction'),
    );
    await expect(send()).rejects.toMatchObject({maybeSent: true});
  });

  it('keeps an error before the broadcast unmarked', async () => {
    mockTransfer.mockRejectedValueOnce(new Error('account not found'));
    const early = await send().catch(e => e);
    expect(early.maybeSent).toBeUndefined();
    mockTransfer.mockRejectedValueOnce(
      new Error('No clients available. Can not retrieve account'),
    );
    const lookup = await send().catch(e => e);
    expect(lookup.maybeSent).toBeUndefined();
  });
});

describe('ThorChain.isValidAddress', () => {
  it.each([
    [
      'a THORChain address',
      'thor1dheycdevq39qlkxs2a6wuuzyn4aqxhve4qxtxt',
      true,
    ],
    ['one wrong letter', 'thor1dheycdevq39qlkxs2a6wuuzyn4aqxhve4qxtxs', false],
    ['another network', '0x2222222222222222222222222222222222222222', false],
    ['some text', 'not an address', false],
    ['nothing', undefined, false],
  ])('%s', (_, address, expected) => {
    expect(ThorChain().isValidAddress({address})).toBe(expected);
  });
});
