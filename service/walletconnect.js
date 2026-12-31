import {store} from 'redux/store';
import {Core} from '@walletconnect/core';
import {WalletKit} from '@reown/walletkit';
import {
  closeWalletConnectRequestForTopic,
  setWalletConnectConnection,
  setWalletConnectRequestData,
  setWalletConnectRequestModal,
  setWalletConnectTransactionData,
} from 'dok-wallet-blockchain-networks/redux/walletConnect/walletConnectSlice';
import {removeWalletConnectSession} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSlice';
import {selectCustomRpcUrlByChainAndWallet} from 'dok-wallet-blockchain-networks/redux/customRpc/customRpcSelectors';
import {findWalletConnectOwner} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSelector';
import {
  isRequestFromStoredSession,
  WALLET_CONNECT_WRONG_ACCOUNT_MESSAGE,
} from 'dok-wallet-blockchain-networks/helper/walletConnectSessionOwner';
import {openWalletConnectStorage} from 'security/walletConnectStorage';
import {getSdkError} from '@walletconnect/utils';
import {
  CHAIN_CONFIG,
  config,
  isWalletConnectMethodForChain,
} from 'dok-wallet-blockchain-networks/config/config';
import {
  buildWalletSendCallsBatch,
  parseEip155ChainId,
  UNSUPPORTED_CHAIN,
} from 'dok-wallet-blockchain-networks/helper/evmTxReview';
import {
  answerAddEthereumChain,
  answerSwitchEthereumChain,
} from 'dok-wallet-blockchain-networks/helper/walletConnectEvmChain';
import {
  buildCallsStatus,
  unknownBundleIdError,
} from 'dok-wallet-blockchain-networks/helper/walletConnectCallsStatus';
import {showToast} from 'utils/toast';
import {
  getWalletConnectVerifyStatus,
  isRiskyVerifyStatus,
} from 'dok-wallet-blockchain-networks/helper/walletConnectVerify';
import {logWalletConnectEvent} from 'utils/logger';
import {
  getWalletConnectParamsError,
  WALLET_CONNECT_INVALID_PARAMS_CODE,
} from 'dok-wallet-blockchain-networks/helper/walletConnectParams';
import {normalizeWalletConnectPeer} from 'dok-wallet-blockchain-networks/helper/walletConnectPeer';
import {getSiteErrorMessage} from 'dok-wallet-blockchain-networks/helper/walletConnectCoin';

let walletConnectSubscribe = false;

export const WALLETCONNECT_EVENT = {
  SESSION_PROPOSAL: 'session_proposal',
  SESSION_REQUEST: 'session_request',
  SESSION_DELETE: 'session_delete',
  SESSION_EXPIRE: 'session_expire',
};
let walletConnect;

// Beside every encrypted message the library writes, readable for the server of
// WalletConnect, the kind of request, the network, the contract and the
// transaction id or the signature ("tvf"). The message arrives without them.
const withoutReadableDetails = ({tvf, ...options} = {}) => options;

const keepRequestsPrivate = core => {
  const publisher = core.relayer?.publisher;
  if (!publisher) {
    return;
  }
  const publish = publisher.publish.bind(publisher);
  const publishCustom = publisher.publishCustom.bind(publisher);
  publisher.publish = (topic, message, options) =>
    publish(topic, message, withoutReadableDetails(options));
  publisher.publishCustom = message =>
    publishCustom({...message, opts: withoutReadableDetails(message.opts)});
};

export const initWalletConnect = async walletConnectData => {
  // Encrypted; undefined = the library's own place (see walletConnectStore).
  const storage = await openWalletConnectStorage();
  const core = new Core({
    projectId: walletConnectData?.id,
    telemetryEnabled: false,
    ...(storage ? {storage} : {}),
  });
  // No usage statistics. The switch above does not cover the message the
  // library sends at every start, so the way out itself is closed.
  if (core.eventClient) {
    core.eventClient.sendEvent = async () => ({ok: true});
  }
  keepRequestsPrivate(core);
  walletConnect = await WalletKit.init({
    core,
    metadata: walletConnectData?.metadata,
  });
};

// True once initWalletConnect has resolved; every other export needs it.
export const isWalletConnectReady = () => Boolean(walletConnect);

