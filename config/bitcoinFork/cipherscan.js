import {createProviderClient} from 'dok-wallet-blockchain-networks/config/providerClient';
import {IS_SANDBOX} from 'dok-wallet-blockchain-networks/config/config';

// Blockchair has no Zcash testnet data at all, and its Zcash mainnet support
// is unverified -- ZecBlock (formerly Cipherscan) is a Zcash-specific explorer
// with testnet AND mainnet APIs on separate subdomains, no API key. Its /v1
// responses wrap the payload as {data, meta}; errors are problem+json with a
// `detail` message. The old api.*.cipherscan.app/api hosts are deprecated.
export const CipherscanAPI = createProviderClient({
  baseURL: IS_SANDBOX
    ? 'https://api.testnet.zecblock.com/v1'
    : 'https://api.zecblock.com/v1',
});
