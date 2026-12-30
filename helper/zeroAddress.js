/**
 * Whether an address consists of zeros only. It is well-formed on most
 * networks, and what a program shows when a field was never filled in, but
 * nobody has its key: money sent there is lost. `bytes` is what the network's
 * own library reads from the address.
 */
export const isAllZero = bytes =>
  !!bytes?.length && Array.from(bytes).every(byte => byte === 0);