export const createWalletConnection = async options => {
  if (!walletConnect) {
    throw new Error('WalletConnect is not initialised yet');
  }
  await walletConnect.core.pairing.pair(options);
  subscribeWalletConnectEvent();
};

// What the user can do when createWalletConnection failed.
export const getConnectErrorMessage = error => {
  if (error?.message?.includes('not initialised')) {
    return 'WalletConnect is still starting. Try again in a moment.';
  }
  return error?.message?.includes('Pairing already exists')
    ? 'This link was already used. Get a new one from the site.'
    : 'Get a new connection link from the site and try again.';
};

// Every stored session as {sessionId, topic}, from all wallets.
const storedSessionsOf = sessionMap =>
  Object.entries(sessionMap || {}).map(([sessionId, session]) => ({
    sessionId,
    topic: session?.topic,
  }));

const allStoredSessions = () => {
  const allWallets = store.getState()?.wallets?.allWallets;
  return (Array.isArray(allWallets) ? allWallets : []).flatMap(wallet =>
    storedSessionsOf(wallet?.session),
  );
};

/**
 * Brings the stored session list in step with WalletKit's live sessions.
 * A stored session that is no longer live is dropped from whichever wallet
 * holds it, and its request is closed if it is the one on screen; nothing else
 * on screen is touched. With `disconnectUnknown`, a live session the app has
 * no record of is disconnected: only at start and right after an approval,
 * never from an event, so a session that is being approved is not cut off.
 * `sessions` defaults to what the store holds.
 */
export const reconcileWalletConnectSessions = ({
  sessions,
  disconnectUnknown = false,
} = {}) => {
  if (!walletConnect) {
    return;
  }
  const active = walletConnect.getActiveSessions() || {};
  const stored = sessions ? storedSessionsOf(sessions) : allStoredSessions();
  stored.forEach(({sessionId, topic}) => {
    if (active[topic]) {
      return;
    }
    store.dispatch(closeWalletConnectRequestForTopic(topic));
    sessionId && store.dispatch(removeWalletConnectSession(sessionId));
  });
  if (!stored.some(({topic}) => active[topic])) {
    store.dispatch(setWalletConnectConnection(false));
  }
  if (!disconnectUnknown) {
    return;
  }
  const known = new Set(stored.map(({topic}) => topic));
  Object.keys(active).forEach(topic => {
    if (known.has(topic)) {
      return;
    }
    Promise.resolve(
      walletConnect.disconnectSession({
        topic,
        reason: getSdkError('USER_DISCONNECTED'),
      }),
    ).catch(e => {
      console.error('Error disconnecting session:', e);
    });
    walletConnect.core?.pairing
      ?.disconnect({topic: topic})
      .then(r => {})
      .catch(e => {
        console.error('Error disconnecting session:', e);
      });
  });
};

/**
 * Disconnects every dApp session and pairing this device holds, for a wipe:
 * the sites are told the wallet is gone. Best effort, waits at most
 * `timeoutMs`; never rejects. Resolves the number of sessions found.
 */
export const disconnectAllWalletConnectSessions = async ({
  timeoutMs = 5000,
} = {}) => {
  if (!walletConnect) {
    return 0;
  }
  let topics = [];
  let pairings = [];
  try {
    topics = Object.keys(walletConnect.getActiveSessions() || {});
    pairings = walletConnect.core?.pairing?.getPairings?.() || [];
  } catch (e) {
    return 0;
  }
  const work = Promise.allSettled([
    ...topics.map(topic =>
      walletConnect.disconnectSession({
        topic,
        reason: getSdkError('USER_DISCONNECTED'),
      }),
    ),
    ...pairings.map(pairing =>
      walletConnect.core.pairing.disconnect({topic: pairing?.topic}),
    ),
  ]);
  let timer;
  await Promise.race([
    work,
    new Promise(resolve => {
      timer = setTimeout(resolve, timeoutMs);
    }),
  ]);
  clearTimeout(timer);
  return topics.length;
};

// The wallet a session belongs to (its per-session data holds the session
// id, the pairing topic), or undefined. The same wallet the request screen
// signs with (findWalletConnectOwner).
const findSessionWallet = (state, pairingTopic) =>
  pairingTopic ? findWalletConnectOwner(state, `${pairingTopic}`) : undefined;

