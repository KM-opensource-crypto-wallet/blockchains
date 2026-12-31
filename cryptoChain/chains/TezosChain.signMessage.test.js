/**
 * tezos_sign → TezosChain.signMessage. The first payload byte is the
 * watermark: 0x03 is an operation, 0x01/0x02/0x11-0x13 are block and
 * consensus messages; those are refused. 0x05 (Micheline, what sign-in
 * messages use) and raw bytes are signed.
 *
 * TezosChain.send re-estimates the transfer and signs it with those limits
 * only when it costs at most the fee the user confirmed, plus a margin. The
 * reveal Taquito adds to an account's first send is counted in the fee shown
 * and in that check.
 *
 * Runner: node-env jest config (image moduleNameMapper).
 */
import {Buffer} from 'buffer';
import {b58Encode, PrefixV2, verifySignature} from '@taquito/utils';
import {InMemorySigner} from '@taquito/signer';
import {TezosToolkit} from '@taquito/taquito';
import {TezosChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/TezosChain';

jest.mock('dok-wallet-blockchain-networks/service/tzkt', () => ({Tzkt: {}}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getRPCUrl: jest.fn(() => 'http://localhost'),
}));
jest.mock('dok-wallet-blockchain-networks/helper', () => ({
  fetchRequest: jest.fn(),
  getExplorerTxUrl: jest.fn(),
  parseBalance: jest.fn(v => v),
}));

const privateKey = b58Encode(new Uint8Array(32).fill(7), PrefixV2.Ed25519Seed);
const hex = text => Buffer.from(text).toString('hex');
// Micheline-packed string: 05 01 <4-byte length> <utf-8>.
const micheline = text =>
  '0501' + Buffer.from(text).length.toString(16).padStart(8, '0') + hex(text);

const sign = payload =>
  TezosChain().signMessage({
    signTypeData: {account: 'tz1…', payload},
    privateKey,
  });

describe('TezosChain.signMessage', () => {
  let publicKey;
  beforeAll(async () => {
    publicKey = await (
      await InMemorySigner.fromSecretKey(privateKey)
    ).publicKey();
  });
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    console.error.mockRestore();
  });

  it('signs a Micheline (05) sign-in message', async () => {
    const payload = micheline('Tezos Signed Message: example.com 2026-11-27');
    const {signature} = await sign(payload);
    expect(verifySignature(payload, publicKey, signature)).toBe(true);
  });

  it('signs raw text bytes', async () => {
    const payload = hex('hello');
    const {signature} = await sign(payload);
    expect(verifySignature(payload, publicKey, signature)).toBe(true);
  });

  it.each(['03', '01', '02', '11', '12', '13'])(
    'refuses a payload starting with watermark %s',
    async watermark => {
      await expect(sign(watermark + 'ab'.repeat(40))).rejects.toThrow(
        /not a message/i,
      );
    },
  );

  it('refuses an operation payload given with a 0x prefix or in an array', async () => {
    await expect(sign('0x03' + 'ab'.repeat(40))).rejects.toThrow(
      /not a message/i,
    );
    await expect(
      TezosChain().signMessage({
        signTypeData: [{payload: '03' + 'ab'.repeat(40)}],
        privateKey,
      }),
    ).rejects.toThrow(/not a message/i);
  });
});

