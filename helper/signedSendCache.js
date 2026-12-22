/*
 * Remembers the signed transaction of a send that ended without a clear
 * answer, by what was being sent. Pressing Send again then submits the same
 * signed transaction instead of signing a second payment: a ledger applies
 * one sequence number once, so the same bytes can never pay twice.
 * The chain code decides when an entry is finished (landed, or can no longer
 * land) and removes it; this only stores, and never forgets one by itself: a
 * forgotten payment would be signed again. "Can no longer land" is read from
 * the local clock, never from a node's ledger number alone: Stellar waits for
 * the time bound, XRP for the time its last ledger takes to close (and the
 * node must agree).
 *
 * The same payment can be sent again while an earlier send of it still waits
 * for its answer. So a stored copy is never replaced (`keep`), and a send
 * removes only the copy it worked with (`delete`), never a newer one.
 * Two such sends share one entry, so what one of them must know about the
 * other (`sends`, how often the bytes were submitted) is kept on the entry.
 */
export const createSignedSendCache = () => {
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
    // Stores a signed copy and returns the one to send: the stored one when
    // another send of this payment was first.
    keep: (key, entry) => {
      if (entries.has(key)) {
        return entries.get(key);
      }
      entries.set(key, entry);
      return entry;
    },
    delete: (key, entry) => {
      if (entries.get(key) === entry) {
        entries.delete(key);
      }
    },
    clear: () => entries.clear(),
    get size() {
      return entries.size;
    },
  };
};