export const subscribeWalletConnect = async appSessions => {
  if (walletConnectSubscribe) {
    return;
  }
  // initWalletConnect is still awaiting WalletKit.init on a fresh page load
  // when the Home screen mounts; the caller retries once it has resolved.
  if (!walletConnect) {
    console.warn('No session subscribe because wallet connect null');
    return;
  }
  const sessions = walletConnect.getActiveSessions();
  // Latched only after the call above succeeded, so a failed attempt does not
  // leave the page without session listeners until reload.
  walletConnectSubscribe = true;
  if (storedSessionsOf(appSessions).some(({topic}) => sessions[topic])) {
    subscribeWalletConnectEvent();
  }
  reconcileWalletConnectSessions({
    sessions: appSessions,
    disconnectUnknown: true,
  });
};

export const getWalletConnect = () => {
  return walletConnect;
};

// The user rejected a request on screen. Never rejects: WalletKit throws when
// the request is already gone (expired, or the session ended) and the dApp
// has stopped waiting anyway, so there is nothing left to tell it. Callers
// fire and forget; an unawaited rejection here was DOKWALLET-WALLET-WEB-1T.
export const rejectSessionRequest = async ({
  id,
  topic,
  error = {code: 5000, message: 'User rejected.'},
}) => {
  if (!walletConnect) {
    return;
  }
  try {
    await walletConnect.respondSessionRequest({
      topic,
      response: {id, jsonrpc: '2.0', error},
    });
  } catch (e) {
    logWalletConnectEvent('warn', 'session_request.reject_reply_failed', {
      requestId: id,
      topic,
      message: e?.message,
    });
  }
};

// wallet_sendCalls (EIP-5792) is only atomic where a batch contract is
// deployed. Both environments' chain ids are listed; the session itself only
// ever contains the current environment's chains.
const BATCH_CAPABLE_CHAIN_IDS = new Set(
  Object.values(CHAIN_CONFIG)
    .filter(cfg => cfg.batch_contract && cfg.chain_id)
    .flatMap(cfg =>
      ['sandbox', 'production']
        .filter(env => cfg.batch_contract[env] && cfg.chain_id[env])
        .map(env => Number(cfg.chain_id[env])),
    ),
);
// Accepts a hex chain id (wallet_getCapabilities) or a CAIP-2 id.
const supportsAtomicBatch = chainId =>
  BATCH_CAPABLE_CHAIN_IDS.has(parseEip155ChainId(chainId));

// EIP-5792 error to answer before any UI, or null when the batch can be shown.
const getSendCallsError = (sessionData, params) => {
  if (!supportsAtomicBatch(params?.chainId)) {
    return {code: UNSUPPORTED_CHAIN, message: 'Unsupported chain id'};
  }
  const account = sessionData?.namespaces?.eip155?.accounts
    ?.find(item => item.startsWith(`${params.chainId}:`))
    ?.split(':')[2];
  try {
    buildWalletSendCallsBatch(params.request?.params?.[0], {
      chainId: params.chainId,
      account,
    });
    return null;
  } catch (e) {
    return {code: e.code ?? -32602, message: e.message};
  }
};

// Read-only methods the handler answers itself. If one of them throws, nobody
// else will ever reply, so the dApp would wait for the relay timeout.
const AUTO_ANSWERED_METHODS = new Set([
  'wallet_getCapabilities',
  'wallet_getCallsStatus',
  'hedera_getNodeAddresses',
]);

// wallet_sendCalls batch ids this wallet issued: session topic -> Map of
// batch id (the batch transaction's hash) -> {chainId (CAIP-2 chain it was
// sent on), walletClientId (wallet that signed it)}. Recorded by the
// walletConnect thunk before the id is answered, dropped with the session.
// In memory only: the dApp polls right after wallet_sendCalls, and after an
// app restart older ids answer 5730.
const issuedBatches = new Map();

export const recordIssuedBatch = ({topic, chainId, id, walletClientId}) => {
  if (!issuedBatches.has(topic)) {
    issuedBatches.set(topic, new Map());
  }
  issuedBatches.get(topic).set(id.toLowerCase(), {chainId, walletClientId});
};

