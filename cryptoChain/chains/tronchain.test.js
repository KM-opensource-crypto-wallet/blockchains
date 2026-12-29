import {Buffer} from 'buffer';
import {
  getTronFeeLimit,
  TRON_MAX_FEE_LIMIT_SUN,
  TRON_MIN_FEE_LIMIT_SUN,
  TronChain,
} from 'dok-wallet-blockchain-networks/cryptoChain/chains/TronChain';
import {TronWeb} from 'tronweb';
import {TronScan} from 'dok-wallet-blockchain-networks/service/tronScan';

// TronChain builds its provider list from these. getPremiumRPCUrl returns a
// URL string ('' when the chain has no proxy); tests that need failover
// override it to add a second, earlier provider.
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getPremiumRPCUrl: jest.fn(() => ''),
  getRPCUrl: jest.fn(key =>
    key === 'tron_full_host' ? 'http://tron.test' : null,
  ),
}));

jest.mock('dok-wallet-blockchain-networks/service/tronScan', () => ({
  TronScan: {getTransactionByHash: jest.fn()},
}));

jest.mock('tronweb', () => ({TronWeb: jest.fn()}));

const {
  getPremiumRPCUrl,
} = require('dok-wallet-blockchain-networks/rpcUrls/rpcUrls');

/**
 * A TronWeb test double. Only the surface TronChain actually touches is
 * implemented; overrides are merged in per test.
 *
 * NB: getAccount results deliberately carry no `address` field. TronChain
 * caches account info at module scope for 10s and busts that cache by
 * comparing `accountInfo.address` against the requested address — leaving it
 * undefined keeps every call a real fetch, so tests stay order-independent.
 */
const fakeTronWeb = (overrides = {}) => ({
  trx: {
    getAccount: jest.fn().mockResolvedValue({balance: 1000000}),
    sign: jest.fn(async txn => ({...txn, signature: ['sig'], txID: 'txid1'})),
    sendRawTransaction: jest.fn().mockResolvedValue({result: true}),
    getTransactionInfo: jest.fn().mockResolvedValue({id: 'testTransactionId'}),
    // Full-node (latest block) reads. getAccount / getTransactionInfo above
    // are the solidity node, about 19 blocks behind the head.
    getUnconfirmedAccount: jest.fn().mockResolvedValue({balance: 1000000}),
    getUnconfirmedTransactionInfo: jest.fn().mockResolvedValue({}),
    ...(overrides.trx || {}),
  },
  transactionBuilder: {
    sendTrx: jest.fn().mockResolvedValue({raw_data: {}, txID: 'txid1'}),
    triggerSmartContract: jest
      .fn()
      .mockResolvedValue({transaction: {raw_data: {}, txID: 'txid1'}}),
    addUpdateData: jest.fn(txn => txn),
    ...(overrides.transactionBuilder || {}),
  },
  contract: jest.fn(() => ({
    at: jest.fn().mockResolvedValue({}),
    balanceOf: () => ({call: jest.fn().mockResolvedValue(5000000)}),
    name: () => ({call: jest.fn().mockResolvedValue('Tether')}),
    symbol: () => ({call: jest.fn().mockResolvedValue('USDT')}),
    decimals: () => ({call: jest.fn().mockResolvedValue(6)}),
    ...(overrides.contract || {}),
  })),
  // withRpcSession swaps the axios adapter on both HTTP providers.
  fullNode: {
    request: jest.fn().mockResolvedValue({data: []}),
    instance: {defaults: {}},
    ...(overrides.fullNode || {}),
  },
  solidityNode: {
    instance: {defaults: {}},
    ...(overrides.solidityNode || {}),
  },
  setAddress: jest.fn(),
  toSun: jest.fn(amount => amount),
  toUtf8: jest.fn(value => value),
  isAddress: jest.fn(() => true),
  address: {
    fromPrivateKey: jest.fn(() => 'addressFromPrivateKey'),
    toHex: jest.fn(() => 'hexAddress'),
    fromHex: jest.fn(hex => `from:${hex}`),
  },
  ...overrides,
});

// Every provider attempt gets the same double unless a test says otherwise.
const useTronWeb = instance => TronWeb.mockImplementation(() => instance);

