/*
 * Preview of a WalletConnect request for the request screen: the request is
 * run on our own nodes, or the wallet's own one when it has set it
 * (`customRpcUrl`, EVM; read-only, no keys, nothing signed) and the signing
 * account's balance changes are read from the answer. Display only: it never
 * changes what is signed or how risky the request is. This is the one place a
 * paid simulation service would plug in.
 *
 *   Simulation = {requestId, state, result, tokenMeta}
 *   state: 'ready'       – `result` is a SimResult (walletConnectAssetChanges);
 *                          its status 'reverted' means the transaction would
 *                          fail;
 *          'unavailable' – the method or the network has no preview;
 *          'unreadable'  – the node answered, but the answer (or an event in
 *                          it) could not be read: never shown as "nothing
 *                          moved";
 *          'failed'      – the nodes failed or did not answer within 8 s (the
 *                          screen offers Try again).
 *   tokenMeta: {[contract]: {name, symbol, decimals}} for tokens the wallet
 *   does not hold: from our coin list when it lists the contract on this
 *   chain (with `icon` and `listed: true`, decimals as the chain reports
 *   them), else read from the chain for up to 5 of them.
 * Never throws.
 */
import {logger} from 'services/logger';
import {findCatalogTokens} from 'dok-wallet-blockchain-networks/service/catalogTokens';
import {
  parseEvmSimulation,
  parseSolanaSimulation,
  parseTronSimulation,
} from 'dok-wallet-blockchain-networks/helper/walletConnectAssetChanges';

export const WALLET_CONNECT_SIMULATION_TIMEOUT_MS = 8000;
const TOKEN_META_LIMIT = 5;

const EVM_TX_METHODS = ['eth_sendTransaction', 'eth_signTransaction'];
const SOLANA_METHODS = [
  'solana_signTransaction',
  'solana_signAndSendTransaction',
  'solana_signAllTransactions',
];
const TRON_METHODS = ['tron_signTransaction', 'tron_sendTransaction'];

const toCall = from => call => ({
  from,
  to: call?.to ?? null,
  data: call?.data,
  value: call?.value,
});

// Runs the chain's simulation. Answers {result, chain, fungible} or null when
// the method or the network has no preview; throws when the nodes failed.
const simulate = async ({
  method,
  chainName,
  evmTx,
  evmBatch,
  signTypeData,
  account,
  customRpcUrl,
}) => {
  const isEvmTx = EVM_TX_METHODS.includes(method) && !!evmTx;
  const isEvmBatch = method === 'wallet_sendCalls' && !!evmBatch;
  if (isEvmTx || isEvmBatch) {
    const {
      EVMChain,
    } = require('dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain');
    const chain = EVMChain(chainName, undefined, customRpcUrl);
    const from = isEvmTx ? evmTx.from : evmBatch.from;
    const calls = isEvmTx ? [evmTx] : evmBatch.calls || [];
    const answer = await chain.simulateWalletConnectCalls({
      from,
      calls: calls.map(toCall(from)),
    });
    return answer
      ? {
          result: parseEvmSimulation(answer, {account}),
          chain,
          fungible: 'erc20',
        }
      : null;
  }
  if (SOLANA_METHODS.includes(method)) {
    const transactions =
      method === 'solana_signAllTransactions'
        ? signTypeData?.transactions
        : [signTypeData?.transaction];
    if (
      !Array.isArray(transactions) ||
      !transactions.length ||
      !transactions.every(tx => typeof tx === 'string' && tx)
    ) {
      return null;
    }
    const {
      SolanaChain,
    } = require('dok-wallet-blockchain-networks/cryptoChain/chains/SolanaChain');
    const items = await SolanaChain().simulateWalletConnectTransactions({
      transactions,
      account,
    });
    return items
      ? {
          result: parseSolanaSimulation(items, {account}),
          chain: null,
          fungible: 'spl',
        }
      : null;
  }
  if (TRON_METHODS.includes(method)) {
    const {
      TronChain,
    } = require('dok-wallet-blockchain-networks/cryptoChain/chains/TronChain');
    const chain = TronChain();
    const answer = await chain.simulateWalletConnectTransaction({
      transaction: signTypeData,
    });
    if (!answer) {
      return null;
    }
    const response = Object.keys(answer).length ? answer : null;
    return {
      result: parseTronSimulation(response, {
        account,
        transaction: signTypeData,
      }),
      chain,
      fungible: 'trc20',
    };
  }
  return null;
};

