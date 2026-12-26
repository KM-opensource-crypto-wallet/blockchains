/**
 * StellarChain WalletConnect signing (stellar_signXDR → personalSign,
 * stellar_signAndSubmitXDR → sendRawTransaction): a transaction that changes
 * who can sign for the account is refused before it is signed.
 *
 * Runner: node-env jest config (image moduleNameMapper).
 */
import {Buffer} from 'buffer';
import {
  Account,
  Asset,
  Horizon,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import {StellarChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/StellarChain';

jest.mock('dok-wallet-blockchain-networks/config/config', () => ({
  config: {
    get STELLAR_NETWORK() {
      return require('@stellar/stellar-sdk').Networks.TESTNET;
    },
  },
}));
// ESM-only and unused by the WalletConnect signing paths.
jest.mock('stellar-hd-wallet', () => ({}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getRPCUrl: jest.fn(() => 'https://horizon.test'),
}));
jest.mock('dok-wallet-blockchain-networks/helper', () => ({
  getExplorerTxUrl: jest.fn(),
  isValidStringWithValue: jest.fn(),
}));

const wallet = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 7));
const other = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 8)).publicKey();
const xdrOf = operation =>
  new TransactionBuilder(new Account(wallet.publicKey(), '1'), {
    fee: '100',
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(operation)
    .setTimeout(0)
    .build()
    .toXDR();

describe('StellarChain WalletConnect signing', () => {
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const addSigner = () =>
    xdrOf(Operation.setOptions({signer: {ed25519PublicKey: other, weight: 1}}));

  it('personalSign refuses a transaction that adds a signer', () => {
    expect(() =>
      StellarChain().personalSign({
        signTypeData: addSigner(),
        privateKey: wallet.secret(),
      }),
    ).toThrow(/who can sign/);
  });

  it('sendRawTransaction refuses it before submitting', async () => {
    await expect(
      StellarChain().sendRawTransaction({
        signTypeData: addSigner(),
        privateKey: wallet.secret(),
      }),
    ).rejects.toThrow(/who can sign/);
  });

  describe('a payment the site asks to send', () => {
    const sendForSite = () =>
      StellarChain()
        .sendRawTransaction({
          signTypeData: xdrOf(
            Operation.payment({
              destination: other,
              asset: Asset.native(),
              amount: '1',
            }),
          ),
          privateKey: wallet.secret(),
        })
        .catch(e => e);
    const receiver = account =>
      jest
        .spyOn(Horizon.Server.prototype, 'loadAccount')
        .mockImplementation(account);
    beforeEach(() => {
      receiver(async () => ({data_attr: {}}));
    });

    it.each([
      [
        'the receiver needs a memo',
        async () => ({data_attr: {'config.memo_required': 'MQ=='}}),
      ],
      [
        'the receiver could not be looked up',
        async () => {
          throw new Error('Network Error');
        },
      ],
    ])('was not sent when %s', async (_, account) => {
      receiver(account);
      const error = await sendForSite();
      expect(error).toBeInstanceOf(Error);
      expect(error.maybeSent).toBeUndefined();
    });

    it('is marked as sent when Horizon took it', async () => {
      jest
        .spyOn(Horizon.Server.prototype, 'submitTransaction')
        .mockResolvedValue({successful: true, hash: 'H'});
      expect(await sendForSite()).toEqual({status: 'success'});
    });

    it('may have been sent when the answer was lost', async () => {
      jest
        .spyOn(Horizon.Server.prototype, 'submitTransaction')
        .mockRejectedValue(
          Object.assign(new Error('504'), {response: {status: 504}}),
        );
      expect(await sendForSite()).toMatchObject({
        maybeSent: true,
        txHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      });
    });

    it('was not sent when Horizon refused it', async () => {
      const refused = Object.assign(new Error('400'), {
        response: {
          status: 400,
          data: {extras: {result_codes: {transaction: 'tx_bad_seq'}}},
        },
      });
      jest
        .spyOn(Horizon.Server.prototype, 'submitTransaction')
        .mockRejectedValue(refused);
      const error = await sendForSite();
      expect(error.message).toMatch(/^Stellar transaction rejected: /);
      expect(error.maybeSent).toBeUndefined();
    });
  });

  it('personalSign still signs a payment', () => {
    const result = StellarChain().personalSign({
      signTypeData: xdrOf(
        Operation.payment({
          destination: other,
          asset: Asset.native(),
          amount: '1',
        }),
      ),
      privateKey: wallet.secret(),
    });
    const signed = TransactionBuilder.fromXDR(
      result.signedXDR,
      Networks.TESTNET,
    );
    expect(signed.signatures).toHaveLength(1);
  });
});
