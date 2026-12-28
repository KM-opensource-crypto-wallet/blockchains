/**
 * RippleChain WalletConnect signing: a transaction that gives another key the
 * right to sign for the account is refused before anything is signed or sent.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/RippleChain.walletConnect.test.js
 */
import {Buffer} from 'buffer';
import {ec as EC} from 'elliptic';
import {deriveAddress, verify} from 'ripple-keypairs';
import {encodeForSigning} from 'ripple-binary-codec';
import {RippleChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/RippleChain';

const mockClient = {
  connect: jest.fn(async () => {}),
  isConnected: jest.fn(() => true),
  autofill: jest.fn(async tx => ({...tx, Sequence: 1, Fee: '12'})),
  submitAndWait: jest.fn(async () => ({result: {hash: 'H'}})),
  on: jest.fn(),
};
jest.mock('xrpl', () => ({
  Client: jest.fn(() => mockClient),
  hashes: {hashSignedTx: () => 'AB'.repeat(32)},
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getRPCUrl: jest.fn(() => 'wss://xrpl.test'),
}));
jest.mock('dok-wallet-blockchain-networks/helper', () => ({
  convertToSmallAmount: jest.fn(),
  getExplorerTxUrl: jest.fn(),
  validateNumber: jest.fn(),
}));

// Any valid secp256k1 key works: autofill is mocked, nothing is broadcast.
const privateKey = '00' + '11'.repeat(32);
const PUBLIC_KEY =
  '034F355BDCB7CC0AF728EF3CCEB9615D90684BB5B2CA5F859AB0F0B704075871AA';
const OTHER = 'rUn84CUYbNjRoTQ6mSW7BVJPSVJNLb1QLo';
const payload = tx => ({signTypeData: {transaction: {tx_json: tx}}});

describe('RippleChain WalletConnect signing', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    console.error.mockRestore();
  });

  it.each(['signRawTransaction', 'sendRawTransaction'])(
    '%s refuses SetRegularKey without signing or sending',
    async method => {
      await expect(
        RippleChain()[method]({
          payload: payload({
            TransactionType: 'SetRegularKey',
            RegularKey: OTHER,
          }),
          privateKey,
        }),
      ).rejects.toThrow(/sign for your XRP account/);
      expect(mockClient.autofill).not.toHaveBeenCalled();
      expect(mockClient.submitAndWait).not.toHaveBeenCalled();
    },
  );

  it.each(['signRawTransaction', 'sendRawTransaction'])(
    '%s refuses a request without a transaction in it',
    async method => {
      await expect(
        RippleChain()[method]({
          payload: {signTypeData: {tx_json: {TransactionType: 'Payment'}}},
          privateKey,
        }),
      ).rejects.toThrow(/could not be read/);
      expect(mockClient.autofill).not.toHaveBeenCalled();
      expect(mockClient.submitAndWait).not.toHaveBeenCalled();
    },
  );

  describe('a payment the site asks to send', () => {
    const sendForSite = () =>
      RippleChain()
        .sendRawTransaction({
          payload: payload({
            TransactionType: 'Payment',
            Destination: OTHER,
            Amount: '1',
          }),
          privateKey,
        })
        .catch(e => e);

    it('may have been sent when the answer was lost', async () => {
      mockClient.submitAndWait.mockRejectedValueOnce(
        new Error('socket closed'),
      );
      expect(await sendForSite()).toMatchObject({
        maybeSent: true,
        txHash: expect.stringMatching(/^[0-9A-F]{64}$/),
      });
    });

    it('was not sent when the network refused it', async () => {
      mockClient.submitAndWait.mockRejectedValueOnce(
        new Error('Transaction failed, temMALFORMED: Malformed transaction.'),
      );
      const error = await sendForSite();
      expect(error).toBeInstanceOf(Error);
      expect(error.maybeSent).toBeUndefined();
    });
  });

  it('still signs a payment', async () => {
    const signed = await RippleChain().signRawTransaction({
      payload: payload({
        TransactionType: 'Payment',
        Destination: OTHER,
        Amount: '1',
      }),
      privateKey,
    });
    expect(signed.TxnSignature).toEqual(expect.any(String));
  });

  // The ledger format also takes a type as its code; it is checked, and
  // signed, as its name.
  it.each(['signRawTransaction', 'sendRawTransaction'])(
    '%s refuses SetRegularKey and SignerListSet given as their codes',
    async method => {
      await expect(
        RippleChain()[method]({
          payload: payload({TransactionType: 5, RegularKey: OTHER}),
          privateKey,
        }),
      ).rejects.toThrow(/sign for your XRP account/);
      await expect(
        RippleChain()[method]({
          payload: payload({
            TransactionType: 12,
            SignerQuorum: 1,
            SignerEntries: [{SignerEntry: {Account: OTHER, SignerWeight: 1}}],
          }),
          privateKey,
        }),
      ).rejects.toThrow(/sign for your XRP account/);
      expect(mockClient.autofill).not.toHaveBeenCalled();
      expect(mockClient.submitAndWait).not.toHaveBeenCalled();
    },
  );

  it.each(['signRawTransaction', 'sendRawTransaction'])(
    '%s refuses another account and switching off the main key',
    async method => {
      await expect(
        RippleChain()[method]({
          payload: payload({
            TransactionType: 'Payment',
            Account: OTHER,
            Destination: OTHER,
            Amount: '1',
          }),
          privateKey,
        }),
      ).rejects.toThrow(/another XRP account/);
      await expect(
        RippleChain()[method]({
          payload: payload({TransactionType: 'AccountSet', SetFlag: '4'}),
          privateKey,
        }),
      ).rejects.toThrow(/switches off the key/);
      expect(mockClient.connect).not.toHaveBeenCalled();
      expect(mockClient.autofill).not.toHaveBeenCalled();
    },
  );

  it('refuses a type that is neither a name nor a known code', async () => {
    for (const TransactionType of [9999, ['Payment'], {name: 'Payment'}]) {
      await expect(
        RippleChain().signRawTransaction({
          payload: payload({TransactionType, Destination: OTHER, Amount: '1'}),
          privateKey,
        }),
      ).rejects.toThrow(/does not name/);
    }
    expect(mockClient.autofill).not.toHaveBeenCalled();
  });

  // The XRP Ledger never carries a NetworkID; one is a transaction for
  // another network that the same key controls.
  it.each(['signRawTransaction', 'sendRawTransaction'])(
    '%s refuses a transaction that names a network',
    async method => {
      await expect(
        RippleChain()[method]({
          payload: payload({
            TransactionType: 'Payment',
            Destination: OTHER,
            Amount: '1',
            NetworkID: 21337,
          }),
          privateKey,
        }),
      ).rejects.toThrow(/another network \(network ID 21337\).*not signed/);
      expect(mockClient.autofill).not.toHaveBeenCalled();
      expect(mockClient.submitAndWait).not.toHaveBeenCalled();
    },
  );

  it.each(['signRawTransaction', 'sendRawTransaction'])(
    '%s refuses a network the node fills in',
    async method => {
      mockClient.autofill.mockImplementationOnce(async tx => ({
        ...tx,
        Sequence: 1,
        Fee: '12',
        NetworkID: 21337,
      }));
      await expect(
        RippleChain()[method]({
          payload: payload({
            TransactionType: 'Payment',
            Destination: OTHER,
            Amount: '1',
          }),
          privateKey,
        }),
      ).rejects.toThrow(/another network/);
      expect(mockClient.submitAndWait).not.toHaveBeenCalled();
    },
  );

  it('signs a payment given as its code under the name Payment', async () => {
    const signed = await RippleChain().signRawTransaction({
      payload: payload({TransactionType: 0, Destination: OTHER, Amount: '1'}),
      privateKey,
    });
    expect(signed.TransactionType).toBe('Payment');
    expect(signed.TxnSignature).toEqual(expect.any(String));
    expect(mockClient.autofill.mock.calls[0][0].TransactionType).toBe(
      'Payment',
    );
  });

  // Guards the copy of the type table in helper/xrplTxReview.js: every code
  // the installed codecs know must map to the same name there.
  it('keeps the type-code table in step with the installed codecs', () => {
    const {
      XRPL_TRANSACTION_TYPE_NAMES,
    } = require('dok-wallet-blockchain-networks/helper/xrplTxReview');
    const tables = [
      require('ripple-binary-codec/dist/enums/definitions.json'),
      require('xrpl/node_modules/ripple-binary-codec/dist/enums/definitions.json'),
    ];
    for (const {TRANSACTION_TYPES} of tables) {
      for (const [name, code] of Object.entries(TRANSACTION_TYPES)) {
        if (code >= 0) {
          expect([code, XRPL_TRANSACTION_TYPE_NAMES[code]]).toEqual([
            code,
            name,
          ]);
        }
      }
    }
  });
});

