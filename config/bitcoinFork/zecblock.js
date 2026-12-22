import {createProviderClient} from 'dok-wallet-blockchain-networks/config/providerClient';
import {config} from 'dok-wallet-blockchain-networks/config/config';

// ZecBlock /v1 API, mainnet and testnet, no API key. Answers are wrapped as
// {data, meta}; `meta.network` names the network that answered.
export const ZecBlockAPI = createProviderClient({
  baseURL: config.ZCASH_ZECBLOCK_API_URL,
});
