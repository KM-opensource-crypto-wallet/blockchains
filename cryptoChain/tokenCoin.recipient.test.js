/**
 * Every way a token leaves the wallet as a payment (the fee estimate before
 * it, the send, and a batch) goes through the token wrapper, which refuses
 * the token's own address before the chain is asked for anything.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/tokenCoin.recipient.test.js
 */
import {ethers} from 'ethers';
import {getCoin} from 'dok-wallet-blockchain-networks/cryptoChain';

const mockZeroAddress = `0x${'0'.repeat(40)}`;
const mockChain = {
  getEstimateFeeForToken: jest.fn(async () => ({fee: '1'})),
  sendToken: jest.fn(async () => 'HASH'),
  createTokenCall: jest.fn(async () => 'CALL'),
  getEstimateFee: jest.fn(async () => ({fee: '1'})),
  send: jest.fn(async () => 'HASH'),
  getEstimateFeeForBatchTransaction: jest.fn(async () => ({fee: '1'})),
  sendBatchTransaction: jest.fn(async () => 'HASH'),
  isZeroAddress: ({address}) =>
    address === 'ZEROS' || address === mockZeroAddress,
};
jest.mock('dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain', () => ({
  EVMChain: () => mockChain,
}));
jest.mock('myWallet/wallet.service', () => ({createWallet: jest.fn()}));
jest.mock('services/logger', () => ({
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

const KEY = `0x${'11'.repeat(32)}`;
const USDT = '0xdAC17F958D2ee523a2206206994597C13D831ec7';
const FRIEND = '0x1796F4516d6e70bfCC8CEF9d40251F590ff4810b';
const refused = {
  userTitle: 'Transaction not sent',
  message: expect.stringMatching(/^The receiver is the address of the USDT/),
};

const open = async type =>
  getCoin(
    null,
    {
      _id: 'c',
      chain_name: 'ethereum',
      symbol: 'USDT',
      type,
      contractAddress: USDT,
      decimal: 6,
      address: ethers.computeAddress(KEY),
      privateKey: KEY,
    },
    null,
    {},
  );

describe('a token payment to the token itself', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => console.error.mockRestore());

  it('is refused by the estimate, the send and the batch', async () => {
    const token = await open('token');
    await expect(
      token.getEstimateFee({toAddress: USDT, amount: '1'}),
    ).rejects.toMatchObject(refused);
    await expect(token.send({to: USDT, amount: '1'})).rejects.toMatchObject(
      refused,
    );
    await expect(
      token.createTokenCall({toAddress: USDT, amount: '1'}),
    ).rejects.toMatchObject(refused);
    expect(mockChain.getEstimateFeeForToken).not.toHaveBeenCalled();
    expect(mockChain.sendToken).not.toHaveBeenCalled();
    expect(mockChain.createTokenCall).not.toHaveBeenCalled();
  });

  it('is not in the way of a payment to a wallet', async () => {
    const token = await open('token');
    await token.getEstimateFee({toAddress: FRIEND, amount: '1'});
    await expect(token.send({to: FRIEND, amount: '1'})).resolves.toBe('HASH');
    await expect(
      token.createTokenCall({toAddress: FRIEND, amount: '1'}),
    ).resolves.toBe('CALL');
    expect(mockChain.getEstimateFeeForToken).toHaveBeenCalledTimes(1);
  });
});

// A payment saved by an older version, or the address of a sale, passes no
// form: the last check is here, for all chains.
describe('a payment to an address of zeros', () => {
  const zeros = {
    userTitle: 'Transaction not sent',
    message: expect.stringMatching(/^The receiver is an address of zeros/),
  };
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => console.error.mockRestore());

  it.each(['coin', 'token'])(
    'is refused by the estimate and by the send of a %s',
    async type => {
      const coin = await open(type);
      await expect(
        coin.getEstimateFee({toAddress: 'ZEROS', amount: '1'}),
      ).rejects.toMatchObject(zeros);
      await expect(coin.send({to: 'ZEROS', amount: '1'})).rejects.toMatchObject(
        zeros,
      );
      ['getEstimateFee', 'getEstimateFeeForToken', 'send', 'sendToken'].forEach(
        name => expect(mockChain[name]).not.toHaveBeenCalled(),
      );
    },
  );

  it.each(['coin', 'token'])(
    'is not in the way of another payment of a %s',
    async type => {
      const coin = await open(type);
      await expect(
        coin.getEstimateFee({toAddress: FRIEND, amount: '1'}),
      ).resolves.toEqual({fee: '1'});
      await expect(coin.send({to: FRIEND, amount: '1'})).resolves.toBe('HASH');
    },
  );
});

// The calls of a batch are saved ready-made: one that an older version added
// passed none of the checks above.
describe('a saved batch', () => {
  const erc20 = new ethers.Interface(['function transfer(address,uint256)']);
  const transfer = to => [
    USDT,
    '0',
    erc20.encodeFunctionData('transfer', [to, 1]),
  ];
  const good = [transfer(FRIEND), [FRIEND, '1', '0x']];
  beforeEach(() => jest.clearAllMocks());

  describe.each(['coin', 'token'])('of a %s', type => {
    it.each([
      [
        'a coin payment to zeros',
        [mockZeroAddress, '1', '0x'],
        /of zeros only/,
      ],
      ['a token payment to zeros', transfer(mockZeroAddress), /of zeros only/],
      ['a token payment to the token', transfer(USDT), /the token itself/],
    ])('with %s is refused as a whole', async (_name, call, message) => {
      const coin = await open(type);
      const calls = [...good, call];
      const refusal = {
        userTitle: 'Transaction not sent',
        message: expect.stringMatching(message),
      };
      await expect(
        coin.getEstimateFeeForBatchTransaction({calls}),
      ).rejects.toMatchObject(refusal);
      await expect(coin.sendBatchTransaction({calls})).rejects.toMatchObject(
        refusal,
      );
      expect(
        mockChain.getEstimateFeeForBatchTransaction,
      ).not.toHaveBeenCalled();
      expect(mockChain.sendBatchTransaction).not.toHaveBeenCalled();
    });

    it('with good payments goes on unchanged', async () => {
      const coin = await open(type);
      await coin.getEstimateFeeForBatchTransaction({calls: good});
      await expect(coin.sendBatchTransaction({calls: good})).resolves.toBe(
        'HASH',
      );
      expect(mockChain.sendBatchTransaction).toHaveBeenCalledWith(
        expect.objectContaining({calls: good}),
      );
    });
  });
});
