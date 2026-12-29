import {fetchRpcUrls} from 'dok-wallet-blockchain-networks/service/dokApi';
import {isValidObject} from 'dok-wallet-blockchain-networks/helper';
import {filterBackendRpcUrls} from 'dok-wallet-blockchain-networks/helper/rpcUrlFilter';
import {
  CHAIN_CONFIG,
  IS_SANDBOX,
} from 'dok-wallet-blockchain-networks/config/config';
import {buildRpcProxyUrl} from 'dok-wallet-blockchain-networks/rpcUrls/rpcSession';

const allRPCUrl = {
  ...Object.fromEntries(
    Object.entries(CHAIN_CONFIG).flatMap(([chain_name, chainConfig]) =>
      Object.entries(chainConfig.rpc_urls ?? {}).map(([name, urls]) => [
        name === 'default' ? chain_name : `${chain_name}_${name}`,
        urls,
      ]),
    ),
  ),
  // Feature flag consumed via getRPCUrl('polygon_blockscout') — not a URL.
  polygon_blockscout: {mainnet: true, testnet: true},
};

const allFreeRpcUrl = Object.fromEntries(
  Object.entries(CHAIN_CONFIG)
    .filter(([, chainConfig]) => chainConfig.free_rpc_urls)
    .map(([chain_name, chainConfig]) => [
      chain_name,
      chainConfig.free_rpc_urls,
    ]),
);

let rpcUrls = {
  url: Object.assign(
    {},
    ...Object.keys(allRPCUrl).map(key => ({
      [key]: allRPCUrl[key][IS_SANDBOX ? 'testnet' : 'mainnet'],
    })),
  ),
  free_url: Object.assign(
    {},
    ...Object.keys(allFreeRpcUrl).map(key => ({
      [key]: allFreeRpcUrl[key][IS_SANDBOX ? 'testnet' : 'mainnet'],
    })),
  ),
};

// Rejects when there was no list, so it is asked for again (retryingTasks).
export const fetchRPCUrl = async () => {
  const resp = await fetchRpcUrls();
  const data = resp?.data;
  if (!isValidObject(data)) {
    throw new Error('The server sent no node list');
  }
  // The backend list replaces built-in nodes at runtime. Only https / wss
  // addresses are taken over; for anything else the built-in one stays.
  rpcUrls = {
    url: {...rpcUrls.url, ...filterBackendRpcUrls(data.url)},
    free_url: {...rpcUrls.free_url, ...filterBackendRpcUrls(data.free_url)},
  };
};

export const getRPCUrl = chain_name => {
  const allRpcUrls = rpcUrls?.url;
  return allRpcUrls[chain_name] ?? '';
};

export const getFreeRPCUrl = chain_name => {
  const freeUrl = rpcUrls?.free_url;
  const currentFreeUrls = freeUrl[chain_name];
  return Array.isArray(currentFreeUrls) && currentFreeUrls?.length
    ? currentFreeUrls
    : [rpcUrls?.url[chain_name]];
};

export const getPremiumRPCUrl = chain_name => buildRpcProxyUrl(chain_name);
