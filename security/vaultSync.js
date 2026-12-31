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
import {
  adoptSealedWallets,
  applyHiddenWalletsToPayload,
  closeWallet,
  entryHasKeys,
  forgetWallet,
  holdsStoredCopy,
  isWalletKeyOpen,
  isWalletSealed,
  resealWallet,
  resetHiddenWalletVault,
} from 'dok-wallet-blockchain-networks/security/hiddenWalletVault';
import {createListenerMiddleware} from '@reduxjs/toolkit';
import {captureError} from 'services/logger';
import {closeWalletToasts, showToast} from 'utils/toast';
import {withoutVaultWallets} from './vaultOnlyWallets';
import * as vault from './vault';
import {
  extractVaultPayload,
  vaultPayloadHasSecrets,
} from '../redux/wallets/walletSecrets';
import {getUnaddedScanWalletId} from '../redux/wallets/keyCopies';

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
  // A code still in the vault hides the wallet again at the next sign-in.
  'wallets/clearWalletHideSettings',
]);

const RESET_ACTION = 'wallets/resetWallet';
// Actions after which a wallet may be hidden again.
const HIDING_ACTIONS = Object.freeze([
  'wallets/setWalletHideSettings',
  'wallets/setWalletRevealed',
  'wallets/setCurrentWalletClientId',
  'wallets/rehideWalletsOnBackground',
  'wallets/reassignCurrentWalletIfHidden',
]);
const FORGET_ACTIONS = Object.freeze([
  'wallets/clearWalletHideSettings',
  'wallets/deleteWallet',
]);
const CODE_ACTIONS = Object.freeze([
  'wallets/setWalletHideSettings',
  'wallets/clearWalletHideSettings',
]);
// walletsSlice.clearWalletKeys (by type: this module does not import the
// slice).
const CLEAR_KEYS_ACTION = 'wallets/clearWalletKeys';
const FORGET_SCAN_ACTION = 'wallets/clearLastCoinScanData';
const LOGOUT_ACTION = 'auth/logOutSuccess';

// All addresses of each coin: the copy can be of one chosen earlier.
const addressesOf = wallet =>
  (wallet?.coins || [])
    .flatMap(coin => [coin, ...(coin?.deriveAddresses || [])])
    .map(item => item?.address)
    .filter(Boolean);

// For copies of a coin that do not name their wallet (the open payment): the
// addresses of `wallets` that no other open wallet has. Two wallets can share a
// phrase, and a payment of the one that stays must keep its key.
const addressesOnlyIn = (wallets, state) => {
  const ids = wallets.map(wallet => wallet.clientId);
  const kept = new Set(
    (state.wallets?.allWallets || [])
      .filter(
        wallet =>
          !ids.includes(wallet?.clientId) && !wallet?.hideSettings?.isHidden,
      )
      .flatMap(addressesOf),
  );
  return [...new Set(wallets.flatMap(addressesOf))].filter(
    address => !kept.has(address),
  );
};

// Only the user may make a wallet's keys disappear from the vault: by deleting
// a wallet, by createWallet's `replace` (every other wallet goes) or by a
// reset. A payload that drops a keyed wallet for any other reason is a defect
// (a reducer emptying allWallets, a partial hydrate) and must never overwrite
// the vault: it is reported and skipped.
const removedWalletIds = (action, previousState) => {
  switch (action?.type) {
    case 'wallets/deleteWallet':
      return [action.payload];
    case 'wallets/createWallet/fulfilled':
      return action.payload?.replace
        ? (previousState?.wallets?.allWallets || []).map(w => w?.clientId)
        : [];
    default:
      return [];
  }
};

const showKeysNotSaved = () =>
  showToast({
    type: 'errorToast',
    title: 'Wallet keys not saved',
    message:
      'Your device could not save the keys of your wallets. Write down the recovery phrase of any new wallet before you close the app.',
  });

const walletHasKeys = entry =>
  Boolean(entry?.phrase) ||
  Boolean(entry?.privateKey) ||
  Object.values(entry?.coins || {}).some(
    coin => coin?.privateKey || coin?.extendedPrivateKey,
  ) ||
  Object.values(entry?.deriveKeys || {}).some(
    family => family && Object.keys(family).length > 0,
  );

