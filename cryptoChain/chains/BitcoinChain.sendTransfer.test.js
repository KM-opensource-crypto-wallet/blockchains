/*
 * bip122 sendTransfer (WalletConnect): what the signed transaction really
 * pays. Real keys and signatures; only the network calls are stubbed.
 */
import ECPairFactory from 'ecpair';
import ecc from '@bitcoinerlab/secp256k1';
import * as bitcoin from 'bitcoinjs-lib';
import {BitcoinChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/BitcoinChain';
import {
  broadcastBitcoinTransaction,
  fetchBitcoinBalances,
  fetchBitcoinFeeRate,
  fetchBitcoinRawTransaction,
  fetchBitcoinTransactionDetails,
  fetchBitcoinUTXO,
} from 'dok-wallet-blockchain-networks/service/bitcoinDataSource';
import {hideAmounts} from 'dok-wallet-blockchain-networks/helper/hideAmounts';
import {buildAddressByChain} from 'dok-wallet-blockchain-networks/service/bitcoinHdAddress';

jest.mock('dok-wallet-blockchain-networks/config/config', () => ({
  IS_SANDBOX: true,
  config: {
    get BITCOIN_NETWORK_STRING() {
      return require('bitcoinjs-lib').networks.testnet;
    },
  },
}));

// The real ones, without the rest of helper/index (it loads every chain).
jest.mock('dok-wallet-blockchain-networks/helper', () => {
  const BigNumber = require('bignumber.js');
  return {
    convertToSmallAmount: (amount, decimals) =>
      BigInt(new BigNumber(amount).shiftedBy(decimals).toFixed(0)),
    parseBalance: (amount, decimals) =>
      new BigNumber(amount).shiftedBy(-decimals).toFixed(),
    validateNumber: value => (Number(value) > 0 ? Number(value) : null),
    getExplorerTxUrl: () => '',
  };
});

jest.mock('dok-wallet-blockchain-networks/service/bitcoinDataSource', () => ({
  isAddressUsageScanAvailable: jest.fn(() => false),
  fetchBitcoinAddressUsage: jest.fn(),
  fetchBitcoinBalances: jest.fn(),
  fetchBitcoinTransactionDetails: jest.fn(),
  fetchBitcoinUTXO: jest.fn(),
  fetchBitcoinTransactions: jest.fn(),
  fetchBitcoinTransaction: jest.fn(),
  fetchBitcoinRawTransaction: jest.fn(async () => undefined),
  broadcastBitcoinTransaction: jest.fn(),
  fetchBitcoinFeeRate: jest.fn(),
}));

const network = bitcoin.networks.testnet;
const ECPair = ECPairFactory(ecc);
bitcoin.initEccLib(ecc);

const keyOf = byte =>
  // eslint-disable-next-line no-undef
  ECPair.fromPrivateKey(Buffer.alloc(32, byte), {network});
const addressOf = (key, chain_name = 'bitcoin') =>
  buildAddressByChain(chain_name, key.publicKey, network);

const walletKey = keyOf(1);
const walletAddress = addressOf(walletKey);
const recipient = addressOf(keyOf(9));
const CHAIN_NAMES = [
  'bitcoin',
  'bitcoin_segwit',
  'bitcoin_legacy',
  'bitcoin_taproot',
];

// Coins on the stubbed network: {address: [sats, …]}. Each one is an output
// of its own previous transaction, so a legacy input gets a real one.
const prevTxs = new Map();
const setCoins = coinsByAddress => {
  prevTxs.clear();
  const utxos = [];
  let seed = 10;
  Object.entries(coinsByAddress).forEach(([address, values]) => {
    values.forEach(value => {
      const tx = new bitcoin.Transaction();
      seed += 1;
      // eslint-disable-next-line no-undef
      tx.addInput(Buffer.alloc(32, seed), 0);
      tx.addOutput(bitcoin.address.toOutputScript(address, network), value);
      prevTxs.set(tx.getId(), tx);
      utxos.push({transaction_hash: tx.getId(), index: 0, value, address});
    });
  });
  fetchBitcoinUTXO.mockImplementation(async ({derive_addresses}) => ({
    data: utxos.filter(utxo =>
      derive_addresses.some(item => item.address === utxo.address),
    ),
  }));
  fetchBitcoinBalances.mockImplementation(async ({derive_addresses}) => {
    const deriveAddresses = derive_addresses.map(item => ({
      address: item.address,
      balance: utxos
        .filter(utxo => utxo.address === item.address)
        .reduce((sum, utxo) => sum + utxo.value, 0),
    }));
    return {
      data: {
        deriveAddresses,
        totalBalance: deriveAddresses.reduce((s, i) => s + i.balance, 0),
      },
    };
  });
  fetchBitcoinTransactionDetails.mockImplementation(
    async ({transaction_data}) => ({
      data: transaction_data.map(item => {
        const tx = prevTxs.get(item.txid);
        const out = tx.outs[item.vout];
        const isLegacy = out.script.length === 25 && out.script[0] === 0x76;
        return {
          ...item,
          value: out.value,
          ...(isLegacy
            ? {txhash: tx.toHex()}
            : {scriptpubkey: out.script.toString('hex')}),
        };
      }),
    }),
  );
};

const sentTx = () => {
  expect(broadcastBitcoinTransaction).toHaveBeenCalledTimes(1);
  return bitcoin.Transaction.fromHex(
    broadcastBitcoinTransaction.mock.calls[0][0].txHex,
  );
};
const outputsOf = tx =>
  tx.outs.map(out => {
    try {
      return [bitcoin.address.fromOutputScript(out.script, network), out.value];
    } catch (e) {
      return [out.script.toString('hex'), out.value];
    }
  });

const sendTransfer = (params, extra = {}) =>
  BitcoinChain().sendRawTransaction({
    signTypeData: params,
    privateKey: walletKey.toWIF(),
    chain_name: 'bitcoin',
    ...extra,
  });

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  broadcastBitcoinTransaction.mockResolvedValue('txid-1');
  fetchBitcoinFeeRate.mockResolvedValue(10);
  fetchBitcoinRawTransaction.mockResolvedValue(undefined);
});
afterEach(() => {
  console.error.mockRestore();
});