describe('TronChain', () => {
  let tronWeb;
  let instance;

  beforeEach(() => {
    jest.clearAllMocks();
    getPremiumRPCUrl.mockReturnValue('');
    tronWeb = fakeTronWeb();
    useTronWeb(tronWeb);
    instance = TronChain();
  });

  it('should get icon name', async () => {
    await expect(instance.getIconName()).resolves.toEqual('TRX');
  });

  // The default instance is created lazily on first offline use, so
  // TronChain() itself never constructs TronWeb.
  it('constructs TronWeb lazily and propagates a construction failure', () => {
    expect(TronWeb).not.toHaveBeenCalled();
    const error = new Error('TronWeb creation error');
    TronWeb.mockImplementationOnce(() => {
      throw error;
    });
    expect(() => instance.isValidAddress({address: 'address'})).toThrow(error);
  });

  describe('getBalance', () => {
    it('returns the account balance as a string', async () => {
      await expect(instance.getBalance({address: 'address'})).resolves.toEqual(
        '1000000',
      );
    });

    it('returns 0 when the account has no balance', async () => {
      tronWeb.trx.getUnconfirmedAccount.mockResolvedValue({balance: 0});
      await expect(instance.getBalance({address: 'address'})).resolves.toEqual(
        '0',
      );
    });

    it('returns 0 for an account the node does not know', async () => {
      tronWeb.trx.getUnconfirmedAccount.mockResolvedValue({});
      await expect(
        instance.getBalance({address: 'unknown_address'}),
      ).resolves.toEqual('0');
    });

    it('reads the latest block, not the solidified state', async () => {
      // Right after a send the solidity node still has the old balance for
      // ~19 blocks; the coin screen must show the new one.
      tronWeb.trx.getAccount.mockResolvedValue({balance: 5000000});
      tronWeb.trx.getUnconfirmedAccount.mockResolvedValue({balance: 3000000});
      await expect(instance.getBalance({address: 'address'})).resolves.toEqual(
        '3000000',
      );
    });

    it('answers a refresh right after a send with the new balance, not a cached one', async () => {
      // An address the cache can match (other tests leave `address` unset).
      tronWeb.address.toHex.mockReturnValue('cacheTestHex');
      tronWeb.trx.getUnconfirmedAccount.mockResolvedValue({
        address: 'cacheTestHex',
        balance: 3000000,
      });
      await instance.getBalance({address: 'address'});

      tronWeb.trx.getUnconfirmedAccount.mockResolvedValue({
        address: 'cacheTestHex',
        balance: 2000000,
      });
      await expect(instance.getBalance({address: 'address'})).resolves.toEqual(
        '2000000',
      );
    });

    // 0 would look as if the money was gone: the caller keeps the last balance.
    it('fails when every provider fails', async () => {
      tronWeb.trx.getUnconfirmedAccount.mockRejectedValue(
        new Error('node down'),
      );
      await expect(instance.getBalance({address: 'address'})).rejects.toThrow(
        'node down',
      );
    });

    it('is 0 for an address the network does not know', async () => {
      tronWeb.trx.getUnconfirmedAccount.mockResolvedValue({});
      await expect(instance.getBalance({address: 'address'})).resolves.toBe(
        '0',
      );
    });

    it.each(['<html></html>', {Error: 'busy'}, null])(
      'fails when the answer is no account: %j',
      async answer => {
        tronWeb.trx.getUnconfirmedAccount.mockResolvedValue(answer);
        await expect(instance.getBalance({address: 'address'})).rejects.toThrow(
          'could not be read',
        );
      },
    );

    it('falls through to the next provider when the first one fails', async () => {
      // Two providers: a premium one first, then the trongrid fallback.
      getPremiumRPCUrl.mockReturnValue('http://premium.test');
      const dead = fakeTronWeb();
      dead.trx.getUnconfirmedAccount.mockRejectedValue(new Error('node down'));
      const healthy = fakeTronWeb();
      healthy.trx.getUnconfirmedAccount.mockResolvedValue({balance: 4242});

      TronWeb.mockImplementationOnce(() => dead) // provider 0 — fails
        .mockImplementationOnce(() => healthy); // provider 1 — succeeds

      await expect(instance.getBalance({address: 'address'})).resolves.toEqual(
        '4242',
      );
    });
  });

  describe('getTokenBalance', () => {
    it('reads balanceOf from the trc20 contract', async () => {
      await expect(
        instance.getTokenBalance({
          address: 'address',
          contractAddress: 'contractAddress',
        }),
      ).resolves.toEqual('5000000');
    });

    it('is 0 for a token the network does not have', async () => {
      tronWeb.contract.mockImplementation(() => ({
        balanceOf: () => ({
          call: jest.fn().mockRejectedValue('Smart contract is not exist.'),
        }),
      }));
      await expect(
        instance.getTokenBalance({
          address: 'address',
          contractAddress: 'noSuchToken',
        }),
      ).resolves.toBe('0');
    });

    it('fails when the contract call fails', async () => {
      tronWeb.contract.mockImplementation(() => ({
        balanceOf: () => ({
          call: jest.fn().mockRejectedValue(new Error('reverted')),
        }),
      }));
      await expect(
        instance.getTokenBalance({
          address: 'address',
          contractAddress: 'contractAddressNotOwned',
        }),
      ).rejects.toThrow('reverted');
    });
  });

  describe('getContract', () => {
    it('returns name, symbol and decimals', async () => {
      await expect(
        instance.getContract({contractAddress: 'contractAddress'}),
      ).resolves.toEqual({name: 'Tether', symbol: 'USDT', decimals: 6});
    });

    // The `at` lookup resolves to a contract with no name, and TronChain
    // retries through the local trc20 ABI before giving up.
    it('returns empty fields when the contract exposes no metadata', async () => {
      tronWeb.contract.mockImplementation(() => ({
        at: jest.fn().mockResolvedValue({}),
      }));
      await expect(
        instance.getContract({contractAddress: 'contractAddress'}),
      ).resolves.toEqual({name: '', symbol: '', decimals: ''});
    });

    it('falls back to an empty object when every provider fails', async () => {
      tronWeb.contract.mockImplementation(() => {
        throw new Error('Mocked error');
      });
      await expect(
        instance.getContract({contractAddress: null}),
      ).resolves.toEqual({});
    });
  });

  describe('getTransactions', () => {
    it('maps a TRX transfer into the wallet transaction shape', async () => {
      tronWeb.fullNode.request.mockResolvedValue({
        data: [
          {
            txID: 'txID123',
            blockNumber: 10,
            ret: [{contractRet: 'SUCCESS', fee: 10}],
            raw_data: {
              timestamp: 1700000000000,
              contract: [
                {
                  type: 'TransferContract',
                  parameter: {
                    value: {
                      owner_address: 'ownerHex',
                      to_address: 'toHex',
                      amount: 5000000,
                    },
                  },
                },
              ],
            },
          },
        ],
      });

      const transactions = await instance.getTransactions({address: 'address'});

      expect(transactions).toHaveLength(1);
      expect(transactions[0]).toMatchObject({
        amount: '5000000',
        link: 'txID123',
        status: 'SUCCESS',
        blockNumber: 10,
        transactionType: 'regular',
        from: 'from:ownerHex',
        to: 'from:toHex',
      });
    });

    // Anyone can make a TRC-10 token, and its amount is not in TRX.
    it('leaves out tokens of strangers, and shows no amount for own ones', async () => {
      const token = (txID, owner_address) => ({
        txID,
        ret: [{contractRet: 'SUCCESS'}],
        raw_data: {
          contract: [
            {
              type: 'TransferAssetContract',
              parameter: {
                value: {owner_address, to_address: 'toHex', amount: 5000000},
              },
            },
          ],
        },
      });
      tronWeb.fullNode.request.mockResolvedValue({
        data: [token('theirs', 'strangerHex'), token('mine', 'meHex')],
      });
      const rows = await instance.getTransactions({address: 'from:meHex'});
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        link: 'mine',
        amount: '',
        transactionType: 'smartContract',
      });
    });
  });

  describe('WalletConnect signing', () => {
    const permissionUpdate = {
      txID: 'ab'.repeat(32),
      raw_data: {
        contract: [
          {
            type: 'AccountPermissionUpdateContract',
            parameter: {value: {owner_address: '41' + '11'.repeat(20)}},
          },
        ],
      },
      raw_data_hex: '00',
    };
    const transfer = {
      ...permissionUpdate,
      raw_data: {
        contract: [
          {
            type: 'TransferContract',
            parameter: {
              value: {
                owner_address: 'addressFromPrivateKey',
                amount: 1,
                to_address: '41' + '22'.repeat(20),
              },
            },
          },
        ],
      },
    };

    it.each(['signRawTransaction', 'sendRawTransaction'])(
      '%s refuses AccountPermissionUpdate without signing',
      async method => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const error = await instance[method]({
          payload: {transactionData: permissionUpdate},
          privateKey: 'aa'.repeat(32),
        }).then(
          () => null,
          e => e,
        );
        expect(String(error?.message ?? error)).toMatch(
          /controls your Tron account/,
        );
        expect(tronWeb.trx.sign).not.toHaveBeenCalled();
        console.error.mockRestore();
      },
    );

    it.each(['signRawTransaction', 'sendRawTransaction'])(
      '%s refuses the old freeze without signing',
      async method => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const error = await instance[method]({
          payload: {
            transactionData: {
              ...permissionUpdate,
              raw_data: {
                contract: [
                  {
                    type: 'FreezeBalanceContract',
                    parameter: {
                      value: {owner_address: 'addressFromPrivateKey'},
                    },
                  },
                ],
              },
            },
          },
          privateKey: 'aa'.repeat(32),
        }).then(
          () => null,
          e => e,
        );
        expect(String(error?.message ?? error)).toMatch(/no longer accepts/);
        expect(tronWeb.trx.sign).not.toHaveBeenCalled();
        console.error.mockRestore();
      },
    );

    it.each(['signRawTransaction', 'sendRawTransaction'])(
      '%s refuses a contract call given without its data',
      async method => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const error = await instance[method]({
          payload: {
            transactionData: {
              ...permissionUpdate,
              raw_data: {
                contract: [
                  {
                    type: 'TriggerSmartContract',
                    parameter: {
                      value: {
                        owner_address: '41' + '11'.repeat(20),
                        contract_address: '41' + '33'.repeat(20),
                        function_selector: 'transfer(address,uint256)',
                        parameter: '0'.repeat(128),
                      },
                    },
                  },
                ],
              },
            },
          },
          privateKey: 'aa'.repeat(32),
        }).then(
          () => null,
          e => e,
        );
        expect(String(error?.message ?? error)).toMatch(/cannot show/);
        expect(tronWeb.trx.sign).not.toHaveBeenCalled();
        console.error.mockRestore();
      },
    );

    it.each(['signRawTransaction', 'sendRawTransaction'])(
      '%s refuses a transaction of another account',
      async method => {
        const [contract] = transfer.raw_data.contract;
        const other = {
          ...contract,
          parameter: {
            value: {
              ...contract.parameter.value,
              owner_address: '41' + '11'.repeat(20),
            },
          },
        };
        for (const [contracts, reason] of [
          [[other], /another Tron account/],
          [[contract, other], /only sign the first one/],
        ]) {
          const error = await instance[method]({
            payload: {
              transactionData: {...transfer, raw_data: {contract: contracts}},
            },
            privateKey: 'aa'.repeat(32),
          }).then(
            () => null,
            e => e,
          );
          expect(String(error?.message ?? error)).toMatch(reason);
        }
        expect(tronWeb.trx.sign).not.toHaveBeenCalled();
      },
    );

    describe('sendRawTransaction', () => {
      const sendForSite = () =>
        instance
          .sendRawTransaction({
            payload: {transactionData: transfer},
            privateKey: 'aa'.repeat(32),
          })
          .catch(e => e);
      beforeEach(() => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
      });
      afterEach(() => console.error.mockRestore());

      it('answers with the id of a payment the node took', async () => {
        expect(await sendForSite()).toEqual({result: true, txid: 'txid1'});
      });

      it('never counts a refused payment as sent, also when the answer names an id', async () => {
        tronWeb.trx.sendRawTransaction.mockResolvedValue({
          code: 'CONTRACT_VALIDATE_ERROR',
          txid: 'txid1',
        });
        const error = await sendForSite();
        expect(error).toBeInstanceOf(Error);
        expect(error.message).toBe('CONTRACT_VALIDATE_ERROR');
        expect(error.maybeSent).toBeUndefined();
      });

      it('signs once and says that it may have been sent when the answer was lost', async () => {
        getPremiumRPCUrl.mockReturnValue('http://premium.test');
        tronWeb.trx.sendRawTransaction
          .mockRejectedValueOnce(new Error('socket hang up'))
          .mockResolvedValue({code: 'CONTRACT_VALIDATE_ERROR'});
        expect(await sendForSite()).toMatchObject({maybeSent: true});
        expect(tronWeb.trx.sign).toHaveBeenCalledTimes(1);
        getPremiumRPCUrl.mockReturnValue('');
      });
    });

    it('still signs an ordinary transfer', async () => {
      const result = await instance.signRawTransaction({
        payload: {transactionData: transfer},
        privateKey: 'aa'.repeat(32),
      });
      expect(tronWeb.trx.sign).toHaveBeenCalledTimes(1);
      expect(result.result.signature).toEqual(['sig']);
    });
  });

  // A memo is text of any language: exchanges read it as UTF-8.
  it.each(['invoice 42', 'Zahlung für Müller', '支付 7', '🙂'])(
    'writes the memo "%s" as UTF-8',
    async memo => {
      await instance.send({
        to: 'to',
        from: 'from',
        amount: 1,
        privateKey: 'key',
        memo,
      });
      const [, hex, format] =
        tronWeb.transactionBuilder.addUpdateData.mock.calls[0];
      expect(format).toBe('hex');
      expect(Buffer.from(hex, 'hex').toString('utf8')).toBe(memo);
    },
  );

  describe('send', () => {
    it('signs once and returns the broadcast result', async () => {
      const result = await instance.send({
        to: 'to',
        from: 'from',
        privateKey: 'privateKey',
        amount: '1.0',
      });

      expect(result).toMatchObject({result: true, txid: 'txid1'});
      expect(tronWeb.transactionBuilder.sendTrx).toHaveBeenCalledWith(
        'to',
        '1.0',
        'from',
      );
      // The idempotency contract: build+sign happen exactly once, so a
      // broadcast retry can never produce a second txID.
      expect(tronWeb.trx.sign).toHaveBeenCalledTimes(1);
    });

    it('strips a 0x prefix from the private key before signing', async () => {
      await instance.send({
        to: 'to',
        from: 'from',
        privateKey: '0xPRIVATEKEY',
        amount: '1.0',
      });
      expect(tronWeb.trx.sign).toHaveBeenCalledWith(
        expect.anything(),
        'PRIVATEKEY',
      );
    });

    it('treats a duplicate broadcast as success', async () => {
      tronWeb.trx.sendRawTransaction.mockResolvedValue({
        code: 'DUP_TRANSACTION_ERROR',
      });
      await expect(
        instance.send({
          to: 'to',
          from: 'from',
          privateKey: 'privateKey',
          amount: '1.0',
        }),
      ).resolves.toMatchObject({result: true, txid: 'txid1', duplicated: true});
    });

    describe('over two nodes', () => {
      const lost = new Error('socket hang up');
      const busy = Object.assign(new Error('429'), {response: {status: 429}});
      const refused = {code: 'CONTRACT_VALIDATE_ERROR'};
      // One answer per node.
      const nodes = (...answers) => {
        getPremiumRPCUrl.mockReturnValue('http://premium.test');
        answers.forEach(answer =>
          answer instanceof Error
            ? tronWeb.trx.sendRawTransaction.mockRejectedValueOnce(answer)
            : tronWeb.trx.sendRawTransaction.mockResolvedValueOnce(answer),
        );
        return instance
          .send({to: 'to', from: 'from', privateKey: 'key', amount: '1.0'})
          .catch(e => e);
      };
      beforeEach(() => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
      });
      afterEach(() => {
        console.error.mockRestore();
        getPremiumRPCUrl.mockReturnValue('');
      });

      it.each([
        ['an answer was lost before a refusal', [lost, refused]],
        ['an answer was lost after a refusal', [refused, lost]],
        ['a node was too busy', [busy, refused]],
        ['a node had an error of its own', [{code: 'OTHER_ERROR'}, refused]],
        ['a node answered nothing', [{}, refused]],
      ])('may have been sent when %s', async (_, answers) => {
        expect(await nodes(...answers)).toMatchObject({
          maybeSent: true,
          txHash: 'txid1',
        });
        expect(tronWeb.trx.sign).toHaveBeenCalledTimes(1);
      });

      it('was not sent when both refused', async () => {
        const error = await nodes(refused, {code: 'SIGERROR'});
        expect(error).toBeInstanceOf(Error);
        expect(error.maybeSent).toBeUndefined();
        expect(error.message).toBe('SIGERROR');
      });
    });

    it('rejects when the build step fails on every provider', async () => {
      const error = new Error('Mocked error');
      tronWeb.transactionBuilder.sendTrx.mockRejectedValue(error);
      await expect(
        instance.send({
          to: 'to',
          from: 'from',
          privateKey: 'privateKey',
          amount: '1.0',
        }),
      ).rejects.toThrow(error);
    });
  });

  // What the node answers for a test run (triggerconstantcontract) of a call
  // that would succeed, and of one that would revert.
  const testRunOk = (energy_used = 0) => ({
    result: {result: true},
    energy_used,
    transaction: {raw_data: {}, raw_data_hex: 'abcd', txID: 'txid1'},
  });
  const testRunFailed = () => ({
    result: {result: true, message: 'REVERT opcode executed'},
    energy_used: 12486,
    transaction: {ret: [{ret: 'FAILED'}], raw_data_hex: 'abcd'},
  });
  // No answer from any node (network, timeout, HTTP status).
  const noAnswer = () =>
    Object.assign(new Error('Network Error'), {isAxiosError: true});
  const wouldFail = {
    userTitle: 'Transaction not sent',
    message: expect.stringMatching(/^The token contract refused this/),
  };

  describe('sendToken', () => {
    beforeEach(() => {
      tronWeb.transactionBuilder.triggerConstantContract = jest
        .fn()
        .mockResolvedValue(testRunOk());
    });

    it('returns the broadcast result', async () => {
      await expect(
        instance.sendToken({
          contractAddress: 'contractAddress',
          to: 'to',
          from: 'from',
          amount: '1.0',
          privateKey: 'privateKey',
          decimal: 6,
        }),
      ).resolves.toMatchObject({result: true, txid: 'txid1'});
      expect(
        tronWeb.transactionBuilder.triggerSmartContract,
      ).toHaveBeenCalledTimes(1);
      expect(tronWeb.trx.sign).toHaveBeenCalledTimes(1);
    });

    it('rejects when the build step fails on every provider', async () => {
      const error = new Error('Mocked error');
      tronWeb.transactionBuilder.triggerSmartContract.mockRejectedValue(error);
      await expect(
        instance.sendToken({
          contractAddress: 'contractAddress',
          to: 'to',
          from: 'from',
          amount: '1.0',
          privateKey: 'privateKey',
          decimal: 6,
        }),
      ).rejects.toThrow(error);
    });

    // The amount is scaled with the decimals the wallet shows. A token that
    // has others on the network would send another amount than the one shown.
    const sendWithDecimals = (decimal, onChain) => {
      tronWeb.contract = jest.fn(() => ({
        decimals: () => ({call: jest.fn(async () => onChain)}),
      }));
      return instance.sendToken({
        contractAddress: 'contractAddress',
        to: 'to',
        from: 'from',
        amount: '1.5',
        privateKey: 'privateKey',
        decimal,
      });
    };
    const sentUnits = () =>
      tronWeb.transactionBuilder.triggerSmartContract.mock.calls[0][3][1].value;

    it.each([
      ['differ from those of the wallet', 6, 18n],
      ['are not known to the wallet', undefined, 6],
      ['cannot be read as a number', 6, undefined],
    ])('sends nothing when the decimals %s', async (_, mine, onChain) => {
      await expect(sendWithDecimals(mine, onChain)).rejects.toMatchObject({
        userTitle: 'Transaction not sent',
      });
      expect(tronWeb.trx.sign).not.toHaveBeenCalled();
    });

    it('scales the amount with the decimals of the token', async () => {
      await sendWithDecimals('18', 18n);
      expect(sentUnits()).toBe('1500000000000000000');
    });

    it('sends whole units of a token without decimals', async () => {
      tronWeb.contract = jest.fn(() => ({
        decimals: () => ({call: jest.fn(async () => 0)}),
      }));
      await instance.sendToken({
        contractAddress: 'contractAddress',
        to: 'to',
        from: 'from',
        amount: '3',
        privateKey: 'privateKey',
        decimal: 0,
      });
      expect(sentUnits()).toBe('3');
    });

    // The fee limit is what the call may burn at most. It follows a
    // simulation of the same call instead of a fixed 1,000 TRX.
    const feeLimitOfSend = async () => {
      await instance.sendToken({
        contractAddress: 'contractAddress',
        to: 'to',
        from: 'from',
        amount: '1.0',
        privateKey: 'privateKey',
        decimal: 6,
      });
      return tronWeb.transactionBuilder.triggerSmartContract.mock.calls[0][2]
        .feeLimit;
    };

    it('sets the fee limit from a simulation of the transfer', async () => {
      tronWeb.transactionBuilder.triggerConstantContract = jest
        .fn()
        .mockResolvedValue(testRunOk(131000));
      tronWeb.trx.getChainParameters = jest.fn().mockResolvedValue([
        {key: 'getEnergyFee', value: 420},
        {key: 'getTransactionFee', value: 1000},
        {key: 'getMemoFee', value: 1000000},
      ]);
      // 131,000 energy x 420 sun = 55.02 TRX; three times that.
      await expect(feeLimitOfSend()).resolves.toBe(165060000);
      expect(
        tronWeb.transactionBuilder.triggerConstantContract.mock.calls[0][1],
      ).toBe('transfer(address,uint256)');
    });

    it('keeps the old limit only when no node answers the test run', async () => {
      tronWeb.transactionBuilder.triggerConstantContract = jest
        .fn()
        .mockRejectedValue(noAnswer());
      await expect(feeLimitOfSend()).resolves.toBe(1000000000);
    });

    // TronWeb throws the node's message itself; an answer can also say so
    // only in its result fields.
    it.each([
      ['the node says it reverts', () => Promise.reject(new Error('REVERT'))],
      ['the answer marks it failed', async () => testRunFailed()],
      ['the answer has no success result', async () => ({result: {}})],
    ])('sends nothing when %s', async (_label, answer) => {
      tronWeb.transactionBuilder.triggerConstantContract = jest
        .fn()
        .mockImplementation(answer);
      await expect(
        instance.sendToken({
          contractAddress: 'contractAddress',
          to: 'to',
          from: 'from',
          amount: '1.0',
          privateKey: 'privateKey',
          decimal: 6,
        }),
      ).rejects.toMatchObject(wouldFail);
      expect(
        tronWeb.transactionBuilder.triggerSmartContract,
      ).not.toHaveBeenCalled();
      expect(tronWeb.trx.sign).not.toHaveBeenCalled();
    });
  });

  describe('getTronFeeLimit', () => {
    it('is three times the simulated energy cost', () => {
      expect(getTronFeeLimit(131000, 420)).toBe(165060000);
    });

    it('never goes below 30 TRX or above 1,000 TRX', () => {
      expect(getTronFeeLimit(65000, 100)).toBe(TRON_MIN_FEE_LIMIT_SUN);
      expect(getTronFeeLimit(50000000, 420)).toBe(TRON_MAX_FEE_LIMIT_SUN);
    });

    it('is the old 1,000 TRX limit when there is nothing to go by', () => {
      for (const [used, fee] of [
        [undefined, 420],
        [131000, undefined],
        [0, 420],
        [-5, 420],
        ['x', 420],
      ]) {
        expect(getTronFeeLimit(used, fee)).toBe(TRON_MAX_FEE_LIMIT_SUN);
      }
    });
  });

  // The provider's swap is checked (helper/swapTxGuard) before anything is
  // simulated, priced or signed.
  describe('swap checks', () => {
    const WALLET = 'TJCo98saj6WND61g1uuKwJ9GMWMT9WkJFo';
    const ROUTER = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
    const relaySwap = parameter => ({
      type: 'TriggerSmartContract',
      parameter: {
        owner_address: WALLET,
        contract_address: ROUTER,
        data: `12aa3caf${'0'.repeat(64)}`,
        call_value: 0,
        ...parameter,
      },
    });
    const swap = swapData =>
      instance.swap({swapData, from: WALLET, amount: '1', privateKey: 'key'});
    beforeEach(() => {
      tronWeb.trx.getChainParameters = jest.fn().mockResolvedValue([
        {key: 'getTransactionFee', value: 1000},
        {key: 'getEnergyFee', value: 420},
        {key: 'getMemoFee', value: 1000000},
      ]);
    });

    it('refuses a swap for another account before asking a node', async () => {
      await expect(swap(relaySwap({owner_address: ROUTER}))).rejects.toThrow(
        /The swap was stopped: it acts for another Tron account/,
      );
      expect(tronWeb.fullNode.request).not.toHaveBeenCalled();
    });

    it('refuses a raw transaction it cannot decode', async () => {
      await expect(swap({data: '0x0a02abcd'})).rejects.toThrow(
        /The swap was stopped: its transaction cannot be read/,
      );
      expect(tronWeb.fullNode.request).not.toHaveBeenCalled();
    });

    // A Relay swap is built by the node from the checked call; that answer is
    // what gets signed.
    describe('a swap the node builds', () => {
      const nodeBuilds = (value, simulation = {result: {result: true}}) =>
        tronWeb.fullNode.request.mockImplementation(async (path, request) =>
          path === 'wallet/triggerconstantcontract'
            ? simulation
            : {
                transaction: {
                  txID: 'txid1',
                  raw_data: {
                    fee_limit: request.fee_limit,
                    contract: [
                      {
                        type: 'TriggerSmartContract',
                        parameter: {
                          value: {
                            owner_address:
                              '415a52e96bacdabb82fd05763e25335261b270efcb',
                            contract_address:
                              '41a614f803b6fd780986a42c78ec9c7f77e6ded13c',
                            data: `12aa3caf${'0'.repeat(64)}`,
                            ...value,
                          },
                        },
                      },
                    ],
                  },
                },
              },
        );

      it('signs it when it is the call that was checked', async () => {
        nodeBuilds({});
        await expect(swap(relaySwap())).resolves.toMatchObject({result: true});
        expect(tronWeb.trx.sign).toHaveBeenCalled();
      });

      // A failed swap burns up to its fee limit. The screen shows it as "Max
      // Fee", so it is what is signed.
      describe('the most it can burn', () => {
        const ran = energy_used => ({result: {result: true}, energy_used});
        const signedLimit = () =>
          tronWeb.trx.sign.mock.calls[0][0].raw_data.fee_limit;
        const maxFeeShown = async swapData => {
          tronWeb.trx.getAccountResources = jest.fn().mockResolvedValue({});
          const {maxFee} = await instance.getEstimateSwapFee({
            swapData: swapData ?? relaySwap(),
            fromAddress: WALLET,
            amount: '1',
          });
          return maxFee;
        };
        const signWith = maxNetworkFee =>
          instance.swap({
            swapData: relaySwap(),
            from: WALLET,
            amount: '1',
            privateKey: 'key',
            maxNetworkFee,
          });
        beforeEach(() => {
          tronWeb.fromSun = jest.fn(sun => String(Number(sun) / 1e6));
          TronWeb.toSun = jest.fn(trx => String(Number(trx) * 1e6));
        });
        afterEach(() => {
          delete TronWeb.toSun;
        });

        it('comes from the test run, on the screen and in the signature', async () => {
          // 200,000 energy x 420 sun = 84 TRX, times three.
          nodeBuilds({}, ran(200000));
          const shown = await maxFeeShown();
          expect(shown).toBe('252');
          await signWith(shown);
          expect(signedLimit()).toBe(252000000);
        });

        it('is never signed above the one on the screen', async () => {
          nodeBuilds({}, ran(210000));
          await signWith('252');
          expect(signedLimit()).toBe(252000000);
        });

        it('stops a swap that now needs more than that', async () => {
          nodeBuilds({}, ran(610000));
          await expect(signWith('252')).rejects.toMatchObject({
            userTitle: 'Network fee changed',
          });
          expect(tronWeb.trx.sign).not.toHaveBeenCalled();
        });

        it('is 1,000 TRX when the test run says nothing', async () => {
          nodeBuilds(
            {},
            {result: {result: true, message: 'aa'}, energy_used: 9},
          );
          await expect(maxFeeShown()).resolves.toBe('1000');
        });
      });

      it('refuses to sign a different transaction', async () => {
        nodeBuilds({data: `12aa3caf${'0'.repeat(63)}1`});
        await expect(swap(relaySwap())).rejects.toThrow(
          /The swap was stopped: .*not the swap that was checked/,
        );
        expect(tronWeb.trx.sign).not.toHaveBeenCalled();
      });

      // What the node's run of the call moves out of the wallet: Transfer
      // events in its logs (40-hex addresses) and the TRX the call sends.
      describe('what its run moves', () => {
        const WALLET_WORD = `${'0'.repeat(
          24,
        )}5a52e96bacdabb82fd05763e25335261b270efcb`;
        const OTHER_WORD = `${'0'.repeat(24)}${'7'.repeat(40)}`;
        // A token other than the swap contract (40 hex, as in the logs).
        const TOKEN = '6'.repeat(40);
        const transferOut = units => ({
          address: TOKEN,
          topics: [
            'ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',
            WALLET_WORD,
            OTHER_WORD,
          ],
          data: BigInt(units).toString(16).padStart(64, '0'),
        });
        const ran = logs => ({result: {result: true}, logs});

        it('signs a TRX swap that sends only the TRX shown', async () => {
          nodeBuilds({call_value: 1000000}, ran([]));
          await expect(
            swap(relaySwap({call_value: 1000000})),
          ).resolves.toMatchObject({result: true});
        });

        it('refuses a swap whose run sends a token too', async () => {
          nodeBuilds({call_value: 1000000}, ran([transferOut(5)]));
          await expect(swap(relaySwap({call_value: 1000000}))).rejects.toThrow(
            /The swap was stopped: it would also move a coin or token other than the one shown/,
          );
          expect(tronWeb.trx.sign).not.toHaveBeenCalled();
        });

        it('refuses a token swap whose run sends more than shown', async () => {
          nodeBuilds({}, ran([transferOut(1000001)]));
          await expect(
            instance.swap({
              swapData: relaySwap(),
              from: WALLET,
              amount: '1',
              contractAddress: `41${TOKEN}`,
              decimal: 6,
              privateKey: 'key',
            }),
          ).rejects.toThrow(/would move more than the amount shown/);
          expect(tronWeb.trx.sign).not.toHaveBeenCalled();
        });

        it('refuses a swap whose run cannot be read', async () => {
          const batch = {
            address: TOKEN,
            topics: [
              '4a39dc06d4c0dbc64b70af90fd698a233a518aa5d07e595d983b8c0526c8f7fb',
              OTHER_WORD,
              WALLET_WORD,
              OTHER_WORD,
            ],
            data: 'ff',
          };
          nodeBuilds({}, ran([batch]));
          await expect(swap(relaySwap())).rejects.toThrow(
            /The swap was stopped: the simulation of it could not be read/,
          );
          expect(tronWeb.trx.sign).not.toHaveBeenCalled();
        });
      });
    });

    it('refuses to price a swap that approves a token', async () => {
      const approve = `095ea7b3${'0'.repeat(128)}`;
      await expect(
        instance.getEstimateSwapFee({
          swapData: relaySwap({data: approve}),
          fromAddress: WALLET,
          amount: '1',
        }),
      ).rejects.toThrow(/The swap was stopped: it calls approve/);
    });
  });

  describe('approve', () => {
    // The swap waits for the approval to be in a block, like
    // EVMChain.approve. trx.getTransactionInfo reads the solidity node, which
    // answers only ~19 blocks (~57 s) later, after the 15 x 3 s polling window
    // has run out (DOKWALLET-WALLET-WEB-1E).
    beforeEach(() => {
      jest.useFakeTimers();
      tronWeb.trx.getTransactionInfo.mockResolvedValue({});
      tronWeb.transactionBuilder.triggerConstantContract = jest
        .fn()
        .mockResolvedValue(testRunOk());
    });
    afterEach(() => {
      jest.useRealTimers();
    });

    const approve = () =>
      instance.approve({
        spenderAddress: 'spender',
        contractAddress: 'usdtContract',
        amountInWei: '100',
        allowance: '0',
        from: 'from',
        privateKey: 'privateKey',
      });

    // Lets the whole 15 x 3 s receipt window elapse.
    const runPollingWindow = () => jest.advanceTimersByTimeAsync(15 * 3000);

    it('confirms from the full node as soon as the approval is in a block', async () => {
      tronWeb.trx.getUnconfirmedTransactionInfo = jest
        .fn()
        .mockResolvedValue({id: 'txid1', receipt: {result: 'SUCCESS'}});

      const result = approve();
      await runPollingWindow();

      await expect(result).resolves.toMatchObject({
        confirmTransaction: {result: true, txid: 'txid1'},
      });
    });

    it('fails when the approval reverted on-chain', async () => {
      tronWeb.trx.getUnconfirmedTransactionInfo = jest
        .fn()
        .mockResolvedValue({id: 'txid1', receipt: {result: 'OUT_OF_ENERGY'}});

      const result = approve();
      const settled = expect(result).rejects.toThrow(
        'Tron approve failed: OUT_OF_ENERGY',
      );
      await runPollingWindow();
      await settled;
    });

    it('sends nothing when the test run of the approval reverts', async () => {
      tronWeb.transactionBuilder.triggerConstantContract.mockResolvedValue(
        testRunFailed(),
      );
      await expect(approve()).rejects.toMatchObject(wouldFail);
      expect(tronWeb.trx.sign).not.toHaveBeenCalled();
      expect(tronWeb.trx.sendRawTransaction).not.toHaveBeenCalled();
    });
  });

  // The Send screen's token fee and the swap approval fee come from a test
  // run of the same call. A run that reverts gives no fee: the call would
  // fail and still cost one.
  describe('token and approval fee estimates', () => {
    beforeEach(() => {
      tronWeb.trx.getChainParameters = jest.fn().mockResolvedValue([
        {key: 'getTransactionFee', value: 1000},
        {key: 'getEnergyFee', value: 420},
        {key: 'getMemoFee', value: 1000000},
      ]);
      tronWeb.trx.getAccountResources = jest.fn().mockResolvedValue({});
      tronWeb.fromSun = jest.fn(sun => String(Number(sun) / 1e6));
      tronWeb.transactionBuilder.triggerConstantContract = jest
        .fn()
        .mockResolvedValue(testRunOk(1000));
    });

    const estimates = {
      token: () =>
        instance.getEstimateFeeForToken({
          fromAddress: 'from',
          toAddress: 'to',
          contractAddress: 'contractAddress',
          amount: '1',
          decimals: 6,
          privateKey: 'privateKey',
        }),
      approval: () =>
        instance.getEstimateFeForAllowanceApprove({
          from: 'from',
          contractAddress: 'contractAddress',
          spenderAddress: 'spender',
          amountInWei: '100',
          privateKey: 'privateKey',
        }),
    };

    it.each(Object.keys(estimates))(
      'gives the %s fee when the test run succeeds',
      async name => {
        await expect(estimates[name]()).resolves.toMatchObject({
          fee: expect.any(String),
        });
      },
    );

    it.each(Object.keys(estimates))(
      'gives no %s fee when the test run reverts',
      async name => {
        tronWeb.transactionBuilder.triggerConstantContract.mockResolvedValue(
          testRunFailed(),
        );
        await expect(estimates[name]()).rejects.toMatchObject(wouldFail);
        tronWeb.transactionBuilder.triggerConstantContract.mockRejectedValue(
          new Error('REVERT opcode executed'),
        );
        await expect(estimates[name]()).rejects.toMatchObject(wouldFail);
      },
    );

    it('gives no fee when no node answers, as before', async () => {
      tronWeb.transactionBuilder.triggerConstantContract.mockRejectedValue(
        noAnswer(),
      );
      await expect(estimates.token()).rejects.toThrow('Network Error');
    });
  });

  describe('getEstimateFee', () => {
    // Chain parameters in sun, as the node reports them.
    const chainParameters = [
      {key: 'getCreateAccountFee', value: 100000},
      {key: 'getCreateNewAccountFeeInSystemContract', value: 1000000},
      {key: 'getTransactionFee', value: 1000},
      {key: 'getEnergyFee', value: 210},
      {key: 'getMemoFee', value: 1000000},
    ];
    // Latest block: the sender holds 25 TRX and the recipient has never been
    // activated. The solidified state lags: it still shows 30 TRX (before the
    // last fee burn), so reading it would overstate what can be sent.
    const SENDER_SUN = 25000000;
    const STALE_SENDER_SUN = 30000000;

    beforeEach(() => {
      tronWeb.trx.getChainParameters = jest
        .fn()
        .mockResolvedValue(chainParameters);
      tronWeb.trx.getUnconfirmedAccount.mockImplementation(async address =>
        address === 'to' ? {} : {balance: SENDER_SUN, create_time: 1},
      );
      tronWeb.trx.getAccount.mockImplementation(async address =>
        address === 'to' ? {} : {balance: STALE_SENDER_SUN, create_time: 1},
      );
      tronWeb.trx.getAccountResources = jest
        .fn()
        .mockResolvedValue({freeNetLimit: 600, freeNetUsed: 0});
      TronWeb.fromSun = jest.fn(sun => String(Number(sun) / 1e6));
    });
    afterEach(() => {
      delete TronWeb.fromSun;
    });

    const knownReceiver = account => {
      tronWeb.trx.getUnconfirmedAccount.mockImplementation(async address => ({
        address: `41${address}`,
        balance: SENDER_SUN,
        ...account,
      }));
      tronWeb.transactionBuilder.sendTrx.mockResolvedValue({
        raw_data: {},
        raw_data_hex: 'ab'.repeat(100),
        txID: 'txid1',
      });
    };
    const estimate = memo =>
      instance.getEstimateFee({
        fromAddress: 'from',
        toAddress: 'to',
        amount: '10',
        privateKey: 'privateKey',
        memo,
      });

    it('charges activation and account creation for a new recipient', async () => {
      await expect(estimate()).resolves.toMatchObject({fee: '1.1'});
    });

    it('treats a recipient activated in the latest blocks as existing', async () => {
      // Activated a few blocks ago: the head knows it, the solidity node not
      // yet. With 600 free bandwidth the transfer itself costs nothing.
      knownReceiver({create_time: 1});
      await expect(estimate()).resolves.toMatchObject({fee: '0'});
    });

    // The account of a contract (an exchange's deposit address, for example)
    // has no create_time. It is there, so nothing is charged for it.
    it('treats a contract as an existing recipient', async () => {
      knownReceiver({type: 'Contract'});
      await expect(estimate()).resolves.toMatchObject({fee: '0'});
    });

    it('gives no fee while the recipient cannot be read', async () => {
      tronWeb.trx.getUnconfirmedAccount.mockRejectedValue(new Error('timeout'));
      await expect(estimate()).rejects.toThrow('timeout');
    });

    // Bandwidth from staking pays the 0.1 TRX part, the free one does not.
    it('charges less for a new recipient when staked bandwidth is there', async () => {
      tronWeb.trx.getAccountResources.mockResolvedValue({
        freeNetLimit: 600,
        NetLimit: 305,
      });
      await expect(estimate()).resolves.toMatchObject({fee: '1'});
      // The memo makes the payment longer than that.
      await expect(estimate('invoice 42')).resolves.toMatchObject({
        fee: '2.1',
      });
    });

    it('adds the memo fee for a new recipient too', async () => {
      // 1 TRX activation + 0.1 TRX account creation + 1 TRX memo.
      await expect(estimate('invoice 42')).resolves.toMatchObject({
        fee: '2.1',
      });
    });

    it("reports the sender's live liquid balance, so Max never uses a stale cached one", async () => {
      // DOKWALLET-WALLET-WEB-1J: a TRC20 send burned TRX for energy, the
      // cached TRX balance was read before that, and Max overshot.
      await expect(estimate()).resolves.toMatchObject({
        spendableBalance: '25',
      });
    });
  });

  // Read from the transfer events of a test run (Tron nodes run one call).
  describe('getTokenTransferFee', () => {
    const WALLET = 'TJCo98saj6WND61g1uuKwJ9GMWMT9WkJFo';
    const WALLET_HEX = '5a52e96bacdabb82fd05763e25335261b270efcb';
    const TOKEN = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
    const TOKEN_HEX = 'a614f803b6fd780986a42c78ec9c7f77e6ded13c';
    const TO = 'TWd4WrZ9wn84f5x1hZhL4DHvk738ns5jwb';
    const TO_HEX = 'e28b3cfd4e0e909077821478e9fcb86b84be786e';
    const COLLECTOR_HEX = '7'.repeat(40);
    const moved = (from, to, units, address = TOKEN_HEX) => ({
      address,
      topics: [
        'ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',
        from.padStart(64, '0'),
        to.padStart(64, '0'),
      ],
      data: BigInt(units).toString(16).padStart(64, '0'),
    });
    const read = (logs, extra) => {
      tronWeb.transactionBuilder.triggerConstantContract = jest
        .fn()
        .mockResolvedValue({result: {result: true}, logs});
      return instance.getTokenTransferFee({
        from: WALLET,
        to: TO,
        contractAddress: TOKEN,
        amount: '100',
        decimal: 6,
        ...extra,
      });
    };
    beforeEach(() => jest.spyOn(console, 'error').mockImplementation(() => {}));
    afterEach(() => console.error.mockRestore());

    it('gives what the token takes and what arrives', async () => {
      await expect(
        read([
          moved(WALLET_HEX, TO_HEX, 98000000),
          moved(WALLET_HEX, COLLECTOR_HEX, 2000000),
        ]),
      ).resolves.toEqual({tokenFee: '2', receiverGets: '98'});
      // Only what arrives has an event.
      await expect(
        read([moved(WALLET_HEX, TO_HEX, 98000000)]),
      ).resolves.toEqual({tokenFee: '2', receiverGets: '98'});
      // The fee is taken on top of the amount.
      await expect(
        read([
          moved(WALLET_HEX, TO_HEX, 100000000),
          moved(WALLET_HEX, COLLECTOR_HEX, 2000000),
        ]),
      ).resolves.toEqual({tokenFee: '2', receiverGets: '100'});
    });

    it('says nothing for a token without a fee', async () => {
      await expect(
        read([moved(WALLET_HEX, TO_HEX, 100000000)]),
      ).resolves.toBeNull();
    });

    it('says nothing when it is not clear', async () => {
      // No event, one of another token, and a node that gives no answer.
      await expect(read([])).resolves.toBeNull();
      await expect(
        read([moved(WALLET_HEX, TO_HEX, 98000000, '6'.repeat(40))]),
      ).resolves.toBeNull();
      await expect(read([], {decimal: undefined})).resolves.toBeNull();
      await expect(read([], {amount: '0'})).resolves.toBeNull();
      tronWeb.transactionBuilder.triggerConstantContract.mockRejectedValue(
        noAnswer(),
      );
      await expect(
        instance.getTokenTransferFee({
          from: WALLET,
          to: TO,
          contractAddress: TOKEN,
          amount: '100',
          decimal: 6,
        }),
      ).resolves.toBeNull();
    });
  });

  describe('waitForConfirmation', () => {
    // A transfer counts as done once it is in a block (~3 s), read from the
    // full node on web and mobile alike; the solidity node only answers ~19
    // blocks later and TronScan is no longer asked.
    const confirm = (retries = 5) =>
      instance.waitForConfirmation({
        transaction: {txid: 'txid1'},
        interval: 1,
        retries,
      });

    it('resolves once the transaction is in a block', async () => {
      tronWeb.trx.getTransactionInfo.mockResolvedValue({});
      tronWeb.trx.getUnconfirmedTransactionInfo
        .mockResolvedValueOnce({})
        .mockResolvedValue({id: 'txid1', blockNumber: 88313173});

      await expect(confirm()).resolves.toMatchObject({id: 'txid1'});
      expect(TronScan.getTransactionByHash).not.toHaveBeenCalled();
    });

    it('reports a contract call that failed as failed, with the reason', async () => {
      tronWeb.trx.getUnconfirmedTransactionInfo.mockResolvedValue({
        id: 'txid1',
        receipt: {result: 'OUT_OF_ENERGY'},
      });

      await expect(confirm()).resolves.toEqual({
        status: 'failed',
        err: 'OUT_OF_ENERGY',
      });
    });

    it('resolves pending when the transaction never shows up', async () => {
      tronWeb.trx.getUnconfirmedTransactionInfo.mockResolvedValue({});

      await expect(confirm(3)).resolves.toBe('pending');
    });

    it('resolves to null when the transaction has no id', async () => {
      await expect(
        instance.waitForConfirmation({
          transaction: {},
          interval: 1,
          retries: 1,
        }),
      ).resolves.toBeNull();
    });
  });
});