// A hidden wallet's keys are in its sealed copy: it still counts as keyed.
const keyedWalletIds = payload => [
  ...new Set([
    ...Object.entries(payload?.wallets || {})
      .filter(([, entry]) => walletHasKeys(entry))
      .map(([id]) => id),
    ...Object.keys(payload?.sealed || {}),
  ]),
];

/** Wallets that had keys in `previous` and have none (or are gone) in `next`. */
export const droppedKeyedWallets = (previous, next) => {
  const stillKeyed = new Set(keyedWalletIds(next));
  return keyedWalletIds(previous).filter(id => !stillKeyed.has(id));
};

const codeOf = (payload, id) =>
  payload?.wallets?.[id]?.hideSettings?.secretCodeHash ?? null;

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
  // What the vault last held (with hidden wallets' sealed copies), for the
  // key-drop guard; and the plain payload it came from, to skip a write
  // when nothing changed.
  let lastWritten = null;
  let lastPlain = null;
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
  // Wallets the user has removed ({clientId: revision}): the vault may lose
  // their keys, now or in any later write when this one fails. Until a write
  // without them is saved (one that is in the vault after that was restored in
  // another tab), or the list has such a wallet again.
  const removed = new Map();
  // Hidden wallets whose code another tab changed or took away: until the next
  // sign-in this tab knows only the old one.
  const othersCode = new Set();
  // Those this tab gave a code, or took it away (null), and the vault does not
  // know yet ({clientId: secretCodeHash}).
  const ownCode = new Map();
  // The revision of a "Reset Wallet" the vault does not hold yet: until then
  // nothing that is in the vault is kept.
  let resetRevision = null;
  // The user has been told that keys are not saved (once, until they are).
  let isUserTold = false;

  const startOver = () => {
    removed.clear();
    othersCode.clear();
    ownCode.clear();
    resetRevision = null;
    isUserTold = false;
  };
  const tellUser = () => {
    if (!isUserTold) {
      isUserTold = true;
      showKeysNotSaved();
    }
  };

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
    let payload = extractVaultPayload(snapshot.wallets);
    for (const [id, rev] of removed) {
      if (payload.wallets[id] && snapshot.rev > rev) {
        removed.delete(id);
      }
    }
    for (const [id, entry] of Object.entries(carried)) {
      if (payload.wallets[id]) {
        // The list has it again: the list's copy is the one kept from now
        // on, so a later delete of that wallet really removes its keys.
        delete carried[id];
      } else {
        payload.wallets[id] = entry;
      }
    }
    const plainSerialized = JSON.stringify(payload);
    if (plainSerialized === lastPlain) {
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
    if (resetRevision !== null) {
      // Everything in the vault goes.
    } else if (lastWritten) {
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
    if (keepUnknownWallets && resetRevision === null) {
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
      // Nothing of a removed wallet is taken back, its sealed copy included.
      stored = withoutVaultWallets(
        stored,
        [...removed.keys()].filter(id => !payload.wallets[id]),
      );
      for (const [id, entry] of Object.entries(stored?.wallets || {})) {
        if (!payload.wallets[id] && !previous?.wallets?.[id]) {
          carried[id] = entry;
          payload.wallets[id] = entry;
        } else if (
          // Listed here without keys (this tab signed in before the other one
          // had saved them): its keys stay. A hidden wallet has its keys in
          // the sealed copy.
          payload.wallets[id] &&
          !walletHasKeys(payload.wallets[id]) &&
          walletHasKeys(entry) &&
          !isWalletSealed(id) &&
          !stored.sealed?.[id]
        ) {
          payload.wallets[id] = entry;
        }
      }
      for (const id of Object.keys(stored?.wallets || {})) {
        const isChanged =
          previous?.wallets?.[id] &&
          codeOf(stored, id) !== codeOf(previous, id);
        // A code given (or taken away) here since then counts, not the other
        // tab's: check values and sealed copy must come from one tab.
        if (isChanged && !othersCode.has(id) && !ownCode.has(id)) {
          othersCode.add(id);
          // This tab's copy opens with the old code.
          forgetWallet(id);
        }
        // Without a code any more; its keys here can be newer.
        if (othersCode.has(id) && payload.wallets[id] && !codeOf(stored, id)) {
          const {hideSettings: _oldCode, ...entry} = payload.wallets[id];
          payload.wallets[id] = entryHasKeys(entry)
            ? entry
            : stored.wallets[id];
        }
        // The copy in the vault opens with the other tab's code.
        if (ownCode.has(id)) {
          const {[id]: _oldCopy, ...others} = stored.sealed || {};
          stored = {...stored, sealed: others};
        }
      }
      // Sealed copies another tab wrote are kept as well.
      adoptSealedWallets(stored, lastWritten ? previous : null);
      // A sealed copy opens only with its own code, so it is written with
      // the check values stored next to it: this tab may still show the
      // wallet as not hidden, or know only the code from before. Its keys
      // are in the sealed copy.
      for (const [id, entry] of Object.entries(stored?.wallets || {})) {
        if (
          payload.wallets[id] &&
          entry?.hideSettings &&
          holdsStoredCopy(id, stored)
        ) {
          payload.wallets[id] = {hideSettings: entry.hideSettings};
        }
      }
    }
    // Hidden wallets: re-seal the revealed ones, keep only the sealed copy
    // of the hidden ones (security/hiddenWalletVault).
    payload = await applyHiddenWalletsToPayload(payload);
    const dropped = previous
      ? droppedKeyedWallets(previous, payload).filter(id => !removed.has(id))
      : [];
    if (dropped.length) {
      onError(new Error('Vault write would drop wallet keys'), {
        tags: {area: 'vault', op: 'write_refused_key_drop'},
        extra: {
          action: snapshot.action?.type ?? null,
          dropped: dropped.length,
          kept: keyedWalletIds(payload).length,
        },
      });
      tellUser();
      return;
    }
    try {
      await vault.saveSecrets(payload);
      lastWritten = JSON.stringify(payload);
      lastPlain = plainSerialized;
      for (const id of [...removed.keys()]) {
        if (!payload.wallets[id]) {
          removed.delete(id);
        }
      }
      for (const [id, code] of [...ownCode]) {
        if (codeOf(payload, id) === code) {
          ownCode.delete(id);
        }
      }
      if (resetRevision !== null && snapshot.rev >= resetRevision) {
        resetRevision = null;
      }
      retryDelayMs = debounceMs;
      isUserTold = false;
    } catch (error) {
      onError(error, {
        tags: {area: 'vault', op: 'save_secrets'},
        extra: {retryInMs: retryDelayMs},
      });
      // One failed try is repeated half a second later.
      if (retryDelayMs > debounceMs) {
        tellUser();
      }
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
    pending = takeSnapshot(allWallets, action);
    armTimer(debounceMs);
  };

  // First of all listeners, so the write this action starts knows about it.
  listener.startListening({
    predicate: (action, currentState, previousState) =>
      removedWalletIds(action, previousState).length > 0,
    effect: (action, api) => {
      for (const id of removedWalletIds(action, api.getOriginalState())) {
        removed.set(id, revision);
        delete carried[id];
      }
    },
  });

  listener.startListening({
    predicate: action => CODE_ACTIONS.includes(action?.type),
    effect: ({payload}, api) => {
      const wallet = (api.getState().wallets?.allWallets || []).find(
        item => item?.clientId === payload?.clientId,
      );
      if (wallet) {
        ownCode.set(
          wallet.clientId,
          wallet.hideSettings?.secretCodeHash ?? null,
        );
        othersCode.delete(wallet.clientId);
      }
    },
  });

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

  // Write whatever is pending and wait for every write in flight.
  const settle = async () => {
    if (pending) {
      cancelTimer();
      await enqueue(writeNow(takePending()));
    }
    await chain;
  };

  // A revealed wallet hid itself again (or was hidden): its latest keys are
  // sealed, the writes holding them settle while its wallet key is still
  // open (so they re-seal instead of dropping the sealed copy), and only then
  // do its keys and its wallet key leave memory, in one step: a wallet key
  // left open without the keys would let the next hiding seal nothing.
  listener.startListening({
    predicate: action => HIDING_ACTIONS.includes(action?.type),
    effect: async (action, api) => {
      const wallets = api.getState().wallets?.allWallets || [];
      const closing = wallets.filter(wallet => {
        if (!wallet?.hideSettings?.isHidden) {
          return false;
        }
        if (isWalletKeyOpen(wallet.clientId)) {
          return true;
        }
        // Sealed, with keys in memory but no open wallet key (another tab
        // revealed it): its keys leave memory too; its sealed copy stays.
        return (
          isWalletSealed(wallet.clientId) &&
          entryHasKeys(extractVaultPayload([wallet]).wallets[wallet.clientId])
        );
      });
      if (!closing.length) {
        return;
      }
      const ids = closing.map(wallet => wallet.clientId);
      try {
        for (const wallet of closing) {
          // Without an open key this is a no-op.
          await resealWallet(
            wallet.clientId,
            extractVaultPayload([wallet]).wallets[wallet.clientId],
          );
        }
        await settle();
        const scanned = getUnaddedScanWalletId(api.getState());
        api.dispatch({
          type: CLEAR_KEYS_ACTION,
          payload: {
            clientIds: ids,
            addresses: addressesOnlyIn(closing, api.getState()),
          },
        });
        // After the keys, so that no write of this change holds them.
        if (ids.includes(scanned)) {
          api.dispatch({
            type: FORGET_SCAN_ACTION,
            payload: {clientId: scanned},
          });
        }
      } finally {
        ids.forEach(closeWallet);
      }
      await settle();
    },
  });

  // A message that names a wallet which hides itself (showMissingAddresses in
  // walletsSlice) would show afterwards that there is one: it goes with it,
  // also when the wallet is deleted or web locks.
  listener.startListening({
    predicate: (action, currentState, previousState) =>
      currentState?.wallets?.allWallets !==
        previousState?.wallets?.allWallets ||
      currentState?.wallets?.areKeysCleared !==
        previousState?.wallets?.areKeysCleared,
    effect: (action, api) => {
      const {allWallets, areKeysCleared} = api.getState().wallets || {};
      const open = areKeysCleared
        ? []
        : (allWallets || []).filter(wallet => !wallet?.hideSettings?.isHidden);
      closeWalletToasts({except: open.map(wallet => wallet?.clientId)});
    },
  });

  // No longer hidden (hiding removed) or deleted: its sealed copy goes.
  listener.startListening({
    predicate: action => FORGET_ACTIONS.includes(action?.type),
    effect: (action, api) => {
      const before = api.getOriginalState();
      const clientId =
        action.type === 'wallets/deleteWallet'
          ? action.payload
          : action.payload?.clientId;
      const wallet = (api.getState().wallets?.allWallets || []).find(
        item => item?.clientId === clientId,
      );
      if (clientId && (!wallet || !wallet.hideSettings)) {
        forgetWallet(clientId);
      }
      // Copies of its coins go too. The action itself has only its id.
      const deleted = wallet
        ? null
        : (before.wallets?.allWallets || []).find(
            item => item?.clientId === clientId,
          );
      if (deleted) {
        api.dispatch({
          type: CLEAR_KEYS_ACTION,
          payload: {
            clientIds: [clientId],
            addresses: addressesOnlyIn([deleted], api.getState()),
          },
        });
      }
    },
  });

  listener.startListening({
    type: RESET_ACTION,
    effect: async () => {
      cancelTimer();
      pending = null;
      lastWritten = null;
      lastPlain = null;
      carried = {};
      startOver();
      resetHiddenWalletVault();
      // The empty payload goes through the same path as any other write so a
      // failure is reported, kept dirty and retried (timer / flush) instead of
      // leaving the old wallets' keys in the blob. Locked → nothing to do,
      // exactly as writeNow decides for a secret-free payload.
      const snapshot = takeSnapshot([], {type: RESET_ACTION});
      resetRevision = snapshot.rev;
      await enqueue(writeNow(snapshot));
    },
  });

  listener.startListening({
    type: LOGOUT_ACTION,
    effect: async () => {
      cancelTimer();
      pending = null;
      lastWritten = null;
      lastPlain = null;
      carried = {};
      startOver();
      resetHiddenWalletVault();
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
     * `deleted`: ids the vault still holds and the user has deleted; the next
     * change drops them.
     */
    markSynced: (payload, {carryForward, deleted} = {}) => {
      lastWritten = JSON.stringify(payload);
      // The plain part only: when memory differs from it (a hidden wallet's
      // plain keys left from a write made while it was shown), the next
      // write runs and drops them; otherwise it is skipped as before.
      const {sealed: _sealed, openKeys: _openKeys, ...plain} = payload || {};
      lastPlain = deleted?.length ? null : JSON.stringify(plain);
      carried = {...(carryForward || {})};
      startOver();
      (deleted || []).forEach(id => removed.set(id, revision));
    },
    /** Force the next write regardless of the last one (tests, migration). */
    reset: () => {
      cancelTimer();
      pending = null;
      lastWritten = null;
      lastPlain = null;
      carried = {};
      startOver();
      revision += 1;
    },
  };
};