describe('sendTransfer (bip122 WalletConnect)', () => {
  it('puts the memo the site sent into the transaction', async () => {
    setCoins({[walletAddress]: [100000]});
    const memo = '3d3a455448';
    await expect(
      sendTransfer({recipientAddress: recipient, amount: '20000', memo}),
    ).resolves.toEqual({txid: 'txid-1'});

    const outputs = outputsOf(sentTx());
    expect(outputs[0]).toEqual([recipient, 20000]);
    // OP_RETURN (6a), a push of 5 bytes, the memo.
    expect(outputs).toContainEqual([`6a05${memo}`, 0]);
  });

  describe('with the wallet’s other addresses', () => {
    const second = keyOf(2);
    const change = keyOf(3);
    const accountOf = (chain_name, keys = [walletKey, second, change]) => ({
      addresses: keys.map((key, index) => ({
        address: addressOf(key, chain_name),
        derivePath: `m/84'/1'/0'/${index === 2 ? 1 : 0}/${index}`,
        balance: '1',
        privateKey: key.toWIF(),
      })),
    });
    const spentFrom = tx =>
      tx.ins.map(input => {
        // eslint-disable-next-line no-undef
        const id = Buffer.from(input.hash).reverse().toString('hex');
        return bitcoin.address.fromOutputScript(
          prevTxs.get(id).outs[input.index].script,
          network,
        );
      });
    const feeOf = tx =>
      tx.ins.reduce((sum, input) => {
        // eslint-disable-next-line no-undef
        const id = Buffer.from(input.hash).reverse().toString('hex');
        return sum + prevTxs.get(id).outs[input.index].value;
      }, 0) - tx.outs.reduce((sum, out) => sum + out.value, 0);

    it.each(CHAIN_NAMES)(
      'spends both when one is not enough, change back to the connected one (%s)',
      async chain_name => {
        const own = [walletKey, second, change].map(key =>
          addressOf(key, chain_name),
        );
        setCoins({[own[0]]: [30000], [own[1]]: [50000], [own[2]]: [90000]});
        await sendTransfer(
          {recipientAddress: recipient, amount: '60000'},
          {chain_name, bitcoinAccount: accountOf(chain_name)},
        );
        const tx = sentTx();
        expect(new Set(spentFrom(tx))).toEqual(new Set([own[0], own[1]]));
        expect(outputsOf(tx)).toEqual([
          [recipient, 60000],
          [own[0], 80000 - 60000 - feeOf(tx)],
        ]);
        // 10 sat/vB, 1.65 times that as on the Send screen.
        expect(feeOf(tx) / tx.virtualSize()).toBeGreaterThanOrEqual(17);
        expect(feeOf(tx) / tx.virtualSize()).toBeLessThan(17.5);
      },
    );

    it('leaves the others alone when the connected one is enough', async () => {
      setCoins({
        [walletAddress]: [100000],
        [addressOf(second)]: [100000],
      });
      await sendTransfer(
        {recipientAddress: recipient, amount: '60000'},
        {bitcoinAccount: accountOf('bitcoin')},
      );
      expect(spentFrom(sentTx())).toEqual([walletAddress]);
    });

    it('pays from another address when the connected one is empty', async () => {
      setCoins({[addressOf(second)]: [100000]});
      await sendTransfer(
        {recipientAddress: recipient, amount: '60000'},
        {bitcoinAccount: accountOf('bitcoin')},
      );
      const tx = sentTx();
      expect(spentFrom(tx)).toEqual([addressOf(second)]);
      expect(outputsOf(tx)[1][0]).toBe(walletAddress);
    });

    it('works out the key of an address from the account key', async () => {
      const {BIP32Factory} = require('bip32');
      const root = BIP32Factory(ecc)
        // eslint-disable-next-line no-undef
        .fromSeed(Buffer.alloc(32, 4), network)
        .derivePath("m/84'/1'/0'");
      const child = index => root.derive(0).derive(index);
      const addressAt = index =>
        buildAddressByChain('bitcoin', child(index).publicKey, network);
      setCoins({[addressAt(0)]: [10000], [addressAt(1)]: [100000]});
      const {
        getNetworkByChainName,
      } = require('dok-wallet-blockchain-networks/service/bitcoinHdAddress');
      root.network = getNetworkByChainName('bitcoin');
      await BitcoinChain().sendRawTransaction({
        signTypeData: {recipientAddress: recipient, amount: '60000'},
        privateKey: child(0).toWIF(),
        chain_name: 'bitcoin',
        bitcoinAccount: {
          addresses: [0, 1].map(index => ({
            address: addressAt(index),
            derivePath: `m/84'/1'/0'/0/${index}`,
            balance: '1',
          })),
          extendedPrivateKey: root.toBase58(),
        },
      });
      expect(new Set(spentFrom(sentTx()))).toEqual(
        new Set([addressAt(0), addressAt(1)]),
      );
    });

    it('never asks the network with a key', async () => {
      setCoins({[walletAddress]: [30000], [addressOf(second)]: [50000]});
      await BitcoinChain().estimateWalletConnectFee({
        signTypeData: {recipientAddress: recipient, amount: '60000'},
        chain_name: 'bitcoin',
        addresses: accountOf('bitcoin').addresses,
      });
      expect(JSON.stringify(fetchBitcoinUTXO.mock.calls)).not.toMatch(
        /privateKey/,
      );
    });

    it('charges the fee the request screen was given', async () => {
      setCoins({[walletAddress]: [30000], [addressOf(second)]: [50000]});
      const params = {recipientAddress: recipient, amount: '60000'};
      const account = accountOf('bitcoin');
      const shown = await BitcoinChain().estimateWalletConnectFee({
        signTypeData: params,
        chain_name: 'bitcoin',
        addresses: account.addresses.map(({address, derivePath, balance}) => ({
          address,
          derivePath,
          balance,
        })),
      });
      await sendTransfer(params, {bitcoinAccount: account});
      expect(String(feeOf(sentTx()))).toBe(shown.feeSats);
    });
  });

  // 141 bytes at 10 sat/vB × 1.65, rounded.
  describe('with the fee the screen showed', () => {
    const params = {recipientAddress: recipient, amount: '20000'};
    const feeOf = tx =>
      100000 - tx.outs.reduce((sum, out) => sum + out.value, 0);

    beforeEach(() => setCoins({[walletAddress]: [100000]}));

    it('sends when the fee is still about the same', async () => {
      await sendTransfer(params, {shownFeeSats: '2100'});
      expect(feeOf(sentTx())).toBeGreaterThan(2100);
    });

    it('signs nothing when it is now clearly higher', async () => {
      fetchBitcoinFeeRate.mockResolvedValue(40);
      await expect(
        sendTransfer(params, {shownFeeSats: '2400'}),
      ).rejects.toMatchObject({
        userTitle: 'Network fee changed',
        message: expect.stringMatching(/Nothing was sent/),
      });
      expect(broadcastBitcoinTransaction).not.toHaveBeenCalled();
    });

    it('sends when the screen could not show a fee', async () => {
      await sendTransfer(params);
      expect(broadcastBitcoinTransaction).toHaveBeenCalledTimes(1);
    });
  });

  it('says that it may have been sent when the answer was lost', async () => {
    setCoins({[walletAddress]: [100000]});
    broadcastBitcoinTransaction.mockRejectedValueOnce(
      Object.assign(new Error('timeout'), {maybeSent: true}),
    );
    await expect(
      sendTransfer({recipientAddress: recipient, amount: '20000'}),
    ).rejects.toMatchObject({maybeSent: true, message: 'timeout'});
  });

  it('refuses before sending when the BTC does not cover amount and fee', async () => {
    setCoins({[walletAddress]: [60100]});
    const error = await sendTransfer({
      recipientAddress: recipient,
      amount: '60000',
    }).catch(e => e);
    expect(error.message).toMatch(/^Not enough BTC: .* has 0\.000601 BTC\.$/);
    // An error report keeps the reason, not the amounts.
    expect(hideAmounts(error.message)).toMatch(/^Not enough BTC: \D*$/);
    expect(broadcastBitcoinTransaction).not.toHaveBeenCalled();
  });

  it.each(CHAIN_NAMES)(
    'sends nothing when a coin is worth more than the server says (%s)',
    async chain_name => {
      const address = addressOf(walletKey, chain_name);
      // Really 5,000,000 sats; every server answer says 100,000.
      setCoins({[address]: [5000000]});
      const [[txid, tx]] = [...prevTxs];
      const listed = {value: 100000};
      fetchBitcoinUTXO.mockResolvedValue({
        data: [{transaction_hash: txid, index: 0, address, ...listed}],
      });
      const isLegacy = chain_name === 'bitcoin_legacy';
      fetchBitcoinTransactionDetails.mockResolvedValue({
        data: [
          {
            txid,
            vout: 0,
            ...listed,
            ...(isLegacy
              ? {txhash: tx.toHex()}
              : {scriptpubkey: tx.outs[0].script.toString('hex')}),
          },
        ],
      });
      fetchBitcoinRawTransaction.mockResolvedValue(tx.toHex());
      await expect(
        sendTransfer(
          {recipientAddress: recipient, amount: '20000'},
          {chain_name},
        ),
      ).rejects.toThrow(/does not match the blockchain/);
      expect(broadcastBitcoinTransaction).not.toHaveBeenCalled();
    },
  );

  it.each([
    [{recipientAddress: 'nope', amount: '20000'}, /receiver/i],
    [{recipientAddress: recipient, amount: '2e4'}, /amount/i],
    [{recipientAddress: recipient, amount: '20000', memo: '=:ETH'}, /memo/i],
  ])('refuses what the screen refuses: %j', async (params, message) => {
    setCoins({[walletAddress]: [100000]});
    await expect(sendTransfer(params)).rejects.toThrow(message);
    expect(broadcastBitcoinTransaction).not.toHaveBeenCalled();
  });

  it('fails when the coins could not be read, instead of reporting no balance', async () => {
    fetchBitcoinUTXO.mockResolvedValue({data: undefined});
    await expect(
      BitcoinChain().estimateWalletConnectFee({
        signTypeData: {recipientAddress: recipient, amount: '20000'},
        chain_name: 'bitcoin',
        addresses: [{address: walletAddress}],
      }),
    ).rejects.toThrow();
  });

  it('has no fee for a request it cannot send', async () => {
    await expect(
      BitcoinChain().estimateWalletConnectFee({
        signTypeData: {recipientAddress: recipient, amount: 'x'},
        chain_name: 'bitcoin',
        addresses: [{address: walletAddress}],
      }),
    ).resolves.toBeUndefined();
  });
});

