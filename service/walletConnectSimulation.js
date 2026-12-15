/*
 * Preview of a WalletConnect request for the request screen: the request is
 * run on our own nodes (read-only, no keys, nothing signed) and the signing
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
 *   tokenMeta: {[contract]: {name, symbol, decimals}} read from the chain for
 *   up to 5 tokens the wallet does not know.
 * Never throws.
 */
import {logger} from 'services/logger';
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
}) => {
  const isEvmTx = EVM_TX_METHODS.includes(method) && !!evmTx;
  const isEvmBatch = method === 'wallet_sendCalls' && !!evmBatch;
  if (isEvmTx || isEvmBatch) {
    const {
      EVMChain,
    } = require('dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain');
    const chain = EVMChain(chainName);
    const from = isEvmTx ? evmTx.from : evmBatch.from;
    const calls = isEvmTx ? [evmTx] : evmBatch.calls || [];
    const answer = await chain.simulateWalletConnectCalls({
      from,
      calls: calls.map(toCall(from)),
    });
    return answer
      ? {result: parseEvmSimulation(answer, {account}), chain, fungible: 'erc20'}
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
      ? {result: parseSolanaSimulation(items, {account}), chain: null}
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

// Names and decimals of up to 5 tokens the wallet does not know, read from
// their contracts; a contract that cannot be read is left out.
const readTokenMeta = async ({result, chain, fungible, knownContracts}) => {
  if (!chain?.getContract || !fungible) {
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
  const settled = await Promise.allSettled(
    unknown
      .slice(0, TOKEN_META_LIMIT)
      .map(contractAddress => chain.getContract({contractAddress})),
  );
  const meta = {};
  settled.forEach((outcome, i) => {
    const value = outcome.status === 'fulfilled' ? outcome.value : null;
    const decimals = Number(value?.decimals);
    if (value?.symbol && Number.isInteger(decimals) && decimals >= 0) {
      meta[unknown[i]] = {
        name: String(value.name ?? ''),
        symbol: String(value.symbol),
        decimals,
      };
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
}) => {
  const unavailable = {requestId, state: 'unavailable', result: null, tokenMeta: {}};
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
      });
      if (!outcome) {
        return unavailable;
      }
      if (outcome.result.status === 'unreadable') {
        return {requestId, state: 'unreadable', result: null, tokenMeta: {}};
      }
      const tokenMeta =
        outcome.result.status === 'success'
          ? await readTokenMeta({...outcome, knownContracts})
          : {};
      return {requestId, state: 'ready', result: outcome.result, tokenMeta};
    })();
    const timeout = new Promise(resolve => {
      timer = setTimeout(
        () => resolve({requestId, state: 'failed', result: null, tokenMeta: {}}),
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
