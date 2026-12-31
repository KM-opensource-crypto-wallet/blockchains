/**
 * TonChain.sendRawTransaction (WalletConnect ton_sendMessage): reads the TON
 * Connect sendTransaction request from signTypeData, rejects an expired
 * `valid_until`, and passes a future one as the wallet transfer timeout.
 * Also: token sends and balances check the jetton wallet the node names;
 * native sends bounce only to an active account whose address asks for it,
 * refuse a testnet address, and re-read the balance before Max (the whole
 * balance goes only while it is still what was shown); a send is confirmed once
 * the wallet's seqno has moved past the one it was sent with. The history says
 * when a payment went back, and writes the wallet's address as the wallet does.
 *
 * Runner: node-env jest config without the uuid mapper (like the Solana
 * suites). Network is stubbed at TonClient.prototype.open.
 */
import {Buffer} from 'buffer';
import {
  Address,
  beginCell,
  Cell,
  JettonMaster,
  loadMessageRelaxed,
  TonClient,
  TupleReader,
  WalletContractV4,
} from '@ton/ton';
import {keyPairFromSeed} from '@ton/crypto';
import {TonChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/TonChain';
import {convertToSmallAmount} from 'dok-wallet-blockchain-networks/helper';
import {TonScan} from 'dok-wallet-blockchain-networks/service/tonScan';
import {TOKEN_NOT_MOVED_MESSAGE} from 'dok-wallet-blockchain-networks/helper/sendErrors';

jest.mock('dok-wallet-blockchain-networks/helper', () => ({
  convertToSmallAmount: jest.fn(),
  getExplorerTxUrl: jest.fn(),
  isValidStringWithValue: jest.fn(v => typeof v === 'string' && v.length > 0),
  parseBalance: jest.fn(v => v),
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getRPCUrl: jest.fn(() => 'http://localhost'),
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcSession', () => ({
  buildRpcProxyUrl: jest.fn(() => null),
  rpcSessionAdapter: jest.fn(),
}));
jest.mock('dok-wallet-blockchain-networks/service/tonScan', () => ({
  TonScan: {getTokenDecimals: jest.fn(async () => null)},
}));
jest.mock('utils/wlData', () => ({WL_APP_NAME: 'DOK Wallet'}));
jest.mock('dok-wallet-blockchain-networks/config/config', () => ({
  IS_SANDBOX: false,
}));

const seed = Buffer.alloc(32, 9);
const privateKey = seed.toString('hex');
const keyPair = keyPairFromSeed(seed);
const wallet = WalletContractV4.create({
  publicKey: keyPair.publicKey,
  workchain: 0,
});
const SEQNO = 7;
const RECIPIENT = 'EQD2NmD_lH5f5u1Kj3KfGyTvhZSX0Eg6qp2a5IQUKXxOG21n';
const RECIPIENT_ADDRESS = Address.parse(RECIPIENT);
// The same account in its other forms (TEP-2 flags).
const NON_BOUNCEABLE = RECIPIENT_ADDRESS.toString({bounceable: false});
const TEST_ONLY = RECIPIENT_ADDRESS.toString({testOnly: true});
const RAW = RECIPIENT_ADDRESS.toRawString();
// Decimal amount → smallest units, like helper/convertToSmallAmount.
const toSmallUnits = (value, decimals) =>
  (
    (BigInt(Math.round(Number(value) * 1e9)) * 10n ** BigInt(decimals)) /
    10n ** 9n
  ).toString();

const nowSeconds = () => Math.floor(Date.now() / 1000);

// WalletV4 signing message: signature(512) · subwallet_id(32) · valid_until(32)
// · seqno(32). Reads valid_until straight out of the returned external boc.
const readValidUntil = boc => {
  const slice = Cell.fromBase64(boc).beginParse();
  slice.skip(512);
  slice.loadUint(32); // subwallet_id
  return slice.loadUint(32);
};

const readSeqno = boc => {
  const slice = Cell.fromBase64(boc).beginParse();
  slice.skip(512 + 32 + 32);
  return slice.loadUint(32);
};

// ... and · operation(8) · the send mode of the first message(8).
const readMode = body => {
  const slice = body.beginParse();
  slice.skip(512 + 32 + 32 + 32 + 8);
  return slice.loadUint(8);
};
// Pays the fee from the wallet (1), and goes on with the next seqno when a
// message cannot be sent (2).
const MODE = 3;
const WHOLE_BALANCE_MODE = 128;

// A comment: 32 zero bits, then the text.
const readText = cell => cell.beginParse().skip(32).loadStringTail();

const request = overrides => ({
  valid_until: nowSeconds() + 300,
  network: '-239',
  from: wallet.address.toRawString(),
  messages: [{address: RECIPIENT, amount: '1000000'}],
  ...overrides,
});

describe('TonChain.sendRawTransaction (ton_sendMessage)', () => {
  let opened;
  let stateOf;
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    opened = {
      getSeqno: jest.fn(async () => SEQNO),
      send: jest.spyOn(TonClient.prototype, 'sendMessage').mockResolvedValue(),
      createTransfer: jest.fn(args => wallet.createTransfer(args)),
    };
    jest.spyOn(TonClient.prototype, 'open').mockReturnValue(opened);
    stateOf = jest
      .spyOn(TonClient.prototype, 'getContractState')
      .mockResolvedValue({state: 'active', balance: 1000000000n});
    jest.spyOn(TonClient.prototype, 'runMethod').mockResolvedValue({
      stack: new TupleReader([{type: 'int', value: BigInt(SEQNO)}]),
    });
    jest
      .spyOn(TonClient.prototype, 'estimateExternalMessageFee')
      .mockResolvedValue({
        source_fees: {fwd_fee: 1, in_fwd_fee: 1, gas_fee: 1, storage_fee: 1},
      });
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const paySite = overrides =>
    TonChain().sendRawTransaction({
      signTypeData: [request(overrides)],
      privateKey,
    });

  it('moves on to the next seqno also when the money cannot be sent', async () => {
    const {boc} = await paySite({});
    expect(readMode(Cell.fromBase64(boc))).toBe(MODE);
  });

  describe('a request the wallet cannot pay', () => {
    it.each([
      [
        'its amount alone is more',
        [{address: RECIPIENT, amount: '2000000000'}],
      ],
      [
        'its amounts together are more',
        [
          {address: RECIPIENT, amount: '600000000'},
          {address: NON_BOUNCEABLE, amount: '600000000'},
        ],
      ],
      // 1 TON less 10000 nanotons; the fee is 15004.
      [
        'nothing is left for the fee',
        [{address: RECIPIENT, amount: '999990000'}],
      ],
    ])('is not sent when %s', async (_, messages) => {
      await expect(paySite({messages})).rejects.toMatchObject({
        userTitle: 'Transaction not sent',
        message: expect.stringMatching(/^The wallet does not have enough TON/),
      });
      expect(opened.send).not.toHaveBeenCalled();
    });

    it('is sent when amount and fee are covered', async () => {
      await paySite({messages: [{address: RECIPIENT, amount: '999984996'}]});
      expect(opened.send).toHaveBeenCalledTimes(1);
    });

    it('is sent when nobody says how much the wallet has', async () => {
      stateOf.mockImplementation(async address => {
        if (address.equals(wallet.address)) {
          throw new Error('429');
        }
        return {state: 'active', balance: 1n};
      });
      await paySite({messages: [{address: RECIPIENT, amount: '2000000000'}]});
      expect(opened.send).toHaveBeenCalledTimes(1);
    });

    it('is sent when only the fee is not known', async () => {
      TonClient.prototype.estimateExternalMessageFee.mockRejectedValue(
        new Error('429'),
      );
      await paySite({messages: [{address: RECIPIENT, amount: '999990000'}]});
      expect(opened.send).toHaveBeenCalledTimes(1);
    });

    // Another device pays while the balance is read: with the seqno from before
    // the network refuses this payment, instead of making a part of it.
    it('is signed with the seqno from before the balance was read', async () => {
      let seqno = SEQNO;
      opened.getSeqno.mockImplementation(async () => seqno);
      stateOf.mockImplementation(async () => {
        seqno = SEQNO + 1;
        return {state: 'active', balance: 1000000000n};
      });
      const {boc} = await paySite({});
      expect(readSeqno(boc)).toBe(SEQNO);
    });

    // The wallet contract leaves out a payment it has no money for and makes
    // the others, so the request would be done in part.
    describe('and asks for several payments', () => {
      const messages = [
        {address: RECIPIENT, amount: '400000000'},
        {address: NON_BOUNCEABLE, amount: '500000000'},
      ];

      it('is sent when all of them and the fee are covered', async () => {
        await paySite({messages});
        expect(opened.send).toHaveBeenCalledTimes(1);
      });

      it.each(['balance', 'fee'])(
        'is not sent without an answer about the %s',
        async missing => {
          if (missing === 'fee') {
            TonClient.prototype.estimateExternalMessageFee.mockRejectedValue(
              new Error('429'),
            );
          } else {
            stateOf.mockImplementation(async address => {
              if (address.equals(wallet.address)) {
                throw new Error('429');
              }
              return {state: 'active', balance: 1n};
            });
          }
          await expect(paySite({messages})).rejects.toMatchObject({
            userTitle: 'Transaction not sent',
            message: expect.stringMatching(/could not be checked/),
          });
          expect(opened.send).not.toHaveBeenCalled();
        },
      );
    });
  });

  // TON Connect: a wallet on another network must not send.
  describe('the network the site names', () => {
    it.each(['-3', -3, 'ton:-3', 'testnet'])(
      'is not the one of this app: %p',
      async network => {
        await expect(paySite({network})).rejects.toMatchObject({
          userTitle: 'Transaction not sent',
          message: expect.stringMatching(/another TON network/),
        });
        expect(opened.getSeqno).not.toHaveBeenCalled();
        expect(opened.send).not.toHaveBeenCalled();
      },
    );

    it.each(['-239', -239, 'ton:-239', 'mainnet', undefined, null, ''])(
      'is the one of this app, or left out: %p',
      async network => {
        await paySite({network});
        expect(opened.send).toHaveBeenCalledTimes(1);
      },
    );

    it('counts for a signature too', async () => {
      const sign = network =>
        TonChain().signMessage({
          signTypeData: [{type: 'text', text: 'Hello', network}],
          privateKey,
          domain: 'https://app.example.com',
        });
      await expect(sign('-3')).rejects.toThrow(/another TON network/);
      await expect(sign('-239')).resolves.toHaveProperty('signature');
      await expect(sign(undefined)).resolves.toHaveProperty('signature');
    });
  });

  // The rules of the app's own payments.
  describe('where the money of a site goes', () => {
    const pay = (...addresses) =>
      TonChain().sendRawTransaction({
        signTypeData: [
          request({
            messages: addresses.map(address => ({address, amount: '1000000'})),
          }),
        ],
        privateKey,
      });
    const bounces = () =>
      opened.createTransfer.mock.calls[0][0].messages.map(
        message => message.info.bounce,
      );

    it('comes back from a contract that fails, when its address asks for that', async () => {
      await pay(RECIPIENT, NON_BOUNCEABLE, RAW);
      expect(bounces()).toEqual([true, false, false]);
    });

    it('stays at an address nobody has set up yet', async () => {
      stateOf.mockImplementation(async address =>
        address.equals(wallet.address)
          ? {state: 'active', balance: 1000000000n}
          : {state: 'uninitialized', balance: 0n},
      );
      await pay(RECIPIENT);
      expect(bounces()).toEqual([false]);
    });

    it('is not sent to a testnet address', async () => {
      await expect(pay(RECIPIENT, TEST_ONLY)).rejects.toMatchObject({
        userTitle: 'Transaction not sent',
        message: expect.stringMatching(/testnet address/),
      });
      expect(opened.send).not.toHaveBeenCalled();
    });
  });

  it('passes a future valid_until (seconds) as the transfer timeout', async () => {
    const validUntil = nowSeconds() + 300;
    const {boc} = await TonChain().sendRawTransaction({
      signTypeData: [request({valid_until: validUntil})],
      privateKey,
    });

    expect(opened.createTransfer).toHaveBeenCalledTimes(1);
    const args = opened.createTransfer.mock.calls[0][0];
    expect(args).toMatchObject({seqno: SEQNO, timeout: validUntil});
    expect(args.messages).toHaveLength(1);
    expect(args.secretKey).toEqual(keyPair.secretKey);
    expect(readValidUntil(boc)).toBe(validUntil);
    expect(opened.send).toHaveBeenCalledTimes(1);
  });

  it('says that it may have been sent when the answer was lost', async () => {
    opened.send.mockRejectedValue(new Error('timeout'));
    await expect(
      TonChain().sendRawTransaction({signTypeData: [request({})], privateKey}),
    ).rejects.toMatchObject({maybeSent: true});
  });

  describe('the first payment of a new wallet', () => {
    const sendFirst = () =>
      TonChain()
        .sendRawTransaction({signTypeData: [request({})], privateKey})
        .catch(e => e);
    const states = state =>
      jest
        .spyOn(TonClient.prototype, 'getContractState')
        .mockImplementation(state);
    beforeEach(() => {
      opened.getSeqno.mockResolvedValue(0);
    });

    it('is not sent when the wallet does not have that much', async () => {
      states(async () => ({state: 'uninitialized', balance: 1000000n}));
      const error = await sendFirst();
      expect(error.message).toMatch(/does not have enough TON/);
      expect(opened.send).not.toHaveBeenCalled();
    });

    // Large messages: together with setting the wallet up 0.08 TON.
    it.each([
      ['is not sent', 1980014999n, 0],
      ['is sent', 1980015000n, 1],
    ])(
      '%s with several payments when %s nanotons are there',
      async (_, balance, times) => {
        states(async () => ({state: 'uninitialized', balance}));
        TonClient.prototype.estimateExternalMessageFee.mockResolvedValue({
          source_fees: {
            fwd_fee: 40000000,
            in_fwd_fee: 39000000,
            gas_fee: 1000000,
            storage_fee: 0,
          },
        });
        const messages = [
          {address: RECIPIENT, amount: '900000000'},
          {address: NON_BOUNCEABLE, amount: '1000000000'},
        ];
        await TonChain()
          .sendRawTransaction({
            signTypeData: [request({messages})],
            privateKey,
          })
          .catch(e => e);
        expect(opened.send).toHaveBeenCalledTimes(times);
      },
    );

    it('sets the wallet up on the network', async () => {
      states(async () => ({state: 'uninitialized', balance: 1000000000n}));
      await sendFirst();
      const {init} = opened.send.mock.calls[0][0];
      expect(init.code.equals(wallet.init.code)).toBe(true);
      expect(init.data.equals(wallet.init.data)).toBe(true);
    });

    it('does not do so twice', async () => {
      states(async () => ({state: 'active', balance: 1000000000n}));
      await sendFirst();
      expect(opened.send.mock.calls[0][0].init).toBeFalsy();
    });

    it('was not sent when the network does not say whether that is needed', async () => {
      states(async () => {
        throw new Error('timeout');
      });
      const error = await sendFirst();
      expect(error.message).toBe('timeout');
      expect(error.maybeSent).toBeUndefined();
      expect(opened.send).not.toHaveBeenCalled();
    });
  });

  it('rejects an expired valid_until before reading the seqno or sending', async () => {
    await expect(
      TonChain().sendRawTransaction({
        signTypeData: [request({valid_until: nowSeconds() - 1})],
        privateKey,
      }),
    ).rejects.toThrow(/expired/);
    expect(opened.getSeqno).not.toHaveBeenCalled();
    expect(opened.send).not.toHaveBeenCalled();
  });

  // A payment nobody took in that time is not made later by surprise.
  it.each([
    ['an hour', () => nowSeconds() + 3600],
    ['years', () => 4000000000],
  ])('is valid for 5 minutes at most when the site says %s', async (_, end) => {
    const before = nowSeconds();
    const {boc} = await paySite({valid_until: end()});
    const validUntil = readValidUntil(boc);
    expect(validUntil).toBeGreaterThanOrEqual(before + 300);
    expect(validUntil).toBeLessThanOrEqual(nowSeconds() + 300);
  });

  it('treats a millisecond valid_until as milliseconds', async () => {
    const validUntilMs = Date.now() + 300_000;
    const {boc} = await TonChain().sendRawTransaction({
      signTypeData: request({valid_until: validUntilMs}),
      privateKey,
    });
    const expected = Math.floor(validUntilMs / 1000);
    expect(opened.createTransfer.mock.calls[0][0].timeout).toBe(expected);
    expect(readValidUntil(boc)).toBe(expected);
  });

  it('keeps the SDK default timeout when valid_until is absent', async () => {
    const before = nowSeconds();
    const {boc} = await TonChain().sendRawTransaction({
      signTypeData: [request({valid_until: undefined})],
      privateKey,
    });
    expect(opened.createTransfer.mock.calls[0][0].timeout).toBeUndefined();
    const validUntil = readValidUntil(boc);
    expect(validUntil).toBeGreaterThanOrEqual(before + 55);
    expect(validUntil).toBeLessThanOrEqual(before + 65);
  });

  it('rejects a non-numeric valid_until', async () => {
    await expect(
      TonChain().sendRawTransaction({
        signTypeData: [request({valid_until: 'soon'})],
        privateKey,
      }),
    ).rejects.toThrow(/cannot read until when this request is valid/);
    expect(opened.send).not.toHaveBeenCalled();
  });

  it('rejects a request without messages instead of sending an empty transfer', async () => {
    await expect(
      TonChain().sendRawTransaction({
        signTypeData: [request({messages: []})],
        privateKey,
      }),
    ).rejects.toThrow(/messages are required/);
    expect(opened.send).not.toHaveBeenCalled();
  });

  // Spec: with `from` set, the wallet must not send from another address.
  it('refuses a request whose "from" is another address, or not an address', async () => {
    const other = WalletContractV4.create({
      publicKey: keyPairFromSeed(Buffer.alloc(32, 10)).publicKey,
      workchain: 0,
    });
    await expect(
      TonChain().sendRawTransaction({
        signTypeData: [request({from: other.address.toRawString()})],
        privateKey,
      }),
    ).rejects.toThrow(/connected TON address is/);
    await expect(
      TonChain().sendRawTransaction({
        signTypeData: [request({from: 'nope'})],
        privateKey,
      }),
    ).rejects.toThrow(/invalid address/);
    expect(opened.getSeqno).not.toHaveBeenCalled();
    expect(opened.send).not.toHaveBeenCalled();
  });

  it('sends when "from" is the wallet (friendly form) or is left out', async () => {
    await TonChain().sendRawTransaction({
      signTypeData: [request({from: wallet.address.toString()})],
      privateKey,
    });
    await TonChain().sendRawTransaction({
      signTypeData: [request({from: undefined})],
      privateKey,
    });
    expect(opened.send).toHaveBeenCalledTimes(2);
  });
});

// Native sends and the fee estimates of the Send screen.
describe('TonChain.send and the fee estimates', () => {
  let opened;
  let estimate;
  let contractState;
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    convertToSmallAmount.mockReturnValue('100000000');
    opened = {
      getSeqno: jest.fn(async () => SEQNO),
      send: jest.spyOn(TonClient.prototype, 'sendMessage').mockResolvedValue(),
      createTransfer: jest.fn(args => wallet.createTransfer(args)),
      getWalletAddress: jest.fn(async () => wallet.address),
    };
    jest.spyOn(TonClient.prototype, 'open').mockReturnValue(opened);
    // A balance lookup that fails, as on a rate limit.
    jest
      .spyOn(TonClient.prototype, 'getBalance')
      .mockRejectedValue(new Error('429'));
    estimate = jest
      .spyOn(TonClient.prototype, 'estimateExternalMessageFee')
      .mockResolvedValue({
        source_fees: {fwd_fee: 1, in_fwd_fee: 1, gas_fee: 1, storage_fee: 1},
      });
    contractState = jest
      .spyOn(TonClient.prototype, 'getContractState')
      .mockResolvedValue({state: 'active', balance: 1000000000n});
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const send = (isMax, to = RECIPIENT, memo) =>
    TonChain().send({
      to,
      from: wallet.address.toString(),
      amount: '0.1',
      transactionFee: '0.005',
      privateKey,
      isMax,
      memo,
    });
  const sentMessage = () => opened.createTransfer.mock.calls[0][0].messages[0];

  describe('estimateWalletConnectFee', () => {
    const feeOf = overrides =>
      TonChain().estimateWalletConnectFee({
        signTypeData: [request(overrides)],
        account: wallet.address.toString(),
      });
    let runMethod;
    beforeEach(() => {
      runMethod = jest
        .spyOn(TonClient.prototype, 'runMethod')
        .mockResolvedValue({
          stack: new TupleReader([{type: 'int', value: 41n}]),
        });
    });

    it("prices the site's own messages from this account, without a key", async () => {
      estimate.mockResolvedValue({
        source_fees: {
          fwd_fee: 400000,
          in_fwd_fee: 300000,
          gas_fee: 2000000,
          storage_fee: 100,
        },
      });
      const payload = beginCell()
        .storeUint(0, 32)
        .storeStringTail('hello')
        .endCell();
      await expect(
        feeOf({
          messages: [
            {
              address: RECIPIENT,
              amount: '1000000',
              payload: payload.toBoc().toString('base64'),
            },
            {address: NON_BOUNCEABLE, amount: '2000000'},
          ],
        }),
      ).resolves.toEqual({
        feeUnits: '2715100',
        totalUnits: '5715100',
        balanceUnits: '1000000000',
        problem: null,
      });
      expect(runMethod.mock.calls[0][1]).toBe('seqno');
      const [address, {body, ignoreSignature}] = estimate.mock.calls[0];
      expect(address.equals(wallet.address)).toBe(true);
      expect(ignoreSignature).toBe(true);
      expect(readMode(body)).toBe(MODE);
      const slice = body.beginParse();
      slice.skip(512 + 32 + 32);
      expect(slice.loadUint(32)).toBe(41);
      expect(body.refs).toHaveLength(2);
      const first = loadMessageRelaxed(body.refs[0].beginParse());
      expect(first.body.equals(payload)).toBe(true);
    });

    it('gives none for a request without messages', async () => {
      await expect(feeOf({messages: []})).resolves.toBeNull();
      expect(estimate).not.toHaveBeenCalled();
    });

    // Its first payment also sets its contract up, which the network prices
    // only with the code and the data. The key in the data changes no fee.
    it('prices the first payment of a wallet, without its key', async () => {
      const messages = [1, 2].map(() => ({
        address: RECIPIENT,
        amount: '1000000',
      }));
      const uninitialized = balance => ({state: 'uninitialized', balance});
      contractState.mockResolvedValue(uninitialized(2015003n));
      await expect(feeOf({messages})).resolves.toMatchObject({
        feeUnits: '15004',
        problem: 'balance',
      });
      contractState.mockResolvedValue(uninitialized(2015004n));
      await expect(feeOf({messages})).resolves.toMatchObject({
        feeUnits: '15004',
        problem: null,
      });
      // It has no seqno to ask for.
      expect(runMethod).not.toHaveBeenCalled();
      const [, {body, initCode, initData}] = estimate.mock.calls[0];
      expect(initCode.equals(wallet.init.code)).toBe(true);
      expect(initData.equals(wallet.init.data)).toBe(false);
      expect(body.refs).toHaveLength(2);
      const slice = body.beginParse();
      slice.skip(512 + 32 + 32);
      expect(slice.loadUint(32)).toBe(0);
    });

    it('says when the wallet has less than the amounts and the fee', async () => {
      contractState.mockResolvedValue({state: 'active', balance: 1015003n});
      await expect(feeOf({})).resolves.toEqual({
        feeUnits: '15004',
        totalUnits: '1015004',
        balanceUnits: '1015003',
        problem: 'balance',
      });
    });

    it.each(['active', 'uninitialized'])(
      'says when the amounts alone are more than the wallet has (%s)',
      async state => {
        contractState.mockResolvedValue({state, balance: 1000000n});
        await expect(feeOf({})).resolves.toEqual({
          feeUnits: null,
          totalUnits: '1000000',
          balanceUnits: '1000000',
          problem: 'balance',
        });
      },
    );

    it('says nothing about the balance when nobody answers', async () => {
      contractState.mockRejectedValue(new Error('429'));
      await expect(feeOf({})).rejects.toThrow('429');
    });
  });

  const signedMode = () =>
    readMode(opened.createTransfer.mock.results[0].value);

  it('sends only the amount when the user did not choose Max', async () => {
    await send(false);
    expect(signedMode()).toBe(MODE);
  });

  // It is public, and the confirm screen does not show it.
  it('adds no text of its own to a payment', async () => {
    await send(false);
    expect(sentMessage().body.equals(Cell.EMPTY)).toBe(true);
    await send(false, RECIPIENT, 'Rent');
    const [{body}] = opened.createTransfer.mock.calls[1][0].messages;
    expect(readText(body)).toBe('Rent');
  });

  describe('broadcast', () => {
    it.each([
      [
        'no answer',
        Object.assign(new Error('timeout'), {code: 'ECONNABORTED'}),
      ],
      [
        'a gateway error',
        Object.assign(new Error('Bad Gateway'), {response: {status: 504}}),
      ],
      // The proxy passes a broadcast on to the next node after a timeout and
      // relays that node's answer: a rate limit there says nothing about
      // whether the first node took the message.
      [
        'a rate limit',
        Object.assign(new Error('Request failed with status code 429'), {
          response: {status: 429},
        }),
      ],
    ])('reports %s from the node as maybe sent', async (_, error) => {
      opened.send.mockRejectedValue(error);
      await expect(send(false)).rejects.toMatchObject({maybeSent: true});
    });

    it.each([
      ['an error answer', new Error('Received error: {"ok":false}')],
      [
        'an HTTP error',
        Object.assign(new Error('Request failed'), {response: {status: 500}}),
      ],
    ])('keeps %s from the node as not sent', async (_, error) => {
      opened.send.mockRejectedValue(error);
      const thrown = await send(false).catch(e => e);
      expect(thrown).toBe(error);
      expect(thrown.maybeSent).toBeUndefined();
    });

    // The wallet contract's verdict, as toncenter words it. Exit code 33 is
    // a seqno already used: a node that answered late may have taken it.
    const notAccepted = detail =>
      'LITE_SERVER_UNKNOWN: cannot apply external message to current state : ' +
      `External message was not accepted\n${detail}`;
    const rejectedBy = code =>
      notAccepted(
        'Cannot run message on account: inbound external message rejected by ' +
          `transaction 83B1:\nexitcode=${code}, steps=19, gas_used=0`,
      );
    const asAnswer = text =>
      new Error(`Received error: ${JSON.stringify({ok: false, error: text})}`);
    const asHttpError = text =>
      Object.assign(new Error('Request failed with status code 500'), {
        response: {status: 500, data: {ok: false, error: text, code: 500}},
      });

    it.each([
      ['a used seqno in an answer', asAnswer(rejectedBy(33))],
      ['a used seqno in an HTTP error', asHttpError(rejectedBy(33))],
      [
        'a refusal without a readable exit code',
        asHttpError(
          notAccepted(
            'inbound external message rejected before smart-contract execution',
          ),
        ),
      ],
    ])('reports %s as maybe sent', async (_, error) => {
      opened.send.mockRejectedValue(error);
      await expect(send(false)).rejects.toMatchObject({maybeSent: true});
    });

    it.each([
      ['a bad signature or expiry (35)', asAnswer(rejectedBy(35))],
      ['a wrong subwallet (34)', asHttpError(rejectedBy(34))],
      ['too little TON to run (-13)', asHttpError(rejectedBy(-13))],
    ])('keeps %s as not sent', async (_, error) => {
      opened.send.mockRejectedValue(error);
      const thrown = await send(false).catch(e => e);
      expect(thrown).toBe(error);
      expect(thrown.maybeSent).toBeUndefined();
    });
  });

  describe('Max', () => {
    beforeEach(() => {
      convertToSmallAmount.mockImplementation(toSmallUnits);
    });

    it('sends the whole balance when the balance still covers what was shown', async () => {
      // 0.1 TON + 0.005 TON fee, exactly.
      TonClient.prototype.getBalance.mockResolvedValue(105000000n);
      await send(true);
      expect(signedMode()).toBe(WHOLE_BALANCE_MODE);
      expect(opened.send).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['5 TON', 5105000000n],
      ['one more network fee', 110000000n],
    ])(
      'sends only the amount shown when %s arrived after the screen',
      async (_, balance) => {
        TonClient.prototype.getBalance.mockResolvedValue(balance);
        await send(true);
        expect(signedMode()).toBe(MODE);
        expect(sentMessage().info.value.coins).toBe(100000000n);
        expect(opened.send).toHaveBeenCalledTimes(1);
      },
    );

    it('sends the whole balance when less than a fee arrived, which could not pay a higher fee', async () => {
      TonClient.prototype.getBalance.mockResolvedValue(109999999n);
      await send(true);
      expect(signedMode()).toBe(WHOLE_BALANCE_MODE);
    });

    it('sends nothing when the balance is now lower than shown', async () => {
      TonClient.prototype.getBalance.mockResolvedValue(104999999n);
      await expect(send(true)).rejects.toMatchObject({
        userTitle: 'Transaction not sent',
        message: 'Your balance changed. Check the amount and try again.',
      });
      expect(opened.send).not.toHaveBeenCalled();
    });

    it('sends nothing when the balance cannot be read', async () => {
      await expect(send(true)).rejects.toThrow('429');
      expect(opened.send).not.toHaveBeenCalled();
    });

    it('does not read the balance for a send that is not Max', async () => {
      await send(false);
      expect(TonClient.prototype.getBalance).not.toHaveBeenCalled();
    });
  });

  // TEP-2: a bounceable address asks for the payment back if the receiving
  // contract fails. A payment to an account that is not active would only
  // bounce back, so it goes without bounce, as before.
  describe('bounce', () => {
    it('bounces to an active account whose address is bounceable', async () => {
      await send(false);
      expect(sentMessage().info.bounce).toBe(true);
      expect(contractState.mock.calls[0][0].equals(RECIPIENT_ADDRESS)).toBe(
        true,
      );
    });

    it.each(['uninitialized', 'frozen'])(
      'does not bounce to an account that is %s',
      async state => {
        contractState.mockResolvedValue({state, balance: 0n});
        await send(false);
        expect(sentMessage().info.bounce).toBe(false);
      },
    );

    it('does not bounce to a non-bounceable or raw address', async () => {
      await send(false, NON_BOUNCEABLE);
      await send(false, RAW);
      const bounces = opened.createTransfer.mock.calls.map(
        call => call[0].messages[0].info.bounce,
      );
      expect(bounces).toEqual([false, false]);
      expect(contractState).not.toHaveBeenCalled();
    });
  });

  describe('a testnet address', () => {
    const testnetAddress = {
      userTitle: 'Transaction not sent',
      message: expect.stringMatching(/^The address is a TON testnet address/),
    };

    it('is refused by the send and by both fee estimates', async () => {
      await expect(send(false, TEST_ONLY)).rejects.toMatchObject(
        testnetAddress,
      );
      await expect(
        TonChain().getEstimateFee({
          toAddress: TEST_ONLY,
          amount: '0.1',
          privateKey,
        }),
      ).rejects.toMatchObject(testnetAddress);
      await expect(
        TonChain().getEstimateFeeForToken({
          toAddress: TEST_ONLY,
          contractAddress: RECIPIENT,
          amount: '1',
          decimals: 6,
          privateKey,
        }),
      ).rejects.toMatchObject(testnetAddress);
      expect(opened.send).not.toHaveBeenCalled();
      expect(estimate).not.toHaveBeenCalled();
    });
  });

  // The network sets the wallet up with its first payment, which costs more.
  it.each([
    [0, 'with'],
    [SEQNO, 'without'],
  ])(
    'estimates the fees of payment %s %s what sets the wallet up',
    async (seqno, _) => {
      opened.getSeqno.mockResolvedValue(seqno);
      const payment = {
        toAddress: RECIPIENT,
        contractAddress: RECIPIENT,
        amount: '1',
        decimals: 6,
        privateKey,
      };
      await TonChain().getEstimateFee(payment);
      await TonChain().getEstimateFeeForToken(payment);
      expect(estimate).toHaveBeenCalledTimes(2);
      estimate.mock.calls.forEach(([, {initCode, initData}]) => {
        expect(!!initCode?.equals(wallet.init.code)).toBe(seqno === 0);
        expect(!!initData).toBe(seqno === 0);
      });
    },
  );

  it('estimates the fee of a send without the wallet key', async () => {
    await TonChain().getEstimateFee({
      toAddress: RECIPIENT,
      amount: '0.1',
      privateKey,
    });
    expect(opened.createTransfer.mock.calls[0][0].secretKey).not.toEqual(
      keyPair.secretKey,
    );
    expect(estimate.mock.calls[0][1]).toMatchObject({ignoreSignature: true});
    expect(signedMode()).toBe(MODE);
  });

  it('estimates the fee of a token send without the wallet key', async () => {
    await TonChain().getEstimateFeeForToken({
      toAddress: RECIPIENT,
      contractAddress: RECIPIENT,
      amount: '1',
      decimals: 6,
      privateKey,
    });
    expect(opened.createTransfer.mock.calls[0][0].secretKey).not.toEqual(
      keyPair.secretKey,
    );
    expect(estimate.mock.calls[0][1]).toMatchObject({ignoreSignature: true});
    expect(signedMode()).toBe(MODE);
  });
});

const addressOf = byte => new Address(0, Buffer.alloc(32, byte));
const TOKEN = addressOf(1);
const OTHER = addressOf(2);
const JETTON_WALLET = addressOf(3);

const walletData = ({owner = wallet.address, master = TOKEN} = {}) => ({
  stack: new TupleReader([
    {type: 'int', value: 5000000n},
    {type: 'slice', cell: beginCell().storeAddress(owner).endCell()},
    {type: 'slice', cell: beginCell().storeAddress(master).endCell()},
    {type: 'cell', cell: beginCell().endCell()},
  ]),
});

// Token sends and balances use the jetton wallet the node names only when its
// own data (get_wallet_data) says it belongs to this wallet and to the token.
describe('TonChain jetton wallet check', () => {
  let opened;
  let runMethod;
  const stubNode = data => {
    runMethod.mockImplementation(async (address, method) => {
      expect(address.equals(JETTON_WALLET)).toBe(true);
      expect(method).toBe('get_wallet_data');
      return walletData(data);
    });
  };
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    convertToSmallAmount.mockReturnValue(1000000n);
    opened = {
      getSeqno: jest.fn(async () => 7),
      send: jest.spyOn(TonClient.prototype, 'sendMessage').mockResolvedValue(),
      createTransfer: jest.fn(args => wallet.createTransfer(args)),
    };
    const master = {getWalletAddress: jest.fn(async () => JETTON_WALLET)};
    jest
      .spyOn(TonClient.prototype, 'open')
      .mockImplementation(contract =>
        contract instanceof JettonMaster ? master : opened,
      );
    runMethod = jest.spyOn(TonClient.prototype, 'runMethod');
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const sendToken = memo =>
    TonChain().sendToken({
      contractAddress: TOKEN.toString(),
      to: RECIPIENT,
      amount: '1',
      decimal: 6,
      privateKey,
      memo,
    });

  it('reports a token send whose answer was lost as maybe sent', async () => {
    stubNode();
    opened.send.mockRejectedValue(new Error('Network Error'));
    await expect(sendToken()).rejects.toMatchObject({maybeSent: true});
  });

  it('sends through the jetton wallet that belongs to this wallet and token', async () => {
    stubNode();
    // waitForConfirmation then looks at the token account too.
    await expect(sendToken()).resolves.toMatchObject({isToken: true});
    expect(opened.send).toHaveBeenCalledTimes(1);
    const [message] = opened.createTransfer.mock.calls[0][0].messages;
    expect(message.info.dest.equals(JETTON_WALLET)).toBe(true);
    expect(readMode(opened.createTransfer.mock.results[0].value)).toBe(MODE);
  });

  it('adds no text of its own to a token payment', async () => {
    stubNode();
    await sendToken();
    await sendToken('Rent');
    const [none, rent] = opened.createTransfer.mock.calls.map(
      ([{messages}]) => {
        // Operation, query id, amount, receiver, sender, no custom payload,
        // and the TON that goes on.
        const slice = messages[0].body.beginParse().skip(96);
        slice.loadCoins();
        slice.loadAddress();
        slice.loadAddress();
        slice.skip(1).loadCoins();
        return slice.loadMaybeRef();
      },
    );
    expect(none).toBeNull();
    expect(readText(rent)).toBe('Rent');
  });

  it('sends nothing when the token has other decimals on the network', async () => {
    stubNode();
    TonScan.getTokenDecimals.mockResolvedValueOnce(9);
    await expect(sendToken()).rejects.toMatchObject({
      userTitle: 'Transaction not sent',
      message: expect.stringMatching(/different decimals/),
    });
    expect(opened.send).not.toHaveBeenCalled();
    expect(TonScan.getTokenDecimals).toHaveBeenCalledWith({
      contractAddress: TOKEN.toString(),
    });
    // The same number, and no answer from the index.
    for (const answer of [6, null]) {
      TonScan.getTokenDecimals.mockResolvedValueOnce(answer);
      await sendToken();
    }
    expect(opened.send).toHaveBeenCalledTimes(2);
  });

  it('sends nothing to a testnet address', async () => {
    stubNode();
    await expect(
      TonChain().sendToken({
        contractAddress: TOKEN.toString(),
        to: TEST_ONLY,
        amount: '1',
        decimal: 6,
        privateKey,
      }),
    ).rejects.toMatchObject({userTitle: 'Transaction not sent'});
    expect(opened.send).not.toHaveBeenCalled();
  });

  it.each([
    ['another owner', {owner: OTHER}],
    ['another token', {master: OTHER}],
  ])('sends nothing when the jetton wallet names %s', async (_l, data) => {
    stubNode(data);
    await expect(sendToken()).rejects.toMatchObject({
      userTitle: 'Transaction not sent',
    });
    expect(opened.send).not.toHaveBeenCalled();
  });

  it('shows a balance only from the jetton wallet of this wallet and token', async () => {
    const balance = () =>
      TonChain().getTokenBalance({
        address: wallet.address.toString(),
        contractAddress: TOKEN.toString(),
      });
    stubNode();
    await expect(balance()).resolves.toBe('5000000');
    stubNode({master: OTHER});
    await expect(balance()).resolves.toBe('0');
    // The wallet never had the token: its account for it does not exist.
    TonClient.prototype.runMethod.mockRejectedValue(
      new Error('Unable to execute get method. Got exit_code: -13'),
    );
    await expect(balance()).resolves.toBe('0');
  });

  it('has no balance without an answer', async () => {
    stubNode();
    TonClient.prototype.runMethod.mockRejectedValue(new Error('timeout'));
    await expect(
      TonChain().getTokenBalance({
        address: wallet.address.toString(),
        contractAddress: TOKEN.toString(),
      }),
    ).rejects.toThrow('timeout');
    jest
      .spyOn(TonClient.prototype, 'getBalance')
      .mockRejectedValue(new Error('timeout'));
    await expect(
      TonChain().getBalance({address: wallet.address.toString()}),
    ).rejects.toThrow('timeout');
    jest
      .spyOn(TonClient.prototype, 'getTransactions')
      .mockRejectedValue(new Error('timeout'));
    await expect(
      TonChain().getTransactions({address: wallet.address.toString()}),
    ).rejects.toThrow('timeout');
  });
});

// The review names the token a site's request sends only when the token itself
// says that the account it goes through is its own.
describe('TonChain readTokensOfAccounts', () => {
  const account = JETTON_WALLET.toString();
  const read = async ({data, named}) => {
    jest
      .spyOn(TonClient.prototype, 'runMethod')
      .mockImplementation(async () => {
        if (data instanceof Error) {
          throw data;
        }
        return walletData(data);
      });
    const getWalletAddress = jest.fn(async () => named);
    jest.spyOn(TonClient.prototype, 'open').mockReturnValue({getWalletAddress});
    const tokens = await TonChain().readTokensOfAccounts({
      accounts: [account],
    });
    return {tokens, getWalletAddress};
  };
  beforeEach(() => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('gives the token that knows the account, whoever owns it', async () => {
    const {tokens, getWalletAddress} = await read({
      data: {owner: OTHER},
      named: JETTON_WALLET,
    });
    expect(tokens).toEqual({[account]: TOKEN.toString()});
    expect(getWalletAddress.mock.calls[0][0].equals(OTHER)).toBe(true);
  });

  it('leaves out an account the token does not know, and one without an answer', async () => {
    const claimed = await read({named: OTHER});
    expect(claimed.tokens).toEqual({});
    const silent = await read({data: new Error('Network Error'), named: OTHER});
    expect(silent.tokens).toEqual({});
  });
});

// A token sent to a token account (jetton wallet) instead of the wallet that
// owns it is lost. The account's own data (get_wallet_data) tells them apart.
describe('TonChain token account as a receiver', () => {
  let runMethod;
  beforeEach(() => {
    runMethod = jest.spyOn(TonClient.prototype, 'runMethod');
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });
  const isTokenAccount = (address = RECIPIENT) =>
    TonChain().isTokenAccount({address});

  it('is told by its own data, whoever owns it and whatever its token', async () => {
    runMethod.mockResolvedValue(walletData({owner: OTHER, master: OTHER}));
    await expect(isTokenAccount()).resolves.toBe(true);
    const [address, method] = runMethod.mock.calls[0];
    expect(address.equals(RECIPIENT_ADDRESS)).toBe(true);
    expect(method).toBe('get_wallet_data');
  });

  it('is not a wallet, which has no such data', async () => {
    runMethod.mockRejectedValue(
      new Error('Unable to execute get method. Got exit_code: 11'),
    );
    await expect(isTokenAccount()).resolves.toBe(false);
  });

  it('is not a contract that answers something else', async () => {
    runMethod.mockResolvedValue({
      stack: new TupleReader([{type: 'int', value: 1n}]),
    });
    await expect(isTokenAccount()).resolves.toBe(false);
  });

  describe('while the node does not answer', () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });
    afterEach(() => {
      jest.useRealTimers();
    });
    const ask = async () => {
      const asked = isTokenAccount();
      await jest.advanceTimersByTimeAsync(1000);
      return asked;
    };

    it('is asked for once more, and the second answer counts', async () => {
      runMethod
        .mockRejectedValueOnce(new Error('Network Error'))
        .mockResolvedValueOnce(walletData({owner: OTHER, master: OTHER}));
      await expect(ask()).resolves.toBe(true);
      expect(runMethod).toHaveBeenCalledTimes(2);
    });

    it('does not stop a payment after the second try', async () => {
      runMethod.mockRejectedValue(
        new Error('Request failed with status code 429'),
      );
      await expect(ask()).resolves.toBe(false);
      expect(runMethod).toHaveBeenCalledTimes(2);
    });

    // The proxy asks its next node only after 7 s.
    it('still counts an answer that comes late', async () => {
      runMethod.mockReturnValue(
        new Promise(resolve =>
          setTimeout(
            () => resolve(walletData({owner: OTHER, master: OTHER})),
            20000,
          ),
        ),
      );
      const asked = isTokenAccount();
      await jest.advanceTimersByTimeAsync(20000);
      await expect(asked).resolves.toBe(true);
    });

    it('keeps a payment waiting for 30 s at most', async () => {
      runMethod.mockReturnValue(new Promise(() => {}));
      const answer = jest.fn();
      isTokenAccount().then(answer);
      await jest.advanceTimersByTimeAsync(29900);
      expect(answer).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(200);
      expect(answer).toHaveBeenCalledWith(false);
    });
  });

  it('asks a wallet, or an address nobody used yet, only once', async () => {
    for (const code of [11, -13]) {
      runMethod.mockClear();
      runMethod.mockRejectedValue(
        new Error(`Unable to execute get method. Got exit_code: ${code}`),
      );
      await expect(isTokenAccount()).resolves.toBe(false);
      expect(runMethod).toHaveBeenCalledTimes(1);
    }
  });

  it('is not a text that is no address', async () => {
    await expect(isTokenAccount('not an address')).resolves.toBe(false);
    expect(runMethod).not.toHaveBeenCalled();
  });

  it('knows one address in all its spellings', () => {
    const {isSameAddress} = TonChain();
    expect(isSameAddress(RECIPIENT, NON_BOUNCEABLE)).toBe(true);
    expect(isSameAddress(RECIPIENT, RAW)).toBe(true);
    expect(isSameAddress(RECIPIENT, OTHER.toString())).toBe(false);
    expect(isSameAddress(RECIPIENT, 'not an address')).toBe(false);
  });
});

