// Keeps the vault blob in step with the in-memory wallets slice.
//
// A redux listener watches every `wallets/*` action that changes `allWallets`,
// extracts the secrets payload and writes it to the vault:
//   - immediately for the actions that create new key material (a kill
//     between the stripped `persist:wallets` write and the vault write would
//     otherwise persist a wallet without its key — spec §12.3.4);
//   - debounced for everything else (balance refreshes touch allWallets
//     constantly but never change the payload; the string compare skips them).
// `wallets/resetWallet` empties the vault but keeps it (the web "Reset
// Wallet" flow keeps the account and creates new wallets right after);
// `auth/logOutSuccess` — dispatched only when the account itself goes (Forgot,
// Delete Account, too many failed attempts) — destroys it. A non-empty payload
// while the vault is locked is reported (`vault.write_while_locked`) and
// dropped.
//
// Both apps add `middleware` to their store and call `flush()` when going to
// background / on pagehide, next to `persistor.flush()`.
import {createListenerMiddleware} from '@reduxjs/toolkit';
import {captureError} from 'services/logger';
import * as vault from './vault';
import {
  extractVaultPayload,
  vaultPayloadHasSecrets,
} from '../redux/wallets/walletSecrets';

export const VAULT_SYNC_DEBOUNCE_MS = 500;
// A failed vault write keeps its snapshot dirty and retries with doubling
// delay (starting at the debounce) up to this cap; flush() and the next
// wallets change retry it sooner. Dropping it would leave `persist:wallets`
// holding a stripped wallet whose keys never reached the vault.
export const VAULT_SYNC_MAX_RETRY_MS = 30000;

export const IMMEDIATE_VAULT_WRITE_ACTIONS = Object.freeze([
  // A delete reaches the vault at once, so a restart right after it cannot
  // leave the deleted wallet's keys behind.
  'wallets/deleteWallet',
  'wallets/createWallet/fulfilled',
  'wallets/createWalletsBatch/fulfilled',
  'wallets/addToken/fulfilled',
  'wallets/addCoinGroup/fulfilled',
  'wallets/addOrToggleCoinInWallet/fulfilled',
  'wallets/addEVMAndTronDeriveAddresses/fulfilled',
  'wallets/add50AddressesOnCurrentCoin/fulfilled',
  'wallets/addCustomDeriveAddress/fulfilled',
  'wallets/setWalletHideSettings',
]);

const RESET_ACTION = 'wallets/resetWallet';
const LOGOUT_ACTION = 'auth/logOutSuccess';

// The only actions that may make a wallet's keys disappear from the vault:
// the user deleting a wallet, and createWallet's `replace` (every other
// wallet goes). A payload that drops a keyed wallet for any other reason is a
// defect (a reducer emptying allWallets, a partial hydrate) and must never
// overwrite the vault: it is reported and skipped.
export const KEY_DROPPING_ACTIONS = Object.freeze([
  'wallets/deleteWallet',
  RESET_ACTION,
]);
const dropsKeysByDesign = action =>
  KEY_DROPPING_ACTIONS.includes(action?.type) ||
  (action?.type === 'wallets/createWallet/fulfilled' &&
    Boolean(action?.payload?.replace));

const walletHasKeys = entry =>
  Boolean(entry?.phrase) ||
  Boolean(entry?.privateKey) ||
  Object.values(entry?.coins || {}).some(
    coin => coin?.privateKey || coin?.extendedPrivateKey,
  ) ||
  Object.values(entry?.deriveKeys || {}).some(
    family => family && Object.keys(family).length > 0,
  );

const keyedWalletIds = payload =>
  Object.entries(payload?.wallets || {})
    .filter(([, entry]) => walletHasKeys(entry))
    .map(([id]) => id);

/** Wallets that had keys in `previous` and have none (or are gone) in `next`. */
export const droppedKeyedWallets = (previous, next) => {
  const stillKeyed = new Set(keyedWalletIds(next));
  return keyedWalletIds(previous).filter(id => !stillKeyed.has(id));
};

/**
 * `keepUnknownWallets`: read the vault before every write and keep wallets
 * this store has never seen (written by another tab of the same browser
 * profile) instead of dropping their keys. For stores that can run more than
 * once against one vault (the web wallet in several tabs).
 */
