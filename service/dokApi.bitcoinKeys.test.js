/**
 * The Bitcoin backend requests never carry private keys: they are stripped
 * before sending and, for transaction details, put back on the response by
 * outpoint so signing still finds them.
 *
 * Node config (see the Solana suites); run from the app root.
 */
import {DokApi} from 'dok-wallet-blockchain-networks/config/dokApi';
import {
  fetchBitcoinBalances,
  fetchBitcoinTransactionDetails,
  fetchBitcoinUTXO,
} from 'dok-wallet-blockchain-networks/service/dokApi';

jest.mock('dok-wallet-blockchain-networks/config/dokApi', () => ({
  DokApi: {post: jest.fn()},
}));
jest.mock('uuid', () => ({v4: () => 'uuid'}));
jest.mock('dok-wallet-blockchain-networks/config/config', () => ({
  IS_SANDBOX: false,
  isWeb: false,
}));
jest.mock('utils/common', () => ({generateSHA256ForCoins: jest.fn()}));
jest.mock('utils/localStorageData', () => ({
  getAIDFromLocalStorage: jest.fn(),
}));
jest.mock('dok-wallet-blockchain-networks/helper', () => ({
  isEVMChain: jest.fn(),
}));

const KEY_A = 'test-key-a';
const KEY_B = 'test-key-b';
const bodyOf = () => DokApi.post.mock.calls.at(-1)[1];
const hasKey = body => JSON.stringify(body).includes('privateKey');

beforeEach(() => DokApi.post.mockReset());

describe('Bitcoin backend requests', () => {
  it('sends no private key when fetching balances', async () => {
    DokApi.post.mockResolvedValue({status: 200, data: {data: {}}});
    await fetchBitcoinBalances({
      derive_addresses: [{address: 'bc1qa', privateKey: KEY_A}],
    });
    expect(hasKey(bodyOf())).toBe(false);
  });

  it('sends no private key when fetching UTXOs', async () => {
    DokApi.post.mockResolvedValue({status: 200, data: {data: []}});
    const payload = {
      derive_addresses: [
        {address: 'bc1qa', derivePath: "m/84'/0'/0'/0/0", privateKey: KEY_A},
        {address: 'bc1qb', derivePath: "m/84'/0'/0'/0/1", privateKey: KEY_B},
      ],
    };
    await fetchBitcoinUTXO(payload);
    const body = bodyOf();
    expect(hasKey(body)).toBe(false);
    expect(body.type).toBe('get_bitcoin_utxos');
    expect(body.derive_addresses.map(item => item.address)).toEqual([
      'bc1qa',
      'bc1qb',
    ]);
    // The caller's list keeps its keys: buildUTXO reads them back from it.
    expect(payload.derive_addresses[0].privateKey).toBe(KEY_A);
  });

  it('sends no private key for transaction details and re-attaches them by outpoint', async () => {
    const txid = 'aa'.repeat(32);
    DokApi.post.mockResolvedValue({
      status: 200,
      data: {
        data: [
          {txid, vout: 1, value: 2000, scriptpubkey: '0014', derivePath: 'p1'},
          {txid, vout: 0, value: 1000, scriptpubkey: '0014', derivePath: 'p0'},
          {txid: 'bb'.repeat(32), vout: 0, value: 5, txhash: '02'},
        ],
      },
    });
    const resp = await fetchBitcoinTransactionDetails({
      transaction_data: [
        {
          txid,
          vout: 0,
          fromAddress: 'bc1qa',
          derivePath: 'p0',
          privateKey: KEY_A,
        },
        {
          txid,
          vout: 1,
          fromAddress: 'bc1qb',
          derivePath: 'p1',
          privateKey: KEY_B,
        },
      ],
    });
    const body = bodyOf();
    expect(hasKey(body)).toBe(false);
    expect(body.transaction_data[0]).toEqual({
      txid,
      vout: 0,
      fromAddress: 'bc1qa',
    });
    expect(resp.data[0].privateKey).toBe(KEY_B);
    expect(resp.data[1].privateKey).toBe(KEY_A);
    expect(resp.data.map(row => row.derivePath)).toEqual([
      'p1',
      'p0',
      undefined,
    ]);
    expect('privateKey' in resp.data[2]).toBe(false);
  });

  it('keeps an empty key distinct from a missing one', async () => {
    const txid = 'cc'.repeat(32);
    DokApi.post.mockResolvedValue({
      status: 200,
      data: {data: [{txid, vout: 0, value: 1}]},
    });
    const resp = await fetchBitcoinTransactionDetails({
      transaction_data: [{txid, vout: 0, privateKey: ''}],
    });
    expect(hasKey(bodyOf())).toBe(false);
    expect(resp.data[0].privateKey).toBe('');
  });
});