const isSupported = ({method, evmTx, evmBatch}) =>
  (EVM_TX_METHODS.includes(method) && !!evmTx) ||
  (method === 'wallet_sendCalls' && !!evmBatch) ||
  SOLANA_METHODS.includes(method) ||
  TRON_METHODS.includes(method);

// Names and decimals of the tokens the wallet does not hold: our coin list's
// entry for the contract on this chain (decimals as the chain reports them
// when it can be read), else what up to 5 contracts report; a token neither
// names is left out.
const readTokenMeta = async ({
  result,
  chain,
  chainName,
  fungible,
  knownContracts,
}) => {
  if (!fungible) {
    return {};
  }
  const known = new Set(
    (knownContracts || []).map(contract => String(contract).toLowerCase()),
  );
  const unknown = [];
  for (const {asset} of result.changes) {
    if (
      asset.type === fungible &&
      asset.contract &&
      !known.has(asset.contract.toLowerCase()) &&
      !unknown.includes(asset.contract)
    ) {
      unknown.push(asset.contract);
    }
  }
  if (!unknown.length) {
    return {};
  }
  const onChain = unknown.slice(0, TOKEN_META_LIMIT);
  const [listed, settled] = await Promise.all([
    findCatalogTokens({chainName, contracts: unknown}).catch(() => ({})),
    chain?.getContract
      ? Promise.allSettled(
          onChain.map(contractAddress => chain.getContract({contractAddress})),
        )
      : [],
  ]);
  const read = {};
  settled.forEach((outcome, i) => {
    const value = outcome.status === 'fulfilled' ? outcome.value : null;
    const decimals = Number(value?.decimals);
    if (value?.symbol && Number.isInteger(decimals) && decimals >= 0) {
      read[onChain[i]] = {
        name: String(value.name ?? ''),
        symbol: String(value.symbol),
        decimals,
      };
    }
  });
  const meta = {};
  unknown.forEach(contract => {
    if (listed[contract]) {
      meta[contract] = {
        ...listed[contract],
        decimals: read[contract]?.decimals ?? listed[contract].decimals,
        listed: true,
      };
    } else if (read[contract]) {
      meta[contract] = read[contract];
    }
  });
  return meta;
};

export const fetchWalletConnectSimulation = async ({
  requestId,
  method,
  chainName,
  evmTx,
  evmBatch,
  signTypeData,
  account,
  knownContracts = [],
  customRpcUrl,
}) => {
  const unavailable = {
    requestId,
    state: 'unavailable',
    result: null,
    tokenMeta: {},
  };
  if (!isSupported({method, evmTx, evmBatch})) {
    return unavailable;
  }
  const started = Date.now();
  let timer;
  let simulation;
  try {
    const work = (async () => {
      const outcome = await simulate({
        method,
        chainName,
        evmTx,
        evmBatch,
        signTypeData,
        account,
        customRpcUrl,
      });
      if (!outcome) {
        return unavailable;
      }
      if (outcome.result.status === 'unreadable') {
        return {requestId, state: 'unreadable', result: null, tokenMeta: {}};
      }
      const tokenMeta =
        outcome.result.status === 'success'
          ? await readTokenMeta({...outcome, chainName, knownContracts})
          : {};
      return {requestId, state: 'ready', result: outcome.result, tokenMeta};
    })();
    const timeout = new Promise(resolve => {
      timer = setTimeout(
        () =>
          resolve({requestId, state: 'failed', result: null, tokenMeta: {}}),
        WALLET_CONNECT_SIMULATION_TIMEOUT_MS,
      );
    });
    simulation = await Promise.race([work, timeout]);
  } catch (e) {
    simulation = {requestId, state: 'failed', result: null, tokenMeta: {}};
  } finally {
    clearTimeout(timer);
  }
  try {
    logger.info('walletconnect.simulation', {
      chain: chainName,
      method,
      state: simulation.state,
      status: simulation.result?.status ?? null,
      ms: Date.now() - started,
    });
  } catch (e) {
    // Never let logging change the preview.
  }
  return simulation;
};
