/*
 * A Tron transaction with an edited raw_data (the approval amount, see
 * walletConnectApprovalEdit) needs a raw_data_hex and txID that match it:
 * TronWeb's trx.sign refuses anything else. Both come from TronWeb's own
 * encoder. The original must already round-trip through that encoder (JSON →
 * its own raw_data_hex and txID): then the rebuilt hex differs from the dApp's
 * only where raw_data was edited, and a field the encoder does not know cannot
 * be dropped silently.
 */
import {utils} from 'tronweb';

const mismatch = () =>
  Object.assign(
    new Error('The Tron transaction does not match its own raw_data_hex.'),
    {field: 'tron_mismatch'},
  );

const roundTrips = tx => {
  try {
    return utils.transaction.txCheck(tx) === true;
  } catch (e) {
    return false;
  }
};

/** `original` with `rawData`, a matching raw_data_hex and txID, unsigned. */
export const rebuildTronTransaction = (original, rawData) => {
  if (!roundTrips(original)) {
    throw mismatch();
  }
  let pb;
  try {
    pb = utils.transaction.txJsonToPb({...original, raw_data: rawData});
  } catch (e) {
    throw mismatch();
  }
  const {signature, ...unsigned} = original;
  return {
    ...unsigned,
    raw_data: rawData,
    raw_data_hex: utils.transaction.txPbToRawDataHex(pb),
    txID: utils.transaction.txPbToTxID(pb).replace(/^0x/, ''),
  };
};
