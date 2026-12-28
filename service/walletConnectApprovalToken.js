/*
 * Whether the token of an editable WalletConnect approval
 * (helper/walletConnectApprovalEdit) is a fungible token, and what the edit
 * screen shows about it. ERC-20 and ERC-721 share the approve selector, and an
 * NFT's "amount" is a token id, so an amount is offered for editing only:
 *   - for a token among the signing wallet's coins on that chain, or
 *   - for a contract that reports decimals() and does not say it is an
 *     ERC-721 (ERC-165).
 * Read-only and time-limited: a node that does not answer, or answers late,
 * means no edit. The walletConnect thunk asks again before it signs.
 */
const TIMEOUT_MS = 8000;
// 10^78 is above 2^256: no uint256 amount has more digits.
const MAX_DECIMALS = 77;
const NOT_FUNGIBLE = {fungible: false};

const toDecimals = value => {
  const decimals = Number(value);
  return Number.isInteger(decimals) && decimals >= 0 && decimals <= MAX_DECIMALS
    ? decimals
    : null;
};

const withTimeout = promise =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), TIMEOUT_MS);
    promise.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      error => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });

const chainFor = (editable, chainName, customRpcUrl) => {
  if (editable.kind === 'tronApprove') {
    const {
      TronChain,
    } = require('dok-wallet-blockchain-networks/cryptoChain/chains/TronChain');
    return TronChain();
  }
  const {
    EVMChain,
  } = require('dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain');
  return EVMChain(chainName, undefined, customRpcUrl);
};

/**
 * @param {{editable: {kind:string, token:string}|null, chainName:string,
 *   coins?: object[], customRpcUrl?: string|null}} input
 *   `coins`: the signing wallet's coins; `customRpcUrl`: its own node.
 * @returns {Promise<{fungible:false} | {fungible:true, known:boolean,
 *   decimals:number, symbol:string, balance:string|null}>}
 */
export const checkWalletConnectApprovalToken = async ({
  editable,
  chainName,
  coins,
  customRpcUrl,
}) => {
  if (!editable?.token || !chainName) {
    return NOT_FUNGIBLE;
  }
  const key = String(editable.token).toLowerCase();
  const coin = (Array.isArray(coins) ? coins : []).find(
    item =>
      item &&
      item.type !== 'coin' &&
      item.chain_name === chainName &&
      String(item.contractAddress ?? '').toLowerCase() === key,
  );
  const coinDecimals = coin ? toDecimals(coin.decimal) : null;
  if (coinDecimals !== null) {
    return {
      fungible: true,
      known: true,
      decimals: coinDecimals,
      symbol: String(coin.symbol || ''),
      balance: coin.totalAmount ?? null,
    };
  }
  try {
    const chain = chainFor(editable, chainName, customRpcUrl);
    const contractAddress = editable.token;
    const [contract, isNft] = await withTimeout(
      Promise.all([
        chain.getContract({contractAddress}),
        chain.isNftContract({contractAddress}),
      ]),
    );
    const decimals = toDecimals(contract?.decimals);
    if (decimals === null || isNft !== false) {
      return NOT_FUNGIBLE;
    }
    return {
      fungible: true,
      known: false,
      decimals,
      symbol: String(contract?.symbol || ''),
      balance: null,
    };
  } catch (e) {
    return NOT_FUNGIBLE;
  }
};
