// Stable fallback: a fresh []/{} per call makes useSelector warn and rerender.
// Read-only - shared by every caller.
const EMPTY_OBJECT = {};

export const selectAllCustomRpc = state =>
  state.customRpc?.customRpcList || EMPTY_OBJECT;

export const selectRpcErrorChain = state =>
  state.customRpc?.rpcErrorChain || null;

export const getCustomRPCKey = (chain_name, walletClientId) =>
  `${chain_name}_${walletClientId}`;
// Returns the custom RPC URL for a given chain + wallet, or null if not set
export const selectCustomRpcUrlByChainAndWallet =
  (chain_name, walletClientId) => state => {
    const key = getCustomRPCKey(chain_name, walletClientId);
    return state.customRpc?.customRpcList?.[key]?.customRpcUrl || null;
  };

/**
 * Ids of the listed wallets that use exactly this server. The error message
 * of a server concerns only these: another wallet can have its own for the
 * same network.
 */
export const getWalletsOfCustomRpc = (
  customRpcList,
  wallets,
  {chain_name, customRpcUrl},
) =>
  (wallets || [])
    .map(wallet => wallet?.clientId)
    .filter(
      id =>
        !!customRpcUrl &&
        getCustomRPCWithData(customRpcList, chain_name, id) === customRpcUrl,
    );

export const getCustomRPCWithData = (
  customRpcList,
  chain_name,
  walletClientId,
) => {
  const key = getCustomRPCKey(chain_name, walletClientId);
  return customRpcList?.[key]?.customRpcUrl || null;
};