describe('TezosChain.send', () => {
  const TO = 'tz1burnburnburnburnburnburnburjAYjjX';
  let estimateTransfer;
  let walletTransfer;
  let operation;
  let getManagerKey;
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    // The account's key is on chain (revealed) unless a test says otherwise.
    getManagerKey = jest.fn(async () => 'edpkKey');
    jest
      .spyOn(TezosToolkit.prototype, 'rpc', 'get')
      .mockReturnValue({getManagerKey});
    estimateTransfer = jest.fn();
    operation = {opHash: 'op1', status: jest.fn()};
    walletTransfer = jest.fn(() => ({send: jest.fn(async () => operation)}));
    jest
      .spyOn(TezosToolkit.prototype, 'estimate', 'get')
      .mockReturnValue({transfer: estimateTransfer});
    jest
      .spyOn(TezosToolkit.prototype, 'wallet', 'get')
      .mockReturnValue({transfer: walletTransfer});
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  // What the node's estimate gives now, in mutez.
  const estimateNow = ({fee = 400, burn = 0} = {}) =>
    estimateTransfer.mockResolvedValue({
      suggestedFeeMutez: fee,
      burnFeeMutez: burn,
      gasLimit: 170,
      storageLimit: burn / 250,
    });
  const send = transactionFee =>
    TezosChain().send({to: TO, amount: '1.5', privateKey, transactionFee});
  const feeChanged = {
    userTitle: 'Network fee changed',
    message: expect.stringMatching(/^The network fee is now higher/),
  };

  it('signs with the fee, gas and storage limits of the new estimate', async () => {
    estimateNow({fee: 400});
    await expect(send('0.0004')).resolves.toBe(operation);
    expect(estimateTransfer).toHaveBeenCalledWith({to: TO, amount: '1.5'});
    expect(walletTransfer).toHaveBeenCalledWith({
      to: TO,
      amount: '1.5',
      fee: 400,
      gasLimit: 170,
      storageLimit: 0,
    });
  });

  it('accepts a small rise, up to 10 % or 100 mutez over the fee shown', async () => {
    estimateNow({fee: 500});
    await expect(send('0.0004')).resolves.toBe(operation);
    estimateNow({fee: 11000});
    await expect(send('0.01')).resolves.toBe(operation);
  });

  it('signs nothing when the fee is now higher than that', async () => {
    estimateNow({fee: 501});
    await expect(send('0.0004')).rejects.toMatchObject(feeChanged);
    estimateNow({fee: 6000260});
    await expect(send('0.0004')).rejects.toMatchObject(feeChanged);
    expect(walletTransfer).not.toHaveBeenCalled();
  });

  it('counts the storage the operation may burn', async () => {
    // A new account: 257 bytes at 250 mutez each.
    estimateNow({fee: 400, burn: 64250});
    await expect(send('0.0004')).rejects.toMatchObject(feeChanged);
    await expect(send('0.06463')).resolves.toBe(operation);
  });

  it('signs nothing without a fee that was shown', async () => {
    estimateNow({fee: 400});
    for (const shown of [undefined, 0, '0', 'abc']) {
      await expect(send(shown)).rejects.toMatchObject(feeChanged);
    }
    expect(walletTransfer).not.toHaveBeenCalled();
  });

  describe('estimateWalletConnectFee', () => {
    const ACCOUNT = 'tz1VSUr8wwNhLAzempoch5d6hLRiTh8Cjcjb';
    const operation1 = {kind: 'transaction', destination: TO, amount: '2'};
    const feeOf = operations =>
      TezosChain().estimateWalletConnectFee({
        signTypeData: {account: ACCOUNT, operations},
        account: ACCOUNT,
      });
    let setProvider;
    beforeEach(() => {
      setProvider = jest
        .spyOn(TezosToolkit.prototype, 'setProvider')
        .mockImplementation(() => {});
    });

    it('gives the fee with the storage it burns, for the account that asks', async () => {
      estimateNow({fee: 400, burn: 64250});
      await expect(feeOf([operation1])).resolves.toEqual({feeUnits: '64650'});
      expect(estimateTransfer.mock.calls[0][0]).toMatchObject({to: TO});
      expect(getManagerKey).toHaveBeenCalledWith(ACCOUNT);
      const [{signer}] = setProvider.mock.calls.at(-1);
      await expect(signer.publicKeyHash()).resolves.toBe(ACCOUNT);
      await expect(signer.sign('03')).rejects.toThrow('only estimates');
    });

    it('adds up the operations of one request', async () => {
      const batch = jest.fn(async operations =>
        operations.map(() => ({suggestedFeeMutez: 300, burnFeeMutez: 50})),
      );
      jest
        .spyOn(TezosToolkit.prototype, 'estimate', 'get')
        .mockReturnValue({batch});
      await expect(feeOf([operation1, operation1])).resolves.toEqual({
        feeUnits: '700',
      });
      expect(batch.mock.calls[0][0]).toHaveLength(2);
    });

    it('gives none for an account that never paid, or what the wallet refuses', async () => {
      estimateNow({fee: 400});
      getManagerKey.mockResolvedValue(null);
      await expect(feeOf([operation1])).resolves.toBeNull();
      getManagerKey.mockResolvedValue('edpkKey');
      await expect(feeOf([])).resolves.toBeNull();
      await expect(
        feeOf([operation1, {kind: 'delegation', delegate: TO}]),
      ).resolves.toBeNull();
      expect(estimateTransfer).not.toHaveBeenCalled();
    });
  });

  // Taquito adds a reveal (334 mutez for tz1) in front of the first send of
  // an account whose key is not on chain; estimate.transfer leaves it out.
  describe('an account whose key is not on chain yet', () => {
    beforeEach(() => {
      getManagerKey.mockResolvedValue(null);
    });

    it('counts the reveal in the fee check', async () => {
      estimateNow({fee: 400});
      await expect(send('0.0004')).rejects.toMatchObject(feeChanged);
      await expect(send('0.000734')).resolves.toBe(operation);
      expect(walletTransfer).toHaveBeenCalledTimes(1);
    });

    it('counts the reveal in the fee shown', async () => {
      estimateTransfer.mockResolvedValue({
        suggestedFeeMutez: 400,
        burnFeeMutez: 0,
      });
      const estimate = () =>
        TezosChain().getEstimateFee({toAddress: TO, amount: '2', privateKey});
      await expect(estimate()).resolves.toEqual({fee: '734'});
      getManagerKey.mockResolvedValue({key: 'edpkKey'});
      await expect(estimate()).resolves.toEqual({fee: '400'});
    });
  });

  // The least a node takes is 20 mutez below the fee the library suggests.
  describe('Max', () => {
    const estimateFor = amount => {
      estimateTransfer.mockResolvedValue({
        suggestedFeeMutez: 400,
        minimalFeeMutez: 380,
        burnFeeMutez: 69250,
        totalCost: 69630,
      });
      return TezosChain().getEstimateFee({toAddress: TO, amount, privateKey});
    };

    it('shows the fee that is signed, for a new address too', async () => {
      await expect(estimateFor('2')).resolves.toEqual({fee: '69650'});
      await expect(send('0.06965')).resolves.toBe(operation);
      expect(walletTransfer.mock.calls[0][0].fee).toBe(400);
    });

    it('signs the fee that was shown when the new estimate is a little higher', async () => {
      estimateTransfer.mockResolvedValue({
        suggestedFeeMutez: 402,
        minimalFeeMutez: 382,
        burnFeeMutez: 69250,
      });
      await send('0.06965');
      expect(walletTransfer.mock.calls[0][0].fee).toBe(400);
      // Below what a node takes: the new fee.
      estimateTransfer.mockResolvedValue({
        suggestedFeeMutez: 430,
        minimalFeeMutez: 410,
        burnFeeMutez: 69250,
      });
      await send('0.06965');
      expect(walletTransfer.mock.calls[1][0].fee).toBe(430);
    });

    // A contract can want an exact amount.
    it('asks with the amount itself, and with less when that fails', async () => {
      const asked = () =>
        estimateTransfer.mock.calls.map(([{amount}]) => amount);
      await estimateFor('2.5');
      expect(asked()).toEqual(['2.5']);
      for (const [amount, less] of [
        ['2.5', '1.5'],
        ['0.9', '0.45'],
        ['0.000001', '0.000001'],
      ]) {
        estimateTransfer.mockClear();
        estimateTransfer.mockRejectedValueOnce(new Error('balance_too_low'));
        await expect(estimateFor(amount)).resolves.toEqual({fee: '69650'});
        expect(asked()).toEqual([amount, less]);
      }
    });
  });

  it('still reports an estimate the node could not give as not sent', async () => {
    estimateTransfer.mockRejectedValue(new Error('node down'));
    await expect(send('0.0004')).resolves.toBeUndefined();
    expect(walletTransfer).not.toHaveBeenCalled();
  });

  describe('broadcast', () => {
    let injectOperation;
    beforeEach(() => {
      injectOperation = jest.fn();
      jest
        .spyOn(TezosToolkit.prototype, 'rpc', 'get')
        .mockReturnValue({injectOperation, getManagerKey});
      const setProvider = jest.spyOn(TezosToolkit.prototype, 'setProvider');
      // The signed operation goes out through the injector send() set.
      walletTransfer.mockImplementation(() => ({
        send: async () => {
          const [{injectorProvider}] = setProvider.mock.calls.at(-1);
          await injectorProvider.inject('signed-bytes');
          return operation;
        },
      }));
      estimateNow({fee: 400});
    });

    it('sends the signed operation', async () => {
      injectOperation.mockResolvedValue('op1');
      await expect(send('0.0004')).resolves.toBe(operation);
      expect(injectOperation).toHaveBeenCalledWith('signed-bytes');
    });

    it.each([
      ['no answer', new Error('Http request failed')],
      [
        'a gateway error',
        Object.assign(new Error('Bad Gateway'), {status: 502}),
      ],
    ])('reports %s from the injection as maybe sent', async (_, error) => {
      injectOperation.mockRejectedValue(error);
      await expect(send('0.0004')).rejects.toMatchObject({maybeSent: true});
    });

    describe('for a site', () => {
      const operationOf = destination => ({
        kind: 'transaction',
        destination,
        amount: '1000000',
      });
      it('sends nothing for a contract call or another account', async () => {
        const sendIt = signTypeData =>
          TezosChain().sendRawTransaction({signTypeData, privateKey});
        await expect(
          sendIt({
            operations: [
              {
                ...operationOf(TO),
                parameters: {entrypoint: 'deposit', value: {prim: 'Unit'}},
              },
            ],
          }),
        ).rejects.toThrow(/calls a contract/);
        await expect(
          sendIt({
            account: 'tz1VSUr8wwNhLAzempoch5d6hLRiTh8Cjcjb',
            operations: [operationOf(TO)],
          }),
        ).rejects.toThrow(/another Tezos account/);
        expect(injectOperation).not.toHaveBeenCalled();
      });

      const sendForSite = count =>
        TezosChain()
          .sendRawTransaction({
            signTypeData: {operations: Array(count).fill(operationOf(TO))},
            privateKey,
          })
          .catch(e => e);
      beforeEach(() => {
        const setProvider = TezosToolkit.prototype.setProvider;
        const inject = async () => {
          const [{injectorProvider}] = setProvider.mock.calls.at(-1);
          await injectorProvider.inject('signed-bytes');
          return {hash: 'op1'};
        };
        const batch = {withTransfer: () => batch, send: inject};
        jest
          .spyOn(TezosToolkit.prototype, 'contract', 'get')
          .mockReturnValue({transfer: inject, batch: () => batch});
      });

      it.each([1, 2])('answers with the hash (%s payments)', async count => {
        injectOperation.mockResolvedValue('op1');
        expect(await sendForSite(count)).toEqual({operationHash: 'op1'});
      });

      // A contract that gets a payment can write more storage by then.
      describe('with the fee of the request screen', () => {
        const transfers = [];
        const estimate = {
          suggestedFeeMutez: 400,
          burnFeeMutez: 250,
          gasLimit: 170,
          storageLimit: 1,
        };
        beforeEach(() => {
          transfers.length = 0;
          injectOperation.mockResolvedValue('op1');
          const batch = {
            withTransfer: transfer => transfers.push(transfer) && batch,
            send: async () => ({hash: 'op1'}),
          };
          jest
            .spyOn(TezosToolkit.prototype, 'contract', 'get')
            .mockReturnValue({
              transfer: async transfer =>
                transfers.push(transfer) && {hash: 'op1'},
              batch: () => batch,
            });
          jest
            .spyOn(TezosToolkit.prototype, 'estimate', 'get')
            .mockReturnValue({
              transfer: async () => estimate,
              batch: async items => items.map(() => estimate),
            });
        });
        const pay = (count, shownFeeUnits) =>
          TezosChain().sendRawTransaction({
            signTypeData: {operations: Array(count).fill(operationOf(TO))},
            privateKey,
            shownFeeUnits,
          });

        it.each([
          [1, '650'],
          [2, '1300'],
        ])('signs it as it is (%s payments)', async (count, shown) => {
          await expect(pay(count, shown)).resolves.toEqual({
            operationHash: 'op1',
          });
          expect(transfers).toHaveLength(count);
          expect(transfers[0]).toMatchObject({
            to: TO,
            fee: 400,
            gasLimit: 170,
            storageLimit: 1,
          });
        });

        it.each([1, 2])(
          'signs nothing when it is higher now (%s payments)',
          async count => {
            await expect(pay(count, '400')).rejects.toMatchObject({
              userTitle: 'Network fee changed',
              message: expect.stringMatching(/Ask the site/),
            });
            expect(transfers).toEqual([]);
          },
        );
      });

      it.each([1, 2])(
        'may have been sent when the answer was lost (%s payments)',
        async count => {
          injectOperation.mockRejectedValue(new Error('Http request failed'));
          expect(await sendForSite(count)).toMatchObject({maybeSent: true});
        },
      );
    });

    it('reports a node that turned the operation down as not sent', async () => {
      injectOperation.mockRejectedValue(
        Object.assign(new Error('counter_in_the_past'), {status: 500}),
      );
      await expect(send('0.0004')).resolves.toBeUndefined();
    });
  });
});