// A payment a contract or an unused address could not take goes back to the
// sender (bounce phase "ok"); one that funds a new wallet is "aborted" as well,
// but stays.
describe('TonChain history', () => {
  const SENDER = OTHER.toString();
  const ME = wallet.address;
  // The phone writes the wallet's address in the first form, the web wallet in
  // the second one.
  const OWN_SPELLINGS = [ME.toString({bounceable: false}), ME.toString()];
  const NO_STATE = {type: 'skipped', reason: 'no-state'};
  const RETURNED = {
    type: 'generic',
    aborted: true,
    computePhase: NO_STATE,
    bouncePhase: {type: 'ok'},
  };
  const listed = ({src = OTHER, dest = ME, description, isSent}) => {
    const message = {
      info: {src, dest, createdAt: 1798000000, value: {coins: 1000n}},
    };
    return {
      hash: () => Buffer.alloc(32, 1),
      inMessage: isSent ? {info: {type: 'external-in', dest: ME}} : message,
      outMessages: {values: () => (isSent ? [message] : [])},
      description,
    };
  };
  const scanned = ({src = OTHER, dest = ME, isSent, ...description}) => {
    const message = {
      source: src.toRawString(),
      destination: dest.toRawString(),
      value: '1000',
    };
    TonScan.hasReturned = jest.fn(async () => false);
    return {
      hash: Buffer.alloc(32, 1).toString('base64'),
      now: 1798000000,
      in_msg: isSent ? {source: null, destination: ME.toRawString()} : message,
      out_msgs: isSent ? [message] : [],
      description,
    };
  };
  const history = async (items, address = ME.toString()) => {
    jest
      .spyOn(TonClient.prototype, 'getTransactions')
      .mockResolvedValueOnce(items);
    return TonChain().getTransactions({address});
  };
  const details = async (item, address = ME.toString()) => {
    TonScan.getTransactionByHash = jest.fn(async () => ({data: [item]}));
    return (await TonChain().getTransaction({txHash: 'aa', address})).data;
  };
  afterEach(() => {
    jest.restoreAllMocks();
    delete TonScan.getTransactionByHash;
    delete TonScan.getTokenTransactions;
    delete TonScan.hasReturned;
  });

  // The receiver's side writes the bounce. On our side the money comes back as
  // a payment of its own, marked as bounced.
  describe('a payment of ours that went back', () => {
    const sent = (lt, coins = 1000n, dest = OTHER) => {
      const item = listed({src: ME, dest, isSent: true});
      item.outMessages.values()[0].info.value.coins = coins;
      return {...item, lt};
    };
    const cameBack = (lt, coins = 900n, src = OTHER) => {
      const item = listed({src});
      Object.assign(item.inMessage.info, {bounced: true, value: {coins}});
      return {...item, lt};
    };
    const statuses = async items =>
      (await history(items)).map(({status}) => status);

    it('is shown as returned in the list', async () => {
      await expect(statuses([cameBack(20n), sent(10n)])).resolves.toEqual([
        'SUCCESS',
        'RETURNED',
      ]);
    });

    it('is the last one to that address before the money came back', async () => {
      await expect(
        statuses([sent(40n), cameBack(30n), sent(20n), sent(10n)]),
      ).resolves.toEqual(['SUCCESS', 'SUCCESS', 'RETURNED', 'SUCCESS']);
      await expect(
        statuses([cameBack(40n), cameBack(30n), sent(20n), sent(10n)]),
      ).resolves.toEqual(['SUCCESS', 'SUCCESS', 'RETURNED', 'RETURNED']);
    });

    it('is not one to another address, or one of less money', async () => {
      const third = Address.parse(`0:${'33'.repeat(32)}`);
      await expect(
        statuses([cameBack(30n), sent(20n, 1000n, third), sent(10n, 800n)]),
      ).resolves.toEqual(['SUCCESS', 'SUCCESS', 'SUCCESS']);
    });

    // A site can send several messages in one payment; the row shows all the
    // money, and the first receiver.
    describe('with several messages', () => {
      const third = Address.parse(`0:${'33'.repeat(32)}`);
      const siteRequest = (lt, receivers) => ({
        ...sent(lt),
        outMessages: {
          values: () =>
            receivers.map(
              dest => sent(lt, 1000n, dest).outMessages.values()[0],
            ),
        },
      });

      it('takes both bounces for itself, not an older payment', async () => {
        await expect(
          statuses([
            cameBack(50n),
            cameBack(45n),
            siteRequest(40n, [OTHER, OTHER]),
            sent(10n, 9000n),
          ]),
        ).resolves.toEqual(['SUCCESS', 'SUCCESS', 'RETURNED', 'SUCCESS']);
      });

      it.each([
        ['first', [OTHER, third]],
        ['second', [third, OTHER]],
      ])(
        'is not returned when only the %s receiver sent it back',
        async (_, receivers) => {
          await expect(
            statuses([cameBack(50n), siteRequest(40n, receivers), sent(10n)]),
          ).resolves.toEqual(['SUCCESS', 'SUCCESS', 'SUCCESS']);
        },
      );

      it('shows all the money, in the list and on its page', async () => {
        const expected = {amount: '2000', to: SENDER, from: ME.toString()};
        const [row] = await history([siteRequest(40n, [OTHER, third])]);
        expect(row).toMatchObject(expected);
        const item = scanned({src: ME, dest: OTHER, isSent: true});
        item.out_msgs.push({...item.out_msgs[0], destination: null});
        await expect(details(item)).resolves.toMatchObject(expected);
      });
    });

    it('is not one that was sent without asking for it back', async () => {
      const kept = sent(20n);
      const message = kept.outMessages.values()[0];
      message.info.bounce = false;
      await expect(
        statuses([
          cameBack(30n),
          {...kept, outMessages: {values: () => [message]}},
        ]),
      ).resolves.toEqual(['SUCCESS', 'SUCCESS']);
    });

    it('is not any payment when the money was simply sent', async () => {
      const received = {...listed({}), lt: 20n};
      await expect(statuses([received, sent(10n)])).resolves.toEqual([
        'SUCCESS',
        'SUCCESS',
      ]);
    });

    it('is shown as returned on its own page', async () => {
      const item = scanned({src: ME, dest: OTHER, isSent: true});
      TonScan.hasReturned.mockResolvedValue(true);
      await expect(details(item)).resolves.toMatchObject({
        status: 'RETURNED',
        amount: '1000',
      });
      expect(TonScan.hasReturned).toHaveBeenCalledWith({transaction: item});
      TonScan.hasReturned.mockResolvedValue(false);
      await expect(details(item)).resolves.toMatchObject({status: 'SUCCESS'});
      // Money that came in is not asked for.
      TonScan.hasReturned.mockClear();
      await details(scanned({}));
      expect(TonScan.hasReturned).toHaveBeenCalledTimes(0);
    });

    // The wallet's own token account did not take it: no token moved.
    it('is shown as returned on the page of a token payment', async () => {
      const item = scanned({src: ME, dest: OTHER, isSent: true});
      TonScan.hasReturned.mockResolvedValue(true);
      TonScan.getTransactionByHash = jest.fn(async () => ({data: [item]}));
      await expect(
        TonChain().getTransaction({
          txHash: 'aa',
          address: ME.toString(),
          contractAddress: OTHER.toString(),
        }),
      ).resolves.toMatchObject({
        data: {isStatusOnly: true, status: 'RETURNED'},
      });
    });
  });

  it('says that a payment went back', async () => {
    const [row] = await history([listed({description: RETURNED})]);
    expect(row).toMatchObject({status: 'RETURNED', amount: '1000'});
    await expect(
      details(
        scanned({
          aborted: true,
          compute_ph: {skipped: true, reason: 'no_state'},
          bounce: {type: 'ok'},
        }),
      ),
    ).resolves.toMatchObject({status: 'RETURNED', amount: '1000'});
    // The receiving contract ran and failed first.
    await expect(
      details(
        scanned({
          aborted: true,
          compute_ph: {success: false, exit_code: 21},
          bounce: {type: 'ok'},
        }),
      ),
    ).resolves.toMatchObject({status: 'RETURNED'});
  });

  it('keeps the first payment to a new wallet, and one that could not go back', async () => {
    const rows = await history([
      listed({description: {...RETURNED, bouncePhase: null}}),
      listed({description: {...RETURNED, bouncePhase: {type: 'no-funds'}}}),
      listed({description: undefined}),
    ]);
    expect(rows.map(row => row.status)).toEqual([
      'SUCCESS',
      'SUCCESS',
      'SUCCESS',
    ]);
    const compute_ph = {skipped: true, reason: 'no_state'};
    await expect(
      details(scanned({aborted: true, compute_ph})),
    ).resolves.toMatchObject({status: 'SUCCESS'});
    await expect(
      details(scanned({compute_ph, bounce: {type: 'nofunds'}})),
    ).resolves.toMatchObject({status: 'SUCCESS'});
    await expect(
      details(scanned({compute_ph: {success: false}, isSent: true})),
    ).resolves.toMatchObject({status: 'FAILED'});
  });

  it.each(OWN_SPELLINGS)(
    'writes the address of the wallet as the wallet does (%s)',
    async address => {
      const sent = {src: ME, dest: OTHER, isSent: true};
      const [received, paid] = await history(
        [listed({}), listed(sent)],
        address,
      );
      expect(received).toMatchObject({from: SENDER, to: address});
      expect(paid).toMatchObject({from: address, to: SENDER});
      await expect(details(scanned({}), address)).resolves.toMatchObject({
        from: SENDER,
        to: address,
      });
      await expect(details(scanned(sent), address)).resolves.toMatchObject({
        from: address,
        to: SENDER,
      });
      // `source` is who paid, `source_wallet` only their token account.
      const transfer = (source, destination) => ({
        amount: '5',
        source: source.toRawString(),
        source_wallet: RECIPIENT_ADDRESS.toRawString(),
        destination: destination.toRawString(),
      });
      TonScan.getTokenTransactions = jest.fn(async () => ({
        data: [transfer(OTHER, ME), transfer(ME, OTHER)],
      }));
      const tokens = await TonChain().getTokenTransactions({
        address,
        contractAddress: RECIPIENT,
      });
      expect(tokens).toMatchObject([
        {from: SENDER, to: address},
        {from: address, to: SENDER},
      ]);
    },
  );

  it('shows the other token payments when one has no sender', async () => {
    const destination = ME.toRawString();
    const source_wallet = RECIPIENT_ADDRESS.toRawString();
    TonScan.getTokenTransactions = jest.fn(async () => ({
      data: [
        {amount: '1', source: null, source_wallet, destination},
        {amount: '2', source: null, source_wallet: null, destination},
        {amount: '3', source: OTHER.toRawString(), source_wallet, destination},
      ],
    }));
    const rows = await TonChain().getTokenTransactions({
      address: ME.toString(),
      contractAddress: RECIPIENT,
    });
    expect(rows.map(row => [row.amount, row.from])).toEqual([
      ['1', RECIPIENT_ADDRESS.toString()],
      ['2', undefined],
      ['3', SENDER],
    ]);
  });

  it('shows a payment that never left the wallet as failed, with its date', async () => {
    const [row] = await history([
      {
        ...listed({isSent: true}),
        now: 1798000000,
        outMessages: {values: () => []},
      },
    ]);
    expect(row).toMatchObject({status: 'FAILED', amount: '0'});
    expect(row.date).toEqual(new Date(1798000000000));
  });

  it('shows it the same on its own page', async () => {
    const item = {...scanned({isSent: true}), out_msgs: []};
    await expect(details(item)).resolves.toMatchObject({
      status: 'FAILED',
      amount: '0',
    });
  });

  // An answer of toncenter's /api/v3/jetton/transfers, cut down.
  it('reads how a token payment ended, and its hash the way the page looks it up', async () => {
    const transfer = (transaction_aborted, extra) => ({
      amount: '1125000',
      source: ME.toRawString(),
      destination: OTHER.toRawString(),
      source_wallet: RECIPIENT_ADDRESS.toRawString(),
      transaction_hash: 'tWvitoCK25jKUCn5ruSbC+TMXgMdfTZm2gymdmpA0ro=',
      transaction_now: 1798331669,
      transaction_aborted,
      ...extra,
    });
    TonScan.getTokenTransactions = jest.fn(async () => ({
      data: [
        transfer(false),
        transfer(true),
        transfer(false, {destination: null}),
      ],
    }));
    const rows = await TonChain().getTokenTransactions({
      address: ME.toString(),
      contractAddress: RECIPIENT,
    });
    expect(rows.map(({status, to}) => [status, to])).toEqual([
      ['SUCCESS', SENDER],
      ['FAILED', SENDER],
      ['SUCCESS', undefined],
    ]);
    expect(rows[0].link).toBe(
      'b56be2b6808adb98ca5029f9aee49b0be4cc5e031d7d3666da0ca6766a40d2ba',
    );
  });

  // The transaction of a token payment moves only the TON for its fee, to the
  // wallet's own token account.
  it('says only how a token payment ended', async () => {
    const paid = {src: ME, dest: RECIPIENT_ADDRESS, isSent: true};
    TonScan.getTransactionByHash = jest.fn(async () => ({
      data: [scanned(paid)],
    }));
    const ask = () =>
      TonChain().getTransaction({txHash: 'aa', contractAddress: RECIPIENT});
    const {data} = await ask();
    expect(data).toMatchObject({
      isStatusOnly: true,
      link: 'aa',
      status: 'SUCCESS',
    });
    for (const field of ['amount', 'from', 'to']) {
      expect(data).not.toHaveProperty(field);
    }
    TonScan.getTransactionByHash.mockResolvedValue({
      data: [scanned({...paid, action: {success: false}})],
    });
    expect((await ask()).data).toMatchObject({status: 'FAILED'});
  });

  it('shows a transaction also when the wallet’s address is not known', async () => {
    await expect(details(scanned({}), undefined)).resolves.toMatchObject({
      from: SENDER,
      to: ME.toString(),
    });
  });
});

