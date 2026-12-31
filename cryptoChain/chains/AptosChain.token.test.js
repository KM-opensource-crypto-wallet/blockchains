/**
 * AptosChain with the real library and a faked node: both kinds of tokens can
 * be sent (a coin type, and a fungible asset named by its address only), a
 * token with other decimals than the wallet shows is refused, and the fee is
 * worked out also for an account that holds less than the library's own gas
 * limit.
 *
 * Runner: node-env jest config (same as SolanaChain.signAllTransactions).
 */
import {Buffer} from 'buffer';
import {Deserializer, SignedTransaction} from '@aptos-labs/ts-sdk';
import {AptosChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/AptosChain';
import {refuseZeroReceiver} from 'dok-wallet-blockchain-networks/helper/zeroAddress';
import {fetchRequest} from 'dok-wallet-blockchain-networks/helper';

let mockRequests;
let mockSubmitted;
let mockSimulation;
jest.mock('@aptos-labs/aptos-client', () => {
  const answer = async request => {
    mockRequests.push(request);
    const {pathname} = new URL(request.url);
    const data = pathname.endsWith('/transactions/simulate')
      ? [
          {
            success: true,
            vm_status: 'Executed successfully',
            gas_used: '12',
            gas_unit_price: '100',
            ...mockSimulation,
          },
        ]
      : pathname.endsWith('/transactions')
      ? {hash: '0xhash'}
      : pathname.endsWith('/module/aptos_account')
      ? {
          abi: {
            exposed_functions: [
              {
                name: 'transfer',
                is_entry: true,
                generic_type_params: [],
                params: ['&signer', 'address', 'u64'],
              },
            ],
          },
        }
      : pathname.endsWith('/estimate_gas_price')
      ? {gas_estimate: 100}
      : {chain_id: 1, sequence_number: '3', authentication_key: '0x0'};
    if (pathname.endsWith('/transactions')) {
      mockSubmitted = request.body;
    }
    return {
      status: 200,
      statusText: 'OK',
      data,
      headers: {},
      config: {},
      request: {},
    };
  };
  return {__esModule: true, default: answer, bcsRequest: answer};
});
jest.mock('dok-wallet-blockchain-networks/helper', () => {
  const BigNumber = jest.requireActual('bignumber.js');
  return {
    convertToSmallAmount: (amount, decimals) =>
      new BigNumber(amount).shiftedBy(Number(decimals)).toFixed(0),
    fetchRequest: jest.fn(),
    getExplorerTxUrl: jest.fn(),
    parseBalance: (amount, decimals) =>
      new BigNumber(amount).shiftedBy(-decimals).toFixed(),
    validateNumber: value => Number(value) || null,
  };
});
jest.mock('dok-wallet-blockchain-networks/config/config', () => ({
  IS_SANDBOX: false,
}));
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getRPCUrl: jest.fn(() => 'https://aptos.test'),
}));

const FROM = `0x${'a1'.repeat(32)}`;
const TO = `0x${'b2'.repeat(32)}`;
const ASSET = `0x${'c3'.repeat(32)}`;
const COIN = `0x${'d4'.repeat(32)}::asset::USDC`;
const privateKey = `0x${'07'.repeat(32)}`;

// What the node knows: account → resource type → decimals.
let resources;
const node = path => {
  const [, account, type] = /accounts\/([^/]+)\/resource\/(.+)$/.exec(path);
  const decimals = resources[account]?.[decodeURIComponent(type)];
  if (decimals === undefined) {
    throw Object.assign(new Error('Not found'), {response: {status: 404}});
  }
  return {type, data: {decimals}};
};

const payment = {amount: '1.5', privateKey};
const estimate = (contractAddress, decimals = 6) =>
  AptosChain().getEstimateFeeForToken({
    ...payment,
    fromAddress: FROM,
    toAddress: TO,
    contractAddress,
    decimals,
  });
const sendToken = (contractAddress, decimal = 6) =>
  AptosChain().sendToken({
    ...payment,
    from: FROM,
    to: TO,
    contractAddress,
    decimal,
    gasFee: 100,
    estimateGas: 12,
  });