describe('getAccountAddresses and signMessage with the wallet’s other addresses', () => {
  const second = keyOf(2);
  const empty = keyOf(4);
  const bitcoinAccount = {
    addresses: [
      [walletKey, '0', "m/84'/1'/0'/0/3"],
      [empty, '0', "m/84'/1'/0'/0/4"],
      [second, '500', "m/84'/1'/0'/1/0"],
    ].map(([key, balance, derivePath]) => ({
      address: addressOf(key),
      derivePath,
      balance,
      privateKey: key.toWIF(),
    })),
  };
  const call = (method, signTypeData, extra) =>
    BitcoinChain()[method]({
      signTypeData,
      privateKey: walletKey.toWIF(),
      chain_name: 'bitcoin',
      bitcoinAccount,
      ...extra,
    });

  it('returns the connected address and those with a balance, with their paths', () => {
    expect(call('getAccounts', {account: walletAddress})).toEqual([
      {
        address: walletAddress,
        publicKey: walletKey.publicKey.toString('hex'),
        path: "m/84'/1'/0'/0/3",
        intention: 'payment',
      },
      {
        address: addressOf(second),
        publicKey: second.publicKey.toString('hex'),
        path: "m/84'/1'/0'/1/0",
        intention: 'payment',
      },
    ]);
  });

  it('signs a message with the address the site names', () => {
    const {address, signature} = call('signMessage', {
      message: 'hi',
      account: walletAddress,
      address: addressOf(second),
    });
    expect(address).toBe(addressOf(second));
    expect(signature).toBe(
      call(
        'signMessage',
        {message: 'hi'},
        {privateKey: second.toWIF(), bitcoinAccount: undefined},
      ).signature,
    );
  });

  it('signs with the connected address when none is named', () => {
    expect(call('signMessage', {message: 'hi'}).address).toBe(walletAddress);
  });

  it('refuses a message that is not text', () => {
    for (const message of [[72, 105], {text: 'hi'}, 7]) {
      expect(() => call('signMessage', {message})).toThrow(
        /message must be text/,
      );
    }
  });

  it('refuses to sign for an address that is not the wallet’s', () => {
    expect(() =>
      call('signMessage', {message: 'hi', address: recipient}),
    ).toThrow(/does not belong to this wallet/);
  });
});