// The wallet's seqno is the one the send was signed with until the network
// has processed it, and one more after that.
describe('TonChain.waitForConfirmation', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  const wait = (sentSeqno, seqnos, payment = {}) => {
    const getSeqno = jest.fn();
    seqnos.forEach(value => getSeqno.mockResolvedValueOnce(value));
    getSeqno.mockResolvedValue(seqnos[seqnos.length - 1]);
    const result = TonChain().waitForConfirmation({
      transaction: {seqno: sentSeqno, walletContract: {getSeqno}, ...payment},
    });
    return {result, getSeqno};
  };

  // The seqno moves also when the wallet could not send the money.
  describe('what became of the payment', () => {
    const HASH = 'ab'.repeat(32);
    const outcomes = (...answers) => {
      TonScan.getPaymentOutcome = jest.fn(async () => null);
      answers.forEach(answer =>
        TonScan.getPaymentOutcome.mockResolvedValueOnce(answer),
      );
    };
    afterEach(() => {
      delete TonScan.getPaymentOutcome;
    });

    it('is a failure when it did not leave the wallet', async () => {
      outcomes('failed');
      const {result} = wait(SEQNO, [SEQNO + 1], {hash: HASH});
      await jest.advanceTimersByTimeAsync(10000);
      await expect(result).resolves.toEqual({status: 'failed'});
      expect(TonScan.getPaymentOutcome).toHaveBeenCalledWith({
        msgHash: HASH,
        isToken: false,
      });
    });

    it('is asked for again while the index does not know the payment', async () => {
      outcomes(null, 'failed');
      const {result} = wait(SEQNO, [SEQNO + 1], {hash: HASH, isToken: true});
      await jest.advanceTimersByTimeAsync(2 * 10000);
      await expect(result).resolves.toEqual({status: 'failed'});
      expect(TonScan.getPaymentOutcome).toHaveBeenLastCalledWith({
        msgHash: HASH,
        isToken: true,
      });
    });

    it('says that the token did not move when its account refused it', async () => {
      outcomes('refused');
      const {result} = wait(SEQNO, [SEQNO + 1], {hash: HASH, isToken: true});
      await jest.advanceTimersByTimeAsync(10000);
      await expect(result).resolves.toEqual({
        status: 'failed',
        message: TOKEN_NOT_MOVED_MESSAGE,
      });
    });

    it('is a success when it left the wallet', async () => {
      outcomes('sent');
      const {result} = wait(SEQNO, [SEQNO + 1], {hash: HASH});
      await jest.advanceTimersByTimeAsync(10000);
      await expect(result).resolves.toBe(true);
    });

    // The seqno alone does not say that anything was paid.
    it('stays pending when nobody knows more', async () => {
      outcomes();
      const unknown = wait(SEQNO, [SEQNO + 1], {hash: HASH});
      await jest.advanceTimersByTimeAsync(5 * 10000);
      await expect(unknown.result).resolves.toBe('pending');
      TonScan.getPaymentOutcome = jest.fn().mockRejectedValue(new Error('429'));
      const silent = wait(SEQNO, [SEQNO + 1], {hash: HASH});
      await jest.advanceTimersByTimeAsync(5 * 10000);
      await expect(silent.result).resolves.toBe('pending');
    });
  });

  it('stays pending while the seqno is still the one sent with', async () => {
    const {result} = wait(SEQNO, [SEQNO]);
    await jest.advanceTimersByTimeAsync(5 * 10000);
    await expect(result).resolves.toBe('pending');
  });

  it('confirms once the seqno has moved past it', async () => {
    const {result, getSeqno} = wait(SEQNO, [SEQNO, SEQNO + 1]);
    await jest.advanceTimersByTimeAsync(2 * 10000);
    await expect(result).resolves.toBe(true);
    expect(getSeqno).toHaveBeenCalledTimes(2);
  });

  it('waits for the first send of a new wallet (seqno 0) too', async () => {
    const {result} = wait(0, [0, 1]);
    await jest.advanceTimersByTimeAsync(2 * 10000);
    await expect(result).resolves.toBe(true);
  });

  // Each check starts every 10 s. When the fifth answers after 15 s, the
  // sixth has already started.
  it('stays pending, and stops asking, when the node answers slowly', async () => {
    const getSeqno = jest.fn(async () => SEQNO);
    getSeqno.mockImplementation(() =>
      getSeqno.mock.calls.length < 5
        ? Promise.resolve(SEQNO)
        : new Promise(resolve => setTimeout(() => resolve(SEQNO), 15000)),
    );
    const result = TonChain().waitForConfirmation({
      transaction: {seqno: SEQNO, walletContract: {getSeqno}},
    });
    await jest.advanceTimersByTimeAsync(10 * 10000);
    await expect(result).resolves.toBe('pending');
    const calls = getSeqno.mock.calls.length;
    await jest.advanceTimersByTimeAsync(10 * 10000);
    expect(getSeqno).toHaveBeenCalledTimes(calls);
  });
});
