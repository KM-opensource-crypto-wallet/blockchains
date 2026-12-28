/**
 * HederaChain.send with the real library: one node takes the payment and its
 * answer is lost, the next one refuses it. The library shows the last answer
 * only, but the payment may have gone out.
 *
 * Runner: node-env jest config (same as HederaChain.test.js).
 */
import {TransferTransaction} from '@hiero-ledger/sdk';
import {HederaChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/HederaChain';
import {isMaybeSent} from 'dok-wallet-blockchain-networks/helper/sendErrors';

jest.mock('dok-wallet-blockchain-networks/service/Hedera', () => ({
  HEDERA: {
    getAccountByEvmAddress: async () => '0.0.5005',
    getAccountInfo: async () => ({data: null}),
  },
}));
jest.mock('myWallet/wallet.service', () => ({createWallet: jest.fn()}));
jest.mock('dok-wallet-blockchain-networks/helper', () => ({
  getExplorerTxUrl: jest.fn(),
  HEDERA_UNACTIVATED_MESSAGE: 'not active',
  HEDERA_KEY_MISMATCH_MESSAGE: 'other key',
}));

// The numbers of the network's answers.
const EXPIRED = 4;
const BALANCE_TOO_LOW = 10;
const DUPLICATE = 11;

const sendWith = async answers => {
  const waiting = [...answers];
  const ask = jest
    .spyOn(TransferTransaction.prototype, '_executeRequestWithGrpcDeadline')
    .mockImplementation(async () => {
      const next = waiting.shift() ?? answers[answers.length - 1];
      if (next === 'lost') {
        throw Object.assign(new Error('DEADLINE_EXCEEDED'), {
          code: 4,
          details: 'deadline',
        });
      }
      return {nodeTransactionPrecheckCode: next};
    });
  const error = await HederaChain()
    .send({
      to: '0.0.1234',
      from: '0.0.5005',
      amount: '1',
      privateKey: `0x${'11'.repeat(32)}`,
      transactionFee: '0.1',
    })
    .catch(e => e);
  return {error, asked: ask.mock.calls.length};
};

beforeEach(() => jest.spyOn(console, 'error').mockImplementation(() => {}));
afterEach(() => jest.restoreAllMocks());

it.each([
  ['too old', EXPIRED],
  ['known already', DUPLICATE],
  ['not covered by the balance', BALANCE_TOO_LOW],
])(
  'may have been sent when the next node calls it %s',
  async (_, answer) => {
    const {error, asked} = await sendWith(['lost', answer]);
    expect(asked).toBeGreaterThan(1);
    expect(isMaybeSent(error)).toBe(true);
  },
  60000,
);

it('was not sent when every node refused it', async () => {
  const {error} = await sendWith([BALANCE_TOO_LOW]);
  expect(error).toBeInstanceOf(Error);
  expect(isMaybeSent(error)).toBe(false);
}, 60000);
