import {isBitcoinChain} from 'dok-wallet-blockchain-networks/helper';

const NOTHING_PICKED = Object.freeze({
  selectedUTXOs: undefined,
  selectedUTXOsValue: undefined,
});

/**
 * The Bitcoin coins picked by hand ({selectedUTXOs, selectedUTXOsValue}), but
 * only when all of them are on addresses of `coin`. A link, a code or a change
 * of the wallet can open another send form while a choice is still stored.
 */
export const getPickedUtxos = (coin, transferData) => {
  const {selectedUTXOs, selectedUTXOsValue} = transferData || {};
  if (
    !isBitcoinChain(coin?.chain_name) ||
    !Array.isArray(selectedUTXOs) ||
    !selectedUTXOs.length
  ) {
    return NOTHING_PICKED;
  }
  const own = new Set([
    coin.address,
    ...(coin.deriveAddresses || []).map(item => item?.address),
  ]);
  return selectedUTXOs.every(
    utxo => utxo?.fromAddress && own.has(utxo.fromAddress),
  )
    ? {selectedUTXOs, selectedUTXOsValue}
    : NOTHING_PICKED;
};
