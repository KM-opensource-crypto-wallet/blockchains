/**
 * checkWalletConnectApprovalToken: an approval amount is offered for editing
 * only on a fungible token. A token in the signing wallet's coins on that
 * chain is one; any other contract must report decimals() and must not be an
 * ERC-721. No answer, or a slow one, means no edit.
 *
 *   npx jest dok-wallet-blockchain-networks/service/walletConnectApprovalToken.test.js
 */
import {checkWalletConnectApprovalToken} from 'dok-wallet-blockchain-networks/service/walletConnectApprovalToken';
import {EVMChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain';
import {TronChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/TronChain';

jest.mock('dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain', () => ({
  EVMChain: jest.fn(),
}));
jest.mock(
  'dok-wallet-blockchain-networks/cryptoChain/chains/TronChain',
  () => ({
    TronChain: jest.fn(),
  }),
);

const TOKEN = '0xdAC17F958D2ee523a2206206994597C13D831ec7';
const TRON_TOKEN = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const evmApprove = {kind: 'evmApprove', token: TOKEN};
const usdt = {
  type: 'token',
  chain_name: 'ethereum',
  contractAddress: TOKEN.toLowerCase(),
  decimal: 6,
  symbol: 'USDT',
  totalAmount: '12.5',
};
const chainReading = ({contract = {}, nft = false} = {}) => ({
  getContract: jest.fn(async () => contract),
  isNftContract: jest.fn(async () => nft),
});

describe('checkWalletConnectApprovalToken', () => {
  let chain;
  beforeEach(() => {
    chain = chainReading({
      contract: {name: 'Mystery', symbol: 'MYS', decimals: 18n},
    });
    EVMChain.mockReturnValue(chain);
    TronChain.mockReturnValue(chain);
  });
  afterEach(() => {
    jest.clearAllMocks();
    jest.useRealTimers();
  });

  it('trusts a token in the wallet, with its decimals, symbol and balance', async () => {
    await expect(
      checkWalletConnectApprovalToken({
        editable: evmApprove,
        chainName: 'ethereum',
        coins: [usdt],
      }),
    ).resolves.toEqual({
      fungible: true,
      known: true,
      decimals: 6,
      symbol: 'USDT',
      balance: '12.5',
    });
    expect(EVMChain).not.toHaveBeenCalled();
  });

  it('reads a contract the wallet does not hold: decimals and not an NFT', async () => {
    await expect(
      checkWalletConnectApprovalToken({
        editable: evmApprove,
        chainName: 'bsc',
        coins: [usdt],
      }),
    ).resolves.toEqual({
      fungible: true,
      known: false,
      decimals: 18,
      symbol: 'MYS',
      balance: null,
    });
    expect(EVMChain).toHaveBeenCalledWith('bsc', undefined, undefined);
    expect(chain.getContract).toHaveBeenCalledWith({contractAddress: TOKEN});
    expect(chain.isNftContract).toHaveBeenCalledWith({contractAddress: TOKEN});
  });

  it("asks the wallet's own node when it has one", async () => {
    await checkWalletConnectApprovalToken({
      editable: evmApprove,
      chainName: 'bsc',
      coins: [],
      customRpcUrl: 'https://my-node.test',
    });
    expect(EVMChain).toHaveBeenCalledWith(
      'bsc',
      undefined,
      'https://my-node.test',
    );
  });

  it('reads Tron contracts on Tron', async () => {
    const result = await checkWalletConnectApprovalToken({
      editable: {kind: 'tronApprove', token: TRON_TOKEN},
      chainName: 'tron',
      coins: [],
    });
    expect(result.fungible).toBe(true);
    expect(TronChain).toHaveBeenCalled();
    expect(EVMChain).not.toHaveBeenCalled();
  });

  it.each([
    ['no decimals', {contract: {}}],
    ['decimals that are not a whole number', {contract: {decimals: 'x'}}],
    ['more than 77 decimals', {contract: {decimals: 78}}],
    ['an ERC-721', {contract: {decimals: 0, symbol: 'NFT'}, nft: true}],
  ])('offers no edit for a contract with %s', async (_, reading) => {
    EVMChain.mockReturnValue(chainReading(reading));
    await expect(
      checkWalletConnectApprovalToken({
        editable: evmApprove,
        chainName: 'ethereum',
        coins: [],
      }),
    ).resolves.toEqual({fungible: false});
  });

  it('offers no edit when the node read fails', async () => {
    EVMChain.mockReturnValue({
      getContract: jest.fn(async () => {
        throw new Error('offline');
      }),
      isNftContract: jest.fn(async () => false),
    });
    await expect(
      checkWalletConnectApprovalToken({
        editable: evmApprove,
        chainName: 'ethereum',
        coins: [],
      }),
    ).resolves.toEqual({fungible: false});
  });

  it('offers no edit when the node does not answer in time', async () => {
    jest.useFakeTimers();
    EVMChain.mockReturnValue({
      getContract: jest.fn(() => new Promise(() => {})),
      isNftContract: jest.fn(async () => false),
    });
    const result = checkWalletConnectApprovalToken({
      editable: evmApprove,
      chainName: 'ethereum',
      coins: [],
    });
    jest.advanceTimersByTime(8000);
    await expect(result).resolves.toEqual({fungible: false});
  });

  it('offers no edit without an editable approval', async () => {
    await expect(
      checkWalletConnectApprovalToken({editable: null, chainName: 'ethereum'}),
    ).resolves.toEqual({fungible: false});
  });
});
