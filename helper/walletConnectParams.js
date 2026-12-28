/*
 * Shape check of a WalletConnect request's params, run before any screen
 * opens (pure, never throws). A request whose params the signer would read
 * differently from the review screen, or not at all, is answered with
 * JSON-RPC -32602 ("Invalid params") instead of being shown.
 * Returns the reason as text, or null when the params are fine or the method
 * has no check here.
 */
import {NON_EVM_METHOD_HANDLERS} from 'dok-wallet-blockchain-networks/config/config';
import {parseEvmTypedDataParam} from 'dok-wallet-blockchain-networks/helper/evmTypedDataReview';
import {isSignMessageNotText} from 'dok-wallet-blockchain-networks/helper/signMessageReview';

export const WALLET_CONNECT_INVALID_PARAMS_CODE = -32602;

const TYPED_DATA_METHODS = [
  'eth_signTypedData',
  'eth_signTypedData_v3',
  'eth_signTypedData_v4',
];

// The index each handler in EVM_SIGN_REQUEST_HANDLERS reads the message from.
const MESSAGE_PARAM_INDEX = {personal_sign: 0, eth_sign: 1};

const MESSAGE_NOT_TEXT = 'The message to sign must be text.';

const hasOwn = (object, key) =>
  Object.prototype.hasOwnProperty.call(object, key);

export const getWalletConnectParamsError = (method, params) => {
  try {
    if (typeof method !== 'string') {
      return null;
    }
    if (hasOwn(MESSAGE_PARAM_INDEX, method)) {
      return typeof params?.[MESSAGE_PARAM_INDEX[method]] === 'string'
        ? null
        : MESSAGE_NOT_TEXT;
    }
    // A list of bytes or an object would be signed by some networks, but the
    // screen could not show what it says.
    if (hasOwn(NON_EVM_METHOD_HANDLERS, method)) {
      const {signTypeData} = NON_EVM_METHOD_HANDLERS[method](params);
      return isSignMessageNotText(method, signTypeData)
        ? MESSAGE_NOT_TEXT
        : null;
    }
    if (TYPED_DATA_METHODS.includes(method)) {
      return parseEvmTypedDataParam(params?.[1])
        ? null
        : 'The typed data could not be read.';
    }
    return null;
  } catch (e) {
    return 'The request could not be read.';
  }
};