// EIP-5792 poll for a wallet_sendCalls batch. Only batches issued to this
// session are answered, read on the chain they were sent on through the
// signing wallet's custom RPC when it has one (the send used it too, via
// getNativeCoin); a recorded batch without a receipt is pending (even when
// some RPCs failed), never unknown.
const answerGetCallsStatus = async (topic, request) => {
  const id = request?.params?.[0];
  const batch =
    typeof id === 'string'
      ? issuedBatches.get(topic)?.get(id.toLowerCase())
      : undefined;
  if (!batch) {
    return unknownBundleIdError();
  }
  const caipChainId = batch.chainId;
  const {chain_name} = config.WALLET_CONNECT_SUPPORTED_CHAIN[caipChainId];
  const customRpcUrl = selectCustomRpcUrlByChainAndWallet(
    chain_name,
    batch.walletClientId,
  )(store.getState());
  const {
    EVMChain,
  } = require('dok-wallet-blockchain-networks/cryptoChain/chains/EVMChain');
  const {receipt} = await EVMChain(
    chain_name,
    undefined,
    customRpcUrl,
  ).getBatchCallsStatus({txHash: id});
  return {result: buildCallsStatus({id, caipChainId, receipt})};
};

// Listeners are registered once per WalletKit client. subscribeWalletConnectEvent
// is called on every pairing and once per restored session; without this guard
// each call stacked another handler set and a single session_request was
// processed N times (the duplicates then busy-rejected the request on screen).
let subscribedClient = null;
let subscribedHandlers = null;
// Request ids already handled for the current client; shared by all callers.
let requestIds = {};

