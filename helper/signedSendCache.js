/*
 * Remembers the signed transaction of a send that ended without a clear
 * answer, by what was being sent. Pressing Send again then submits the same
 * signed transaction instead of signing a second payment: a ledger applies
 * one sequence number once, so the same bytes can never pay twice.
 * The chain code decides when an entry is finished (landed, or can no longer
 * land) and removes it; this only stores, with a small cap. "Can no longer
 * land" is read from the local clock, never from a node's ledger number
 * alone: Stellar waits for the time bound, XRP for the time its last ledger
 * takes to close (and the node must agree).
 */
export const createSignedSendCache = (limit = 20) => {
  const entries = new Map();
  return {
    // One key per distinct payment: the same parts give the same key.
    keyOf: parts =>
      JSON.stringify(
        parts.map(part =>
          part === undefined || part === null ? null : String(part),
        ),
      ),
    get: key => entries.get(key),
    set: (key, value) => {
      entries.delete(key);
      entries.set(key, value);
      if (entries.size > limit) {
        entries.delete(entries.keys().next().value);
      }
    },
    delete: key => entries.delete(key),
    clear: () => entries.clear(),
    get size() {
      return entries.size;
    },
  };
};
