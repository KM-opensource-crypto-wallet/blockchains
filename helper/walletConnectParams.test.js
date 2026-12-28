/**
 * Shape check of WalletConnect request params, run before any screen opens.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/walletConnectParams.test.js
 */
import {
  getWalletConnectParamsError,
  WALLET_CONNECT_INVALID_PARAMS_CODE,
} from 'dok-wallet-blockchain-networks/helper/walletConnectParams';

const ADDRESS = '0x3333333333333333333333333333333333333333';
const TYPED = JSON.stringify({
  types: {EIP712Domain: [], Mail: [{name: 'contents', type: 'string'}]},
  primaryType: 'Mail',
  domain: {chainId: 1},
  message: {contents: 'Hello'},
});

describe('getWalletConnectParamsError', () => {
  it('uses the JSON-RPC "Invalid params" code', () => {
    expect(WALLET_CONNECT_INVALID_PARAMS_CODE).toBe(-32602);
  });

  it('accepts a text message for personal_sign and eth_sign', () => {
    expect(
      getWalletConnectParamsError('personal_sign', ['Hello', ADDRESS]),
    ).toBeNull();
    expect(
      getWalletConnectParamsError('personal_sign', ['0x48656c6c6f', ADDRESS]),
    ).toBeNull();
    expect(
      getWalletConnectParamsError('eth_sign', [
        ADDRESS,
        '0x' + 'ab'.repeat(32),
      ]),
    ).toBeNull();
  });

  it('refuses a message that is not text', () => {
    const bytes = Array.from({length: 32}, (_, i) => i);
    for (const message of [
      bytes,
      {0: 1, length: 1},
      7,
      null,
      undefined,
      true,
    ]) {
      expect(
        getWalletConnectParamsError('personal_sign', [message, ADDRESS]),
      ).toMatch(/must be text/);
      expect(
        getWalletConnectParamsError('eth_sign', [ADDRESS, message]),
      ).toMatch(/must be text/);
    }
    expect(getWalletConnectParamsError('personal_sign', undefined)).toMatch(
      /must be text/,
    );
  });

  it('accepts typed data as JSON text or as an object', () => {
    for (const method of [
      'eth_signTypedData',
      'eth_signTypedData_v3',
      'eth_signTypedData_v4',
    ]) {
      expect(getWalletConnectParamsError(method, [ADDRESS, TYPED])).toBeNull();
      expect(
        getWalletConnectParamsError(method, [ADDRESS, JSON.parse(TYPED)]),
      ).toBeNull();
    }
  });

  it('refuses typed data wrapped in a list or not readable', () => {
    for (const data of [
      [TYPED],
      [JSON.parse(TYPED)],
      '{not json',
      '{}',
      7,
      undefined,
    ]) {
      expect(
        getWalletConnectParamsError('eth_signTypedData_v4', [ADDRESS, data]),
      ).toMatch(/could not be read/);
    }
  });

  // Every place the signer of the method takes its message from.
  const NON_EVM_PARAMS = {
    solana_signMessage: message => ({message}),
    tron_signMessage: message => ({address: 'T', message}),
    xrpl_signMessage: message => ({message}),
    stellar_signMessage: message => [{message}],
    hedera_signMessage: message => ({signerAccountId: 'hedera:a:0', message}),
    aptos_signMessage: message => ({message, nonce: '1'}),
    polkadot_signMessage: message => ({address: '1', data: message}),
    tezos_sign: message => ({account: 'tz1', payload: message}),
    signMessage: message => ({account: 'bc1', message}),
  };
  it.each(Object.keys(NON_EVM_PARAMS))('wants text for %s', method => {
    const check = message =>
      getWalletConnectParamsError(method, NON_EVM_PARAMS[method](message));
    expect(check('Log in')).toBeNull();
    expect(check('')).toBeNull();
    for (const message of [
      [87, 101, 98],
      {text: 'Log in'},
      new Uint8Array([87]),
      7,
      true,
      ...(method === 'signMessage' ? [] : [null, undefined]),
    ]) {
      expect(check(message)).toMatch(/must be text/);
    }
    expect(getWalletConnectParamsError(method, undefined)).not.toBeNull();
  });

  it('has no opinion on other methods and never throws', () => {
    expect(getWalletConnectParamsError('ton_signData', [{}])).toBeNull();
    expect(getWalletConnectParamsError('sendTransfer', undefined)).toBeNull();
    expect(getWalletConnectParamsError('eth_sendTransaction', [{}])).toBeNull();
    expect(
      getWalletConnectParamsError('solana_signMessage', {message: 'x'}),
    ).toBeNull();
    expect(getWalletConnectParamsError(undefined, undefined)).toBeNull();
    expect(getWalletConnectParamsError('toString', [])).toBeNull();
    const hostile = new Proxy([], {
      get() {
        throw new Error('boom');
      },
    });
    expect(getWalletConnectParamsError('personal_sign', hostile)).toMatch(
      /could not be read/,
    );
  });
});