export const subscribeWalletConnectEvent = () => {
  if (!walletConnect) {
    console.warn('No event subscribe because wallet connect null');
    return;
  }
  if (subscribedClient === walletConnect) {
    return;
  }
  if (subscribedClient && subscribedHandlers) {
    subscribedClient.off?.(
      WALLETCONNECT_EVENT.SESSION_PROPOSAL,
      subscribedHandlers.onSessionProposal,
    );
    subscribedClient.off?.(
      WALLETCONNECT_EVENT.SESSION_REQUEST,
      subscribedHandlers.onSessionRequest,
    );
    subscribedClient.off?.(
      WALLETCONNECT_EVENT.SESSION_DELETE,
      subscribedHandlers.onSessionDelete,
    );
    subscribedHandlers.signEvents?.off?.(
      WALLETCONNECT_EVENT.SESSION_EXPIRE,
      subscribedHandlers.onSessionExpire,
    );
  }
  requestIds = {};
  // The id of the connection prompt the user is looking at, or null. A
  // prompt whose proposal WalletKit no longer holds (answered or expired) is
  // not on screen any more, whatever the flag says.
  const promptOnScreen = () => {
    const {requestedModalVisible, requestData} =
      store.getState()?.walletConnect || {};
    if (!requestedModalVisible || requestData?.id == null) {
      return null;
    }
    let pending;
    try {
      pending = walletConnect.getPendingSessionProposals?.();
    } catch (e) {
      pending = undefined;
    }
    if (pending && typeof pending === 'object') {
      const stillPending = Object.values(pending).some(
        item => String(item?.id) === String(requestData.id),
      );
      if (!stillPending) {
        return null;
      }
    }
    return requestData.id;
  };
  const onSessionProposal = proposal => {
    const {id, params, verifyContext} = proposal;
    const verify = getWalletConnectVerifyStatus(verifyContext);

    const {proposer, pairingTopic} = params || {};
    const sessionId = pairingTopic + '';
    const requiredNamespaces = params?.requiredNamespaces;
    const optionalNamespaces = params?.optionalNamespaces;
    const relays = params?.relays;
    logWalletConnectEvent('info', 'session_proposal', {
      peerName: proposer?.metadata?.name,
      peerUrl: proposer?.metadata?.url,
      requiredNamespaces: Object.keys(requiredNamespaces || {}),
      optionalNamespaces: Object.keys(optionalNamespaces || {}),
      verify: verify.status,
      verifyOrigin: verify.origin,
    });
    // One connection prompt at a time: the prompt reads the pending proposal
    // from the store, so a later proposal must never replace the one the
    // user is looking at. It is declined instead; the site can ask again.
    const onScreen = promptOnScreen();
    if (onScreen !== null && onScreen !== id) {
      logWalletConnectEvent('warn', 'session_proposal.busy_rejected', {
        peerName: proposer?.metadata?.name,
        peerUrl: proposer?.metadata?.url,
      });
      Promise.resolve(
        walletConnect.rejectSession({
          id,
          reason: getSdkError('USER_REJECTED'),
        }),
      ).catch(e => {
        console.error('Error rejecting session proposal:', e);
      });
      return;
    }
    store.dispatch(setWalletConnectRequestModal(true));
    store.dispatch(
      setWalletConnectRequestData({
        ...normalizeWalletConnectPeer(proposer?.metadata),
        id,
        requiredNamespaces,
        optionalNamespaces,
        relays,
        sessionId,
        // WalletConnect Verify API result, shown as the trust badge.
        verifyContext,
      }),
    );
  };
  const onSessionRequest = async proposal => {
    const {topic, params, id, verifyContext} = proposal;
    const {request} = params || {};
    const verify = getWalletConnectVerifyStatus(verifyContext);
    try {
      // The id is chosen by the dApp, so it only identifies a request within
      // its own session.
      const requestKey = `${topic}:${id}`;
      if (requestIds[requestKey]) {
        return;
      }
      requestIds[requestKey] = true;
      const requestSessionData =
        walletConnect.engine.signClient.session.get(topic);
      // What the dApp states about itself, in a shape screens can render.
      const peerMeta = normalizeWalletConnectPeer(
        requestSessionData?.peer?.metadata,
      );
      logWalletConnectEvent('info', 'session_request.received', {
        method: request?.method,
        chainId: params?.chainId,
        topic,
        requestId: id,
        peerName: peerMeta?.name,
        verify: verify.status,
      });
      if (isRiskyVerifyStatus(verify.status)) {
        logWalletConnectEvent('warn', 'session_request.verify_risky', {
          method: request?.method,
          verify: verify.status,
          verifyOrigin: verify.origin,
          peerUrl: peerMeta?.url,
        });
      }

      const sendCallsError =
        request?.method === 'wallet_sendCalls'
          ? getSendCallsError(requestSessionData, params)
          : null;

      // Reject methods this wallet cannot answer, or that belong to another
      // chain's namespace, before any UI opens. JSON-RPC -32601 ("Method not
      // found") is what the WalletKit docs use for unsupported methods.
      if (!isWalletConnectMethodForChain(request?.method, params?.chainId)) {
        logWalletConnectEvent('warn', 'session_request.unsupported_method', {
          method: request?.method,
          chainId: params?.chainId,
          topic,
          requestId: id,
          peerName: peerMeta?.name,
          peerUrl: peerMeta?.url,
        });
        showToast({
          type: 'errorToast',
          title: 'Unsupported request',
          message: `${peerMeta?.name || 'The dApp'} requested ${
            request?.method
          }, which this wallet does not support.`,
        });
        await walletConnect.respondSessionRequest({
          topic,
          response: {
            id,
            jsonrpc: '2.0',
            error: {
              code: -32601,
              message: `Method ${request?.method} not supported`,
              data: {method: request?.method, chainId: params?.chainId},
            },
          },
        });
        return;
      }

      // A session of a hidden wallet is paused: its keys are sealed with its
      // code, so the request is refused before any screen opens (which would
      // also show the hidden wallet's name).
      const sessionWallet = findSessionWallet(
        store.getState(),
        requestSessionData?.pairingTopic,
      );
      if (sessionWallet?.hideSettings?.isHidden) {
        logWalletConnectEvent('info', 'session_request.wallet_hidden', {
          method: request?.method,
          topic,
          requestId: id,
        });
        await walletConnect.respondSessionRequest({
          topic,
          response: {
            id,
            jsonrpc: '2.0',
            error: {code: 4001, message: 'User rejected the request'},
          },
        });
        return;
      }

      // Params the signer could not read the way the screen shows them are
      // answered before any UI opens (JSON-RPC -32602, "Invalid params").
      const paramsError = getWalletConnectParamsError(
        request?.method,
        request?.params,
      );
      if (paramsError) {
        logWalletConnectEvent('warn', 'session_request.invalid_params', {
          method: request?.method,
          chainId: params?.chainId,
          topic,
          requestId: id,
          peerName: peerMeta?.name,
          peerUrl: peerMeta?.url,
        });
        showToast({
          type: 'errorToast',
          title: 'Request not valid',
          message: `${
            peerMeta?.name || 'The dApp'
          } sent a request this wallet could not read.`,
        });
        await walletConnect.respondSessionRequest({
          topic,
          response: {
            id,
            jsonrpc: '2.0',
            error: {
              code: WALLET_CONNECT_INVALID_PARAMS_CODE,
              message: paramsError,
              data: {method: request?.method},
            },
          },
        });
        return;
      }

      if (request?.method === 'wallet_addEthereumChain') {
        // EIP-3085: null on success; only chains this wallet can serve.
        await walletConnect.respondSessionRequest({
          topic,
          response: {
            id,
            jsonrpc: '2.0',
            ...answerAddEthereumChain(request?.params),
          },
        });
      } else if (request?.method === 'wallet_switchEthereumChain') {
        // EIP-3326: null when the session covers the chain, 4902 otherwise.
        await walletConnect.respondSessionRequest({
          topic,
          response: {
            id,
            jsonrpc: '2.0',
            ...answerSwitchEthereumChain(requestSessionData, request?.params),
          },
        });
      } else if (request?.method === 'wallet_getCapabilities') {
        // Without a list the site asks for every network of the session.
        const chainIds =
          request?.params?.[1] ??
          (requestSessionData?.namespaces?.eip155?.chains || []).map(
            chain => `0x${Number(chain.split(':')[1]).toString(16)}`,
          );

        const capabilities = {};
        chainIds.forEach(chainId => {
          // EIP-5792 final: `atomic.status`, not the draft `atomicBatch`.
          // 'ready' (upgradeable via EIP-7702) never applies here. A chain we
          // cannot batch on gets no `atomic` key, which the spec reads as "no
          // batching"; 'unsupported' would promise non-atomic batches.
          capabilities[chainId] = supportsAtomicBatch(chainId)
            ? {atomic: {status: 'supported'}}
            : {};
        });

        await walletConnect.respondSessionRequest({
          topic,
          response: {id, jsonrpc: '2.0', result: capabilities},
        });
      } else if (request?.method === 'wallet_getCallsStatus') {
        await walletConnect.respondSessionRequest({
          topic,
          response: {
            id,
            jsonrpc: '2.0',
            ...(await answerGetCallsStatus(topic, request)),
          },
        });
      } else if (request?.method === 'hedera_getNodeAddresses') {
        // HIP-820 read-only method: no signature, nothing to approve.
        const {
          HederaChain,
        } = require('dok-wallet-blockchain-networks/cryptoChain/chains/HederaChain');
        const result = await HederaChain().getNodeAddresses({
          network: params?.chainId?.split(':')?.[1],
        });
        await walletConnect.respondSessionRequest({
          topic,
          response: {id, jsonrpc: '2.0', result},
        });
      } else if (sendCallsError) {
        logWalletConnectEvent('warn', 'session_request.send_calls_rejected', {
          chainId: params?.chainId,
          topic,
          requestId: id,
          code: sendCallsError.code,
        });
        await walletConnect.respondSessionRequest({
          topic,
          response: {id, jsonrpc: '2.0', error: sendCallsError},
        });
      } else if (
        store.getState()?.walletConnect?.transactionRequestData?.id === id &&
        store.getState()?.walletConnect?.transactionRequestData?.topic === topic
      ) {
        // Redelivery of the request already on screen (relay reconnect);
        // the modal is showing it, nothing to do.
      } else if (store.getState()?.walletConnect?.transactionModalVisible) {
        // One request on screen at a time. Letting a second one replace the
        // pending request would let a dApp swap what the user is about to
        // approve; the approval is bound to the request it was reviewed on.
        // -32002 (EIP-1474 "resource unavailable") is what wallets answer
        // when a request is already pending.
        logWalletConnectEvent('warn', 'session_request.busy_rejected', {
          method: request?.method,
          chainId: params?.chainId,
          topic,
          requestId: id,
          peerName: peerMeta?.name,
        });
        await walletConnect.respondSessionRequest({
          topic,
          response: {
            id,
            jsonrpc: '2.0',
            error: {
              code: -32002,
              message: 'A request is already pending in the wallet',
              data: {method: request?.method, chainId: params?.chainId},
            },
          },
        });
      } else if (
        sessionWallet &&
        !isRequestFromStoredSession(
          store.getState(),
          `${requestSessionData?.pairingTopic}`,
          topic,
        )
      ) {
        // The wallet that would sign holds this pairing under another
        // session (installs from before one session per pairing): answered
        // before any screen opens. The request screen checks it again.
        logWalletConnectEvent('warn', 'session_request.session_mismatch', {
          method: request?.method,
          chainId: params?.chainId,
          topic,
          requestId: id,
        });
        showToast({
          type: 'errorToast',
          title: 'Wrong account',
          message: WALLET_CONNECT_WRONG_ACCOUNT_MESSAGE,
        });
        await walletConnect.respondSessionRequest({
          topic,
          response: {
            id,
            jsonrpc: '2.0',
            error: {code: 5000, message: WALLET_CONNECT_WRONG_ACCOUNT_MESSAGE},
          },
        });
      } else {
        const {pairingTopic} = requestSessionData;
        const sessionId = pairingTopic + '';
        store.dispatch(
          setWalletConnectTransactionData({
            sessionId,
            topic,
            // Only method and params: other fields the site puts in the
            // request (a `sessionId` or `topic` of its session with another
            // wallet) must not pick the wallet that signs.
            method: request?.method,
            params: request?.params,
            sessionData: requestSessionData,
            peerMeta,
            id,
            chainId: params?.chainId,
            // Verified per request: the badge reflects this request's origin.
            verifyContext,
          }),
        );
      }
    } catch (e) {
      console.error('Error in onSessionRequest', e);
      logWalletConnectEvent('error', 'session_request.handler_error', {
        method: request?.method,
        chainId: params?.chainId,
        topic,
        requestId: id,
        message: e?.message,
      });
      if (AUTO_ANSWERED_METHODS.has(request?.method)) {
        try {
          await walletConnect.respondSessionRequest({
            topic,
            response: {
              id,
              jsonrpc: '2.0',
              error: {
                code: -32603,
                message: getSiteErrorMessage(e, 'Internal error'),
                data: {method: request?.method, chainId: params?.chainId},
              },
            },
          });
        } catch (replyError) {
          // The relay itself is failing; the handler error is already logged.
          logWalletConnectEvent('error', 'session_request.error_reply_failed', {
            method: request?.method,
            chainId: params?.chainId,
            topic,
            requestId: id,
            message: replyError?.message,
          });
        }
      }
    }
  };

  // A session ended (the dApp disconnected, or it expired): drop it from
  // whichever wallet holds it and close its request if that is on screen.
  // Prompts and requests of other dApps stay as they are.
  const onSessionEnded = (event, name) => {
    try {
      const {topic} = event || {};
      logWalletConnectEvent('info', name, {topic});
      issuedBatches.delete(topic);
      store.dispatch(closeWalletConnectRequestForTopic(topic));
      allStoredSessions().forEach(stored => {
        if (stored.topic === topic && stored.sessionId) {
          store.dispatch(removeWalletConnectSession(stored.sessionId));
        }
      });
      reconcileWalletConnectSessions();
    } catch (e) {
      console.error('error in delete wallet connect session', e);
    }
  };
  const onSessionDelete = event => onSessionEnded(event, 'session_delete');
  const onSessionExpire = event => onSessionEnded(event, 'session_expire');

  walletConnect.on(WALLETCONNECT_EVENT.SESSION_PROPOSAL, onSessionProposal);

  walletConnect.on(WALLETCONNECT_EVENT.SESSION_REQUEST, onSessionRequest);

  walletConnect.on(WALLETCONNECT_EVENT.SESSION_DELETE, onSessionDelete);

  // Expiry is reported by the sign client underneath WalletKit.
  const signEvents = walletConnect.engine?.signClient?.events;
  signEvents?.on?.(WALLETCONNECT_EVENT.SESSION_EXPIRE, onSessionExpire);

  subscribedClient = walletConnect;
  subscribedHandlers = {
    onSessionProposal,
    onSessionRequest,
    onSessionDelete,
    onSessionExpire,
    signEvents,
  };
};
