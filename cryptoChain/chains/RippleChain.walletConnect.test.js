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
  submit: jest.fn(),
  getLedgerIndex: jest.fn(async () => 500),
  request: jest.fn(),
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

  it.each([
    ['signRawTransaction', {}],
    ['sendRawTransaction', {}],
    // The standard form belongs to xrpl_signTransaction only.
    ['sendRawTransaction', {tx_json: {TransactionType: 'Payment'}}],
  ])(
    '%s refuses a request without a transaction in it',
    async (method, signTypeData) => {
      await expect(
        RippleChain()[method]({payload: {signTypeData}, privateKey}),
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

  it.each(['signRawTransaction', 'sendRawTransaction'])(
    '%s takes the amount of a token only as a decimal number',
    async method => {
      const run = value =>
        RippleChain()[method]({
          payload: payload({
            TransactionType: 'Payment',
            Destination: OTHER,
            Amount: {currency: 'USD', issuer: OTHER, value},
          }),
          privateKey,
        });
      await expect(run('0x186A0')).rejects.toThrow(/Amount.*not signed/);
      expect(mockClient.autofill).not.toHaveBeenCalled();
      await expect(run('10.5')).resolves.toBeDefined();
    },
  );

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

/*
 * {tx_json, autofill, submit}: the request says whether the wallet sends it.
 * Sites compare the answer with what they asked for. A difference reads as
 * "failed" there, after the money went out.
 */
describe('the standard form', () => {
  const ACCOUNT = deriveAddress(PUBLIC_KEY);
  const HASH = 'AB'.repeat(32);
  const PAYMENT = {
    TransactionType: 'Payment',
    Account: ACCOUNT,
    Destination: OTHER,
    Amount: '1',
  };
  const COMPLETE = {
    ...PAYMENT,
    Fee: '10',
    Sequence: 7,
    LastLedgerSequence: 520,
  };
  const FOUND = {
    result: {validated: true, meta: {TransactionResult: 'tesSUCCESS'}},
  };
  const NOT_FOUND = Object.assign(new Error('not found'), {
    data: {error: 'txnNotFound'},
  });
  const onPending = jest.fn();
  const ask = async signTypeData => {
    const answer = RippleChain()
      .signRawTransaction({payload: {signTypeData}, privateKey, onPending})
      .catch(e => e);
    await jest.advanceTimersByTimeAsync(10 * 60 * 1000);
    return answer;
  };
  const expectNothingSent = () => {
    expect(mockClient.submit).not.toHaveBeenCalled();
    expect(mockClient.submitAndWait).not.toHaveBeenCalled();
  };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    // As the library does it: only what is missing.
    mockClient.autofill.mockImplementation(async tx => ({
      Sequence: 1,
      Fee: '12',
      LastLedgerSequence: 520,
      ...tx,
    }));
    mockClient.submit.mockResolvedValue({
      result: {engine_result: 'tesSUCCESS'},
    });
    mockClient.getLedgerIndex.mockResolvedValue(500);
    mockClient.request.mockResolvedValue(FOUND);
  });
  afterEach(() => {
    jest.useRealTimers();
    console.error.mockRestore();
    mockClient.autofill.mockImplementation(async tx => ({
      ...tx,
      Sequence: 1,
      Fee: '12',
    }));
  });

  it.each([
    ['missing', {}],
    ['on', {submit: true}],
  ])('signs and sends with submit %s', async (_, extra) => {
    const answer = await ask({tx_json: PAYMENT, ...extra});
    expect(answer).toEqual({
      tx_json: {
        ...PAYMENT,
        Sequence: 1,
        Fee: '12',
        LastLedgerSequence: 520,
        SigningPubKey: PUBLIC_KEY,
        TxnSignature: expect.any(String),
        hash: HASH,
      },
    });
    const {hash, ...signed} = answer.tx_json;
    expect(
      verify(encodeForSigning(signed), signed.TxnSignature, PUBLIC_KEY),
    ).toBe(true);
    expect(mockClient.submit).toHaveBeenCalledTimes(1);
    expect(mockClient.submit).toHaveBeenCalledWith(signed);
    expect(onPending).not.toHaveBeenCalled();
  });

  it.each([
    ['at the top', {submit: false}],
    ['in the options', {options: {submit: false}}],
  ])('only signs with submit off %s', async (_, extra) => {
    const answer = await ask({tx_json: PAYMENT, ...extra});
    expect(answer.tx_json).toMatchObject({...PAYMENT, hash: HASH});
    expect(answer.tx_json.TxnSignature).toEqual(expect.any(String));
    expectNothingSent();
  });

  it.each([[{}], [{submit: false}], [{autofill: false}]])(
    'keeps every field the site set: %j',
    async extra => {
      expect((await ask({tx_json: COMPLETE, ...extra})).tx_json).toMatchObject(
        COMPLETE,
      );
    },
  );

  it('fills in nothing when the site says so', async () => {
    await ask({tx_json: COMPLETE, autofill: false});
    expect(mockClient.autofill).not.toHaveBeenCalled();
    mockClient.submit.mockClear();
    const {Fee, ...withoutFee} = COMPLETE;
    expect((await ask({tx_json: withoutFee, autofill: false})).message).toMatch(
      /no network fee.*not signed/,
    );
    expectNothingSent();
  });

  it.each([[{}], [{submit: false}], [{autofill: false}]])(
    'signs nothing when the last ledger of the site has passed: %j',
    async extra => {
      for (const ledger of [520, 9000]) {
        mockClient.getLedgerIndex.mockResolvedValue(ledger);
        const answer = await ask({tx_json: COMPLETE, ...extra});
        expect(answer).toBeInstanceOf(Error);
        expect(answer.message).toMatch(/time .* is over.*not signed/i);
        expect(answer.maybeSent).toBeUndefined();
      }
      expectNothingSent();
    },
  );

  it('signs nothing when nobody can say whether it has passed', async () => {
    mockClient.getLedgerIndex.mockRejectedValue(new Error('timeout'));
    expect(await ask({tx_json: COMPLETE})).toBeInstanceOf(Error);
    expectNothingSent();
  });

  // A ledger hours away must not keep the user waiting for hours.
  it('gives the site the hash when the network takes long', async () => {
    mockClient.request.mockRejectedValue(NOT_FOUND);
    const tx = {...COMPLETE, LastLedgerSequence: 4000000000};
    expect((await ask({tx_json: tx})).tx_json.hash).toBe(HASH);
    expect(onPending).toHaveBeenCalledTimes(1);
    const asked = mockClient.request.mock.calls.length;
    expect(asked).toBeLessThan(50);
    await jest.advanceTimersByTimeAsync(10 * 60 * 1000);
    expect(mockClient.request).toHaveBeenCalledTimes(asked);
  });

  it('asks again after a question without an answer', async () => {
    mockClient.request
      .mockRejectedValueOnce(new Error('socket closed'))
      .mockRejectedValueOnce(NOT_FOUND)
      .mockResolvedValue(FOUND);
    expect((await ask({tx_json: PAYMENT})).tx_json.hash).toBe(HASH);
    expect(onPending).not.toHaveBeenCalled();
    expect(mockClient.submit).toHaveBeenCalledTimes(1);
  });

  it('says that it was not sent once its last ledger closed without it', async () => {
    mockClient.request.mockRejectedValue(NOT_FOUND);
    mockClient.getLedgerIndex.mockResolvedValueOnce(500).mockResolvedValue(521);
    const answer = await ask({tx_json: COMPLETE});
    expect(answer.message).toMatch(/Nothing was sent/);
    expect(answer.maybeSent).toBeUndefined();
  });

  it('may have been sent when the answer was lost', async () => {
    mockClient.submit.mockRejectedValue(new Error('socket closed'));
    expect(await ask({tx_json: PAYMENT})).toMatchObject({
      maybeSent: true,
      txHash: HASH,
    });
  });

  it('was not sent when the network refused it', async () => {
    mockClient.submit.mockResolvedValue({
      result: {
        engine_result: 'temBAD_FEE',
        engine_result_message: 'Invalid fee.',
      },
    });
    const answer = await ask({tx_json: PAYMENT});
    expect(answer.message).toMatch(/refused.*temBAD_FEE.*Nothing was sent/);
    expect(answer.maybeSent).toBeUndefined();
  });

  // It cannot land any more, unless it already has: a few ledgers show that.
  // "Pending" would look like a payment that is on its way.
  it('was not sent when it can no longer land', async () => {
    mockClient.submit.mockResolvedValue({
      result: {
        engine_result: 'tefPAST_SEQ',
        engine_result_message: 'This sequence number has already passed.',
        validated_ledger_index: 500,
      },
    });
    let ledger = 500;
    mockClient.getLedgerIndex.mockImplementation(async () => ledger++);
    mockClient.request.mockRejectedValue(NOT_FOUND);
    const tx = {...COMPLETE, LastLedgerSequence: 900000};
    const answer = await ask({tx_json: tx});
    expect(answer.message).toMatch(/tefPAST_SEQ.*Nothing was sent/);
    expect(answer.maybeSent).toBeUndefined();
    expect(onPending).not.toHaveBeenCalled();
    // Looked for before it said so.
    expect(mockClient.request.mock.calls.length).toBeGreaterThan(3);
  });

  it('was sent when it had already landed', async () => {
    mockClient.submit.mockResolvedValue({
      result: {engine_result: 'tefPAST_SEQ', validated_ledger_index: 500},
    });
    mockClient.request
      .mockRejectedValueOnce(NOT_FOUND)
      .mockResolvedValue(FOUND);
    expect((await ask({tx_json: COMPLETE})).tx_json.hash).toBe(HASH);
  });

  it('is an error when the ledger took it and it failed there', async () => {
    mockClient.request.mockResolvedValue({
      result: {validated: true, meta: {TransactionResult: 'tecPATH_DRY'}},
    });
    const answer = await ask({tx_json: PAYMENT});
    expect(answer.message).toMatch(/failed \(tecPATH_DRY\)/);
    expect(answer.maybeSent).toBeUndefined();
  });

  it.each([
    ['a shared account', {tx_signer: OTHER}, {}],
    ['a key that is not ours', {}, {SigningPubKey: `02${'11'.repeat(32)}`}],
    ['two transactions', {transaction: PAYMENT}, {}],
    ['a switch that is a text', {submit: 'false'}, {}],
    ['a field it cannot sign', {}, {CredentialIDs: ['AB'.repeat(32)]}],
    ['an amount of 5e9', {}, {Amount: '5e9'}],
    ['another account', {}, {Account: OTHER}],
    ['another network', {}, {NetworkID: 21337}],
    ['a new key', {}, {TransactionType: 'SetRegularKey', RegularKey: OTHER}],
  ])('refuses %s before it asks the network', async (_, extra, fields) => {
    const answer = await ask({tx_json: {...PAYMENT, ...fields}, ...extra});
    expect(answer).toBeInstanceOf(Error);
    expect(answer.message).toMatch(/not signed/);
    expect(mockClient.connect).not.toHaveBeenCalled();
    expectNothingSent();
  });
});

// The request screen says that such a field is left out. The library that sends
// can know a field that the one that signs does not, and the signature would
// not fit.
it.each(['signRawTransaction', 'sendRawTransaction'])(
  '%s leaves out what it does not sign in the older form',
  async method => {
    jest.clearAllMocks();
    mockClient.autofill.mockImplementationOnce(async tx => ({
      ...tx,
      Sequence: 1,
      Fee: '12',
    }));
    await RippleChain()[method]({
      payload: payload({
        TransactionType: 'Payment',
        Destination: OTHER,
        Amount: '1',
        CredentialIDs: ['AB'.repeat(32)],
      }),
      privateKey,
    });
    const [tx] = mockClient.autofill.mock.calls[0];
    expect(tx).toMatchObject({Destination: OTHER, Amount: '1'});
    expect(tx).not.toHaveProperty('CredentialIDs');
  },
);

// With a ticket the network wants 0 there. Both versions of the library fill
// in the number of the account, and the network refuses that.
it.each([
  ['the standard form', tx => ({tx_json: tx, submit: false})],
  ['the older form', tx => ({transaction: tx})],
])('gives a transaction with a ticket the sequence 0: %s', async (_, form) => {
  mockClient.autofill.mockImplementationOnce(async tx => ({
    ...tx,
    Sequence: tx.Sequence ?? 7,
    Fee: '12',
  }));
  const answer = await RippleChain().signRawTransaction({
    payload: {
      signTypeData: form({
        TransactionType: 'Payment',
        Destination: OTHER,
        Amount: '1',
        TicketSequence: 42,
      }),
    },
    privateKey,
  });
  expect(answer.tx_json ?? answer).toMatchObject({
    Sequence: 0,
    TicketSequence: 42,
  });
});
