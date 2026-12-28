/**
 * ThorChain.send: the library signs and broadcasts in one call. A send the
 * node took but that was not seen in a block in time may have been sent;
 * a refusal by the node, or an error before the broadcast, was not.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/ThorChain.send.test.js
 */
import {
  THOR_FEE_UNKNOWN_MESSAGE,
  ThorChain,
} from 'dok-wallet-blockchain-networks/cryptoChain/chains/ThorChain';
import {ThorChainService} from 'dok-wallet-blockchain-networks/service/thorChain';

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
  ThorChainService: {getBaseThorFee: jest.fn()},
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getRPCUrl: jest.fn(() => 'https://thornode.test'),
}));
jest.mock('dok-wallet-blockchain-networks/helper', () => ({
  getExplorerTxUrl: jest.fn(),
  parseBalance: jest.fn((value, decimals) => Number(value) / 10 ** decimals),
}));

const send = () =>
  ThorChain().send({
    from: 'thor1sender',
    to: 'thor1receiver',
    amount: '1',
    phrase: 'words',
  });

describe('ThorChain fee', () => {
  beforeEach(() => jest.spyOn(console, 'error').mockImplementation(() => {}));
  afterEach(() => console.error.mockRestore());

  it('is the one of the network', async () => {
    ThorChainService.getBaseThorFee.mockResolvedValue('2000000');
    await expect(ThorChain().getEstimateFee({})).resolves.toMatchObject({
      fee: '0.02',
    });
  });

  // The network always takes one: 0 only says that nobody answered.
  it.each([[0], ['0'], [undefined], [null], ['abc']])(
    'is not shown when it is %s',
    async answer => {
      ThorChainService.getBaseThorFee.mockResolvedValue(answer);
      await expect(ThorChain().getEstimateFee({})).rejects.toThrow(
        THOR_FEE_UNKNOWN_MESSAGE,
      );
    },
  );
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

  // Everybody can read a memo: the name of the app does not belong in it.
  it('writes no memo the user did not type', async () => {
    mockTransfer.mockResolvedValue('TXID');
    await send();
    expect(mockTransfer.mock.calls[0][0].memo).toBe('');
    await ThorChain().send({
      from: 'thor1sender',
      to: 'thor1receiver',
      amount: '1',
      phrase: 'words',
      memo: '1234',
    });
    expect(mockTransfer.mock.calls[1][0].memo).toBe('1234');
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