const signedCall = () => {
  const {payload, max_gas_amount} = SignedTransaction.deserialize(
    new Deserializer(new Uint8Array(mockSubmitted)),
  ).raw_txn;
  const {entryFunction} = payload;
  return {
    name: `${entryFunction.module_name.name.identifier}::${entryFunction.function_name.identifier}`,
    types: entryFunction.type_args.map(String),
    args: entryFunction.args.map(arg => Buffer.from(arg.bcsToBytes())),
    maxGas: Number(max_gas_amount),
  };
};
const bytes = address => Buffer.from(address.slice(2), 'hex');
const u64 = value => {
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64LE(value);
  return buffer;
};

describe('AptosChain tokens', () => {
  beforeEach(() => {
    mockRequests = [];
    mockSubmitted = undefined;
    mockSimulation = undefined;
    resources = {
      [ASSET]: {'0x1::fungible_asset::Metadata': 6},
      [COIN.split('::')[0]]: {[`0x1::coin::CoinInfo<${COIN}>`]: 6},
    };
    fetchRequest.mockImplementation(async url => node(url));
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => console.error.mockRestore());

  it.each([
    ['named by its address only', ASSET],
    ['saved like a coin, with a made-up name', `${ASSET}::usdc::USDC`],
  ])('sends a fungible asset %s', async (_, contractAddress) => {
    expect(await estimate(contractAddress)).toMatchObject({fee: '0.000012'});
    expect(await sendToken(contractAddress)).toBe('0xhash');
    expect(signedCall()).toEqual({
      name: 'primary_fungible_store::transfer',
      types: ['0x1::fungible_asset::Metadata'],
      args: [bytes(ASSET), bytes(TO), u64(1500000n)],
      maxGas: 12,
    });
  });

  it('sends a coin by its type, as before', async () => {
    expect(await estimate(COIN)).toMatchObject({fee: '0.000012'});
    expect(await sendToken(COIN)).toBe('0xhash');
    expect(signedCall()).toEqual({
      name: 'aptos_account::transfer_coins',
      types: [COIN],
      args: [bytes(TO), u64(1500000n)],
      maxGas: 12,
    });
  });

  it.each([ASSET, COIN])(
    'sends nothing when %s has other decimals on the network',
    async contractAddress => {
      const refusal = {
        userTitle: 'Transaction not sent',
        message: expect.stringMatching(/different decimals/),
      };
      await expect(estimate(contractAddress, 8)).rejects.toMatchObject(refusal);
      await expect(sendToken(contractAddress, 8)).rejects.toMatchObject(
        refusal,
      );
      resources = {};
      await expect(sendToken(contractAddress)).rejects.toMatchObject(refusal);
      expect(mockSubmitted).toBeUndefined();
    },
  );

  it('asks for a test run with the gas the account can pay for', async () => {
    await AptosChain().getEstimateFee({
      ...payment,
      fromAddress: FROM,
      toAddress: TO,
    });
    const {params} = mockRequests.find(({url}) => url.endsWith('/simulate'));
    expect(params).toMatchObject({estimate_max_gas_amount: true});
  });

  // The page of the payment, opened from the message after sending.
  it.each([
    [
      'a fungible asset',
      {
        function: '0x1::primary_fungible_store::transfer',
        type_arguments: ['0x1::fungible_asset::Metadata'],
        arguments: [{inner: ASSET}, TO, '1500000'],
      },
    ],
    [
      'a coin',
      {
        function: '0x1::aptos_account::transfer_coins',
        type_arguments: [COIN],
        arguments: [TO, '1500000'],
      },
    ],
  ])('reads amount and receiver of %s', async (_, payload) => {
    fetchRequest.mockImplementation(async url =>
      url.includes('/by_hash/')
        ? {type: 'user_transaction', success: true, sender: FROM, payload}
        : {},
    );
    const {data} = await AptosChain().getTransaction({txHash: '0xhash'});
    expect(data).toMatchObject({amount: '1500000', from: FROM, to: TO});
  });

  // The library's own limit takes 0.2 APT, which the account may not have.
  it('sends what a site asks for with a gas limit near what it needs', async () => {
    const request = {
      function: '0x1::aptos_account::transfer',
      typeArguments: [],
      functionArguments: [TO, '1'],
    };
    const send = () =>
      AptosChain().sendRawTransaction({signTypeData: request, privateKey});
    await send();
    expect(signedCall().maxGas).toBe(24);
    // Without a good test run the library's limit stays.
    mockSimulation = {success: false, vm_status: 'ABORTED 0x203ed'};
    await send();
    expect(signedCall().maxGas).toBe(200000);
  });

  describe('estimateWalletConnectFee', () => {
    const request = {
      function: '0x1::aptos_account::transfer',
      typeArguments: [],
      functionArguments: [TO, '1'],
    };
    const feeOf = signTypeData =>
      AptosChain().estimateWalletConnectFee({
        method: 'aptos_signAndSubmitTransaction',
        signTypeData,
        account: FROM,
      });

    it('gives what the test run used', async () => {
      await expect(feeOf(request)).resolves.toEqual({feeUnits: '1200'});
      // Asked for this account, without its key.
      const simulation = mockRequests.find(({url}) =>
        url.includes('/transactions/simulate'),
      );
      const {raw_txn} = SignedTransaction.deserialize(
        new Deserializer(new Uint8Array(simulation.body)),
      );
      expect(raw_txn.sender.toString()).toBe(FROM);
      expect(mockSubmitted).toBeUndefined();
    });

    it('gives none when the test run fails, or for a call that is refused', async () => {
      mockSimulation = {success: false, vm_status: 'ABORTED 0x203ed'};
      await expect(feeOf(request)).resolves.toBeNull();
      mockSimulation = {};
      mockRequests = [];
      await expect(
        feeOf({
          function: '0x1::account::rotate_authentication_key_call',
          arguments: [`0x${'cd'.repeat(32)}`],
        }),
      ).resolves.toBeNull();
      expect(mockRequests).toEqual([]);
    });
  });

  it('shows the balance of both kinds', async () => {
    const balances = {[COIN]: 48, [ASSET]: 7};
    fetchRequest.mockImplementation(
      async url => balances[url.split('/balance/')[1]] ?? 0,
    );
    const balance = contractAddress =>
      AptosChain().getTokenBalance({address: FROM, contractAddress});
    expect(await balance(COIN)).toBe('48');
    expect(await balance(ASSET)).toBe('7');
    expect(await balance(`${ASSET}::usdc::USDC`)).toBe('7');
  });
});

it('takes only a number for a balance', async () => {
  const read = () => AptosChain().getBalance({address: FROM});
  fetchRequest.mockResolvedValue(0);
  await expect(read()).resolves.toBe('0');
  for (const answer of ['<html></html>', {error: 'busy'}, null]) {
    fetchRequest.mockResolvedValue(answer);
    await expect(read()).rejects.toThrow('could not be read');
  }
});

// See zeroAddress.test.js: nobody has the key of the address of zeros.
it('refuses the address of zeros as a receiver, and no other', () => {
  const isValid = address => AptosChain().isValidAddress({address});
  expect(isValid('0x0')).toBe(false);
  expect(isValid(`0x${'0'.repeat(64)}`)).toBe(false);
  expect(isValid(`0x${'a1b2c3d4'.repeat(8)}`)).toBe(true);
  expect(isValid('hello')).toBe(false);
  expect(isValid(undefined)).toBe(false);
  const refuse = to => () => refuseZeroReceiver({chain: AptosChain(), to});
  ['0x0', '0x00', `0x${'0'.repeat(64)}`].forEach(to =>
    expect(refuse(to)).toThrow(/address of zeros/),
  );
  [`0x${'a1b2c3d4'.repeat(8)}`, '0x10', 'hello', undefined].forEach(to =>
    expect(refuse(to)).not.toThrow(),
  );
});