describe('simulateWalletConnectTransaction', () => {
  const OWNER = 'TJCo98saj6WND61g1uuKwJ9GMWMT9WkJFo';
  const USDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
  const ANSWER = {result: {result: true}, logs: [], energy_used: 1};
  const trigger = {
    visible: true,
    raw_data: {
      contract: [
        {
          type: 'TriggerSmartContract',
          parameter: {
            value: {
              owner_address: OWNER,
              contract_address: USDT,
              data: 'a9059cbb00',
              call_value: 5,
            },
          },
        },
      ],
    },
  };
  // fakeTronWeb spreads `overrides` last, so fullNode is patched afterwards.
  const tronAnswering = request => {
    const tron = fakeTronWeb();
    tron.fullNode.request = request;
    return tron;
  };
  const ofType = type => ({
    visible: true,
    raw_data: {contract: [{type, parameter: {value: {owner_address: OWNER}}}]},
  });

  beforeEach(() => {
    jest.clearAllMocks();
    getPremiumRPCUrl.mockReturnValue('');
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => jest.restoreAllMocks());

  it('runs a contract call with triggerconstantcontract', async () => {
    const tron = tronAnswering(jest.fn().mockResolvedValue(ANSWER));
    useTronWeb(tron);
    await expect(
      TronChain().simulateWalletConnectTransaction({transaction: trigger}),
    ).resolves.toEqual(ANSWER);
    expect(tron.fullNode.request).toHaveBeenCalledWith(
      'wallet/triggerconstantcontract',
      {
        owner_address: OWNER,
        contract_address: USDT,
        data: 'a9059cbb00',
        call_value: 5,
        visible: true,
      },
      'post',
    );
  });

  it('simulates a call with the TRC-10 tokens it carries', async () => {
    const request = jest.fn(async () => ({result: {result: true}}));
    useTronWeb(tronAnswering(request));
    const withToken = JSON.parse(JSON.stringify(trigger));
    Object.assign(withToken.raw_data.contract[0].parameter.value, {
      call_token_value: 500,
      token_id: 1002000,
    });
    await TronChain().simulateWalletConnectTransaction({
      transaction: withToken,
    });
    expect(request.mock.calls[0][1]).toMatchObject({
      call_token_value: 500,
      token_id: 1002000,
    });
  });

  it('needs no node for a TRX or TRC-10 send', async () => {
    const tron = fakeTronWeb();
    useTronWeb(tron);
    const chain = TronChain();
    await expect(
      chain.simulateWalletConnectTransaction({
        transaction: ofType('TransferContract'),
      }),
    ).resolves.toEqual({});
    await expect(
      chain.simulateWalletConnectTransaction({
        transaction: ofType('TransferAssetContract'),
      }),
    ).resolves.toEqual({});
    expect(tron.fullNode.request).not.toHaveBeenCalled();
  });

  it('answers null for other transaction types', async () => {
    useTronWeb(fakeTronWeb());
    await expect(
      TronChain().simulateWalletConnectTransaction({
        transaction: ofType('FreezeBalanceV2Contract'),
      }),
    ).resolves.toBeNull();
  });

  it('treats an answer without a result as a node failure and moves on', async () => {
    getPremiumRPCUrl.mockReturnValue('http://premium.test');
    const bad = tronAnswering(jest.fn().mockResolvedValue({Error: 'busy'}));
    const good = tronAnswering(jest.fn().mockResolvedValue(ANSWER));
    TronWeb.mockImplementationOnce(() => bad).mockImplementationOnce(
      () => good,
    );
    await expect(
      TronChain().simulateWalletConnectTransaction({transaction: trigger}),
    ).resolves.toEqual(ANSWER);
  });

  it('throws when every node fails', async () => {
    useTronWeb(tronAnswering(jest.fn().mockRejectedValue(new Error('down'))));
    await expect(
      TronChain().simulateWalletConnectTransaction({transaction: trigger}),
    ).rejects.toThrow('down');
  });
});

// ERC-165 supportsInterface(ERC-721): an approval amount is offered for
// editing only for a contract that is not an NFT. A revert means "not one";
// when no node answers the contract counts as one.
describe('isNftContract', () => {
  const USDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
  const word = bit => `${'0'.repeat(63)}${bit}`;
  const answering = request => {
    const tron = fakeTronWeb();
    tron.fullNode.request = request;
    return tron;
  };

  beforeEach(() => {
    jest.clearAllMocks();
    getPremiumRPCUrl.mockReturnValue('');
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => jest.restoreAllMocks());

  it('asks supportsInterface(0x80ac58cd) and reads true as an NFT', async () => {
    const tron = answering(
      jest.fn(async () => ({
        result: {result: true},
        constant_result: [word(1)],
      })),
    );
    useTronWeb(tron);
    await expect(
      TronChain().isNftContract({contractAddress: USDT}),
    ).resolves.toBe(true);
    expect(tron.fullNode.request).toHaveBeenCalledWith(
      'wallet/triggerconstantcontract',
      {
        owner_address: USDT,
        contract_address: USDT,
        data: `01ffc9a780ac58cd${'0'.repeat(56)}`,
        visible: true,
      },
      'post',
    );
  });

  it.each([
    ['false', {result: {result: true}, constant_result: [word(0)]}],
    [
      'a revert',
      {
        result: {result: true},
        constant_result: [''],
        transaction: {ret: [{ret: 'REVERT'}]},
      },
    ],
  ])('is not an NFT for %s', async (_, answer) => {
    useTronWeb(answering(jest.fn(async () => answer)));
    await expect(
      TronChain().isNftContract({contractAddress: USDT}),
    ).resolves.toBe(false);
  });

  it('counts the contract as an NFT when no node answers', async () => {
    useTronWeb(
      answering(
        jest.fn(async () => ({
          result: {code: 'CONTRACT_VALIDATE_ERROR', message: 'no contract'},
        })),
      ),
    );
    await expect(
      TronChain().isNftContract({contractAddress: USDT}),
    ).resolves.toBe(true);
  });
  // The exact fee of a WalletConnect transaction and whether it can be paid
  // (helper/tronNetworkFee has the rules; this reads the numbers).
  describe('estimateWalletConnectFee', () => {
    const OWNER = '41aaaa';
    const CREATOR = '41cccc';
    const chainParameters = [
      {key: 'getEnergyFee', value: 100},
      {key: 'getTransactionFee', value: 1000},
      {key: 'getCreateAccountFee', value: 100000},
      {key: 'getCreateNewAccountFeeInSystemContract', value: 1000000},
      {key: 'getMemoFee', value: 1000000},
    ];
    const approve = {
      visible: false,
      raw_data_hex: 'ab'.repeat(211),
      raw_data: {
        fee_limit: 150000000,
        contract: [
          {
            type: 'TriggerSmartContract',
            parameter: {
              value: {
                owner_address: OWNER,
                contract_address: '41usdt',
                data: '095ea7b3',
              },
            },
          },
        ],
      },
    };
    const useChain = ({
      balance = 7183500,
      creatorEnergy = 0,
      accounts = {},
    } = {}) => {
      const requests = [];
      const instanceWeb = fakeTronWeb({
        trx: {
          getChainParameters: jest.fn().mockResolvedValue(chainParameters),
          getAccountResources: jest.fn(async address =>
            address === CREATOR
              ? {EnergyLimit: creatorEnergy}
              : {freeNetLimit: 600, freeNetUsed: 0},
          ),
          getUnconfirmedAccount: jest.fn(async address =>
            address === OWNER ? {balance} : accounts[address] || {},
          ),
        },
        fullNode: {
          instance: {defaults: {}},
          request: jest.fn(async (path, body) => {
            requests.push({path, body});
            if (path === 'wallet/triggerconstantcontract') {
              return {result: {result: true}, energy_used: 99764};
            }
            if (path === 'wallet/getcontract') {
              return {
                consume_user_resource_percent: 30,
                origin_energy_limit: 10000000,
                origin_address: CREATOR,
              };
            }
            return {};
          }),
        },
        address: {toHex: jest.fn(address => String(address))},
      });
      useTronWeb(instanceWeb);
      return {chain: TronChain(), requests};
    };

    it('works out the approve that burned the balance, and refuses it', async () => {
      const {chain, requests} = useChain();
      const fee = await chain.estimateWalletConnectFee({transaction: approve});
      expect(fee).toMatchObject({
        type: 'TriggerSmartContract',
        feeSun: 9976400,
        balanceSun: 7183500,
        problem: 'balance',
        energy: {needed: 99764, byContract: 0, burned: 99764},
        bandwidth: {bytes: 345, burnedSun: 0},
      });
      expect(requests.map(request => request.path)).toEqual(
        expect.arrayContaining([
          'wallet/triggerconstantcontract',
          'wallet/getcontract',
        ]),
      );
    });

    it('adds what the chain takes for a memo, outside the fee limit', async () => {
      const {chain} = useChain({balance: 20000000});
      const withMemo = {
        ...approve,
        raw_data: {...approve.raw_data, data: '68656c6c6f'},
      };
      const plain = await chain.estimateWalletConnectFee({
        transaction: approve,
      });
      const fee = await chain.estimateWalletConnectFee({transaction: withMemo});
      expect(plain.memoSun).toBe(0);
      expect(fee.memoSun).toBe(1000000);
      expect(fee.feeSun).toBe(plain.feeSun + 1000000);
      expect(fee.totalSun).toBe(plain.totalSun + 1000000);
      expect(fee.problem).toBeNull();
    });

    it('lets the contract creator pay its share from its energy', async () => {
      const {chain} = useChain({balance: 20000000, creatorEnergy: 1000000});
      const fee = await chain.estimateWalletConnectFee({transaction: approve});
      expect(fee.energy.byContract).toBe(69834);
      expect(fee.feeSun).toBe(2993000);
      expect(fee.problem).toBeNull();
    });

    it('charges a TRX send to an address not on chain the new-account fees', async () => {
      const {chain} = useChain({balance: 1500000});
      const fee = await chain.estimateWalletConnectFee({
        transaction: {
          raw_data_hex: 'ab'.repeat(136),
          raw_data: {
            contract: [
              {
                type: 'TransferContract',
                parameter: {
                  value: {
                    owner_address: OWNER,
                    to_address: '41new',
                    amount: 500000,
                  },
                },
              },
            ],
          },
        },
      });
      expect(fee).toMatchObject({
        activationSun: 1100000,
        totalSun: 1600000,
        problem: 'balance',
      });
    });

    it('treats a contract account as on chain, though the node gives it no create time', async () => {
      const {chain} = useChain({
        balance: 1500000,
        accounts: {'41contract': {address: '41contract', type: 'Contract'}},
      });
      const fee = await chain.estimateWalletConnectFee({
        transaction: {
          raw_data_hex: 'ab'.repeat(136),
          raw_data: {
            contract: [
              {
                type: 'TransferContract',
                parameter: {
                  value: {
                    owner_address: OWNER,
                    to_address: '41contract',
                    amount: 500000,
                  },
                },
              },
            ],
          },
        },
      });
      expect(fee).toMatchObject({activationSun: 0, feeSun: 0, problem: null});
    });

    it('gives null for a transaction it cannot price', async () => {
      const {chain} = useChain();
      await expect(
        chain.estimateWalletConnectFee({
          transaction: {
            raw_data_hex: 'abab',
            raw_data: {
              contract: [{type: 'VoteWitnessContract', parameter: {value: {}}}],
            },
          },
        }),
      ).resolves.toBeNull();
      await expect(
        chain.estimateWalletConnectFee({
          transaction: {raw_data: approve.raw_data},
        }),
      ).resolves.toBeNull();
    });
  });
});