describe('getEstimateFee (Transfer screen)', () => {
  it('works out the fee for two coins of one transaction when the server answers once for it', async () => {
    const script = bitcoin.address.toOutputScript(walletAddress, network);
    const previous = new bitcoin.Transaction();
    // eslint-disable-next-line no-undef
    previous.addInput(Buffer.alloc(32, 7), 0);
    previous.addOutput(script, 60000);
    previous.addOutput(script, 70000);
    const txid = previous.getId();
    fetchBitcoinUTXO.mockResolvedValue({
      data: [
        {
          transaction_hash: txid,
          index: 0,
          value: 60000,
          address: walletAddress,
        },
        {
          transaction_hash: txid,
          index: 1,
          value: 70000,
          address: walletAddress,
        },
      ],
    });
    // One row for the transaction, as the backend's fallback source gives.
    fetchBitcoinTransactionDetails.mockResolvedValue({
      data: [
        {txid, vout: 0, value: 60000, scriptpubkey: script.toString('hex')},
      ],
    });
    fetchBitcoinRawTransaction.mockResolvedValue(previous.toHex());
    const result = await BitcoinChain().getEstimateFee({
      fromAddress: walletAddress,
      toAddress: recipient,
      amount: '0.001',
      privateKey: walletKey.toWIF(),
      chain_name: 'bitcoin',
      balance: '130000',
    });
    expect(Number(result.fee)).toBeGreaterThan(0);
    expect(fetchBitcoinRawTransaction).toHaveBeenCalledTimes(1);
    expect(fetchBitcoinRawTransaction).toHaveBeenCalledWith(txid);
  });
});
