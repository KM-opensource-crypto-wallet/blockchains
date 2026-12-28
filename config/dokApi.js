import axios from 'axios';
import {config} from 'dok-wallet-blockchain-networks/config/config';
import {
  getRequestRule,
  pickListedFields,
} from 'dok-wallet-blockchain-networks/config/requestFields';

export const DokApi = axios.create({
  baseURL: config.DOK_WALLET_BASE_URL,
  headers: {
    'Content-Type': 'application/json',
  },
  timeout: 30000,
});

// Names that were logged already: once per start is enough.
const loggedNames = new Set();

const onlyListed = (method, url, data) => {
  const [call, rule] = getRequestRule(method, url);
  const picked = pickListedFields(rule, data);
  const names = picked.left.filter(name => !loggedNames.has(`${call} ${name}`));
  if (names.length) {
    names.forEach(name => loggedNames.add(`${call} ${name}`));
    console.warn(`${call}: not sent, because not listed:`, names.join(', '));
  }
  return picked.data;
};

// Only listed fields leave the app (requestFields.js). Done here and not in an
// interceptor: the phone signs the body in one, and the interceptor that was
// added last runs first.
['post', 'put', 'patch'].forEach(name => {
  const send = DokApi[name];
  DokApi[name] = async (url, data, options) =>
    send(url, onlyListed(name.toUpperCase(), url, data), options);
});
['get', 'delete'].forEach(name => {
  const send = DokApi[name];
  DokApi[name] = async (url, options) =>
    send(url, {
      ...options,
      params: onlyListed(name.toUpperCase(), url, options?.params),
    });
});

export const setWhiteLabelIdToDokApi = whiteLabelId => {
  DokApi.defaults.headers.white_label_id = whiteLabelId;
};
