/*
 * What the signer needs of each coin it spends, in the one shape all providers
 * answer: {txid, vout, value} with `scriptpubkey` (segwit) or `txhash`, the
 * bytes of the previous transaction. Matched by transaction id and output
 * number, never by the place in a list: two coins can come from one
 * transaction, and a provider answers such a transaction once.
 */
export const uniqueTxids = coins => [...new Set(coins.map(({txid}) => txid))];

export const isOutputOfCoin = (coin, {value, address}) =>
  Number(value) === Number(coin.value) &&
  address?.toLowerCase() === coin.fromAddress?.toLowerCase();

/**
 * @param coins {txid, vout, value, fromAddress}
 * @param findOutput coin → {scriptpubkey} (empty for a legacy coin), or
 *   nothing when the provider does not know the coin
 * @param fetchHex async txid → the bytes of the transaction
 */
export const collectCoinDetails = async ({coins, findOutput, fetchHex}) => {
  const known = coins.flatMap(coin => {
    const output = findOutput(coin);
    return output ? [{coin, scriptpubkey: output.scriptpubkey}] : [];
  });
  const hexByTxid = new Map(
    await Promise.all(
      uniqueTxids(
        known.filter(item => !item.scriptpubkey).map(item => item.coin),
      ).map(async txid => [txid, await fetchHex(txid)]),
    ),
  );
  return known.flatMap(({coin: {txid, value, vout}, scriptpubkey}) => {
    if (scriptpubkey) {
      return [{txid, value, vout, scriptpubkey}];
    }
    const txhash = hexByTxid.get(txid);
    return txhash && typeof txhash === 'string'
      ? [{txid, value, vout, txhash}]
      : [];
  });
};