export const createVaultSync = ({
  debounceMs = VAULT_SYNC_DEBOUNCE_MS,
  onError = captureError,
  keepUnknownWallets = false,
} = {}) => {
  const listener = createListenerMiddleware();
  let lastWritten = null;
  // Wallets the vault holds but the wallet list does not (vaultOnlyWallets):
  // added to every write until the list has them again.
  let carried = {};
  let timer = null;
  // The newest snapshot waiting for the debounce / retry timer, or null.
  let pending = null;
  let retryDelayMs = debounceMs;
  let chain = Promise.resolve();
  // Bumped every time a snapshot is taken from the store (or reset/logout
  // supersedes everything). A failed write may only re-arm its own snapshot
  // while that snapshot is still the newest one: a stale retry landing after
  // a reset or a newer write would put old key material back into the vault.
  let revision = 0;

  const takeSnapshot = (allWallets, action) => ({
    wallets: allWallets,
    rev: ++revision,
    action,
  });
  const takePending = () => {
    const snapshot = pending;
    pending = null;
    return snapshot;
  };

  const enqueue = task => {
    chain = chain.then(task, task);
    return chain;
  };

  const cancelTimer = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const armTimer = delayMs => {
    cancelTimer();
    timer = setTimeout(() => {
      timer = null;
      enqueue(writeNow(takePending()));
    }, delayMs);
  };

  const writeNow = snapshot => async () => {
    const payload = extractVaultPayload(snapshot.wallets);
    for (const [id, entry] of Object.entries(carried)) {
      if (payload.wallets[id]) {
        // The list has it again: the list's copy is the one kept from now
        // on, so a later delete of that wallet really removes its keys.
        delete carried[id];
      } else {
        payload.wallets[id] = entry;
      }
    }
    const serialized = JSON.stringify(payload);
    if (serialized === lastWritten) {
      return;
    }
    if (!vault.isUnlocked()) {
      // Before login the wallets slice holds the persisted, secret-stripped
      // wallets, and startup housekeeping (privacy-mode addresses, hidden
      // wallet reassignment, client ids) touches them. That is expected and
      // carries nothing to vault. Only actual key material appearing while
      // locked is a defect worth a report. Checked before the key-drop guard:
      // a locked vault is never written, and a lock that strips the secrets
      // from memory (web lockSession, rollbackUnlock) is not a key drop.
      if (vaultPayloadHasSecrets(payload)) {
        onError(new Error('Vault write attempted while locked'), {
          tags: {area: 'vault', op: 'write_while_locked'},
          extra: {wallets: Object.keys(payload.wallets).length},
        });
      }
      return;
    }
    // Guard against losing keys: compare with what the vault last held. The
    // last written payload is known after any write or markSynced; before
    // that (first write of a session) the vault itself is read.
    // A failed read must not skip the guard: the write waits for a retry.
    let previous = null;
    if (lastWritten) {
      previous = JSON.parse(lastWritten);
    } else {
      try {
        previous = await vault.readSecrets();
      } catch (error) {
        onError(error, {
          tags: {area: 'vault', op: 'read_baseline'},
          extra: {retryInMs: retryDelayMs},
        });
        keepDirty(snapshot);
        return;
      }
    }
    if (keepUnknownWallets) {
      // Another tab may have written since: wallets it added (in the vault,
      // never in this store) are kept, now and in every later write.
      let stored = previous;
      if (lastWritten) {
        try {
          stored = await vault.readSecrets();
        } catch (error) {
          onError(error, {
            tags: {area: 'vault', op: 'read_current'},
            extra: {retryInMs: retryDelayMs},
          });
          keepDirty(snapshot);
          return;
        }
      }
      for (const [id, entry] of Object.entries(stored?.wallets || {})) {
        if (!payload.wallets[id] && !previous?.wallets?.[id]) {
          carried[id] = entry;
          payload.wallets[id] = entry;
        }
      }
    }
    const dropped = previous ? droppedKeyedWallets(previous, payload) : [];
    if (dropped.length && !dropsKeysByDesign(snapshot.action)) {
      onError(new Error('Vault write would drop wallet keys'), {
        tags: {area: 'vault', op: 'write_refused_key_drop'},
        extra: {
          action: snapshot.action?.type ?? null,
          dropped: dropped.length,
          kept: keyedWalletIds(payload).length,
        },
      });
      return;
    }
    try {
      await vault.saveSecrets(payload);
      lastWritten = JSON.stringify(payload);
      retryDelayMs = debounceMs;
    } catch (error) {
      onError(error, {
        tags: {area: 'vault', op: 'save_secrets'},
        extra: {retryInMs: retryDelayMs},
      });
      keepDirty(snapshot);
    }
  };

  // Stay dirty, unless a newer snapshot (or a reset) was taken meanwhile:
  // that one supersedes this write and must not be overwritten by a retry of
  // it. Otherwise retry with backoff; flush() also picks it up.
  const keepDirty = snapshot => {
    if (snapshot.rev === revision) {
      pending = snapshot;
      if (!timer) {
        armTimer(retryDelayMs);
      }
    }
    retryDelayMs = Math.min(retryDelayMs * 2, VAULT_SYNC_MAX_RETRY_MS);
  };

  const schedule = (allWallets, action) => {
    // A debounced snapshot keeps the first key-dropping action that led to
    // it, so a deleteWallet followed by a balance refresh is still allowed.
    const carried =
      pending && dropsKeysByDesign(pending.action) ? pending.action : action;
    pending = takeSnapshot(allWallets, carried);
    armTimer(debounceMs);
  };

  listener.startListening({
    predicate: (action, currentState, previousState) =>
      typeof action?.type === 'string' &&
      action.type.startsWith('wallets/') &&
      action.type !== RESET_ACTION &&
      currentState?.wallets?.allWallets !== previousState?.wallets?.allWallets,
    effect: async (action, api) => {
      const allWallets = api.getState().wallets?.allWallets;
      if (IMMEDIATE_VAULT_WRITE_ACTIONS.includes(action.type)) {
        cancelTimer();
        pending = null;
        await enqueue(writeNow(takeSnapshot(allWallets, action)));
      } else {
        schedule(allWallets, action);
      }
    },
  });

  listener.startListening({
    type: RESET_ACTION,
    effect: async () => {
      cancelTimer();
      pending = null;
      lastWritten = null;
      carried = {};
      // The empty payload goes through the same path as any other write so a
      // failure is reported, kept dirty and retried (timer / flush) instead of
      // leaving the old wallets' keys in the blob. Locked → nothing to do,
      // exactly as writeNow decides for a secret-free payload.
      await enqueue(writeNow(takeSnapshot([], {type: RESET_ACTION})));
    },
  });

  listener.startListening({
    type: LOGOUT_ACTION,
    effect: async () => {
      cancelTimer();
      pending = null;
      lastWritten = null;
      carried = {};
      revision += 1; // an in-flight write that fails now has nothing to retry
      await enqueue(async () => {
        try {
          await vault.destroy();
        } catch (error) {
          onError(error, {tags: {area: 'vault', op: 'destroy'}});
        }
      });
    },
  });

  return {
    middleware: listener.middleware,
    /**
     * Write any pending (debounced or previously failed) change now and wait
     * for in-flight writes. Never rejects: a failure is reported through
     * onError and the snapshot stays dirty for the next flush / retry.
     * Resolves true when nothing is left dirty (every write landed), false
     * when a write failed and its snapshot is still pending, so callers that
     * must not proceed over an unwritten vault (the orphan legacy migration)
     * can tell.
     */
    flush: async () => {
      if (pending) {
        cancelTimer();
        await enqueue(writeNow(takePending()));
      }
      await chain;
      return pending === null;
    },
    /**
     * After unlock+hydrate: the vault already holds this payload.
     * `carryForward`: vault entries missing from the wallet list
     * ({clientId: entry}), kept in every write until the list has them.
     */
    markSynced: (payload, {carryForward} = {}) => {
      lastWritten = JSON.stringify(payload);
      carried = {...(carryForward || {})};
    },
    /** Force the next write regardless of the last one (tests, migration). */
    reset: () => {
      cancelTimer();
      pending = null;
      lastWritten = null;
      carried = {};
      revision += 1;
    },
  };
};