// Keys as the phone gives them: the plain 32 bytes. 1 of 256 starts with ED,
// which is also how the ledger writes an ed25519 key.
it.each(['11', 'ed', 'ED', '00'])(
  'signs for the account of a phone key that starts with %s',
  async start => {
    const key = start + 'a7'.repeat(31);
    const publicKey = new EC('secp256k1')
      .keyFromPrivate(key, 'hex')
      .getPublic()
      .encodeCompressed('hex')
      .toUpperCase();
    const signed = await RippleChain().signRawTransaction({
      payload: payload({
        TransactionType: 'Payment',
        Account: deriveAddress(publicKey),
        Destination: OTHER,
        Amount: '1',
      }),
      privateKey: key,
    });
    expect(signed.SigningPubKey).toBe(publicKey);
    expect(
      verify(encodeForSigning(signed), signed.TxnSignature, publicKey),
    ).toBe(true);
  },
);

describe('signMessage', () => {
  const sign = signTypeData =>
    RippleChain().signMessage({signTypeData, privateKey});
  beforeEach(() => jest.spyOn(console, 'error').mockImplementation(() => {}));
  afterEach(() => console.error.mockRestore());

  it('signs the text of the request', () => {
    const text = 'Log in to example.org ✓';
    const hex = Buffer.from(text, 'utf8').toString('hex').toUpperCase();
    expect(verify(hex, sign(text), PUBLIC_KEY)).toBe(true);
  });

  it.each([
    ['no text', undefined],
    ['an empty text', ''],
    ['an object', {message: 'hi'}],
    ['the start of a transaction', 'STX\0\x12'],
    ['the start of a multi-signed one', 'SMT\0'],
    ['the start of a payment channel claim', 'CLM\0abc'],
  ])('refuses %s', (_, value) => {
    expect(() => sign(value)).toThrow();
  });
});
