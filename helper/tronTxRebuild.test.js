/**
 * A Tron transaction whose raw_data was edited (the approval amount) gets a
 * raw_data_hex and txID that match it, through TronWeb's own encoder; a
 * transaction whose JSON does not match its own hex is never rebuilt.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/tronTxRebuild.test.js
 */
import {utils} from 'tronweb';
import {rebuildTronTransaction} from 'dok-wallet-blockchain-networks/helper/tronTxRebuild';
import {withApprovalAmount} from 'dok-wallet-blockchain-networks/helper/walletConnectApprovalEdit';

const SPENDER_WORD =
  '000000000000000000000000ad0d8b54b3b8a1b6c3f3d0b9e0e7c0f1a2b3c4d5';
const word = amount => amount.toString(16).padStart(64, '0');

const rawData = (amount = 2n ** 256n - 1n) => ({
  contract: [
    {
      type: 'TriggerSmartContract',
      parameter: {
        type_url: 'type.googleapis.com/protocol.TriggerSmartContract',
        value: {
          owner_address: 'TJCo98saj6WND61g1uuKwJ9GMWMT9WkJFo',
          contract_address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
          data: `095ea7b3${SPENDER_WORD}${word(amount)}`,
        },
      },
    },
  ],
  ref_block_bytes: '4a1b',
  ref_block_hash: '0123456789abcdef',
  expiration: 1900000060000,
  fee_limit: 100000000,
  timestamp: 1900000000000,
});

// A transaction as a dApp sends it: hex and id from the same encoder.
const signable = raw => {
  const tx = {visible: true, raw_data: raw};
  const pb = utils.transaction.txJsonToPb(tx);
  return {
    ...tx,
    raw_data_hex: utils.transaction.txPbToRawDataHex(pb),
    txID: utils.transaction.txPbToTxID(pb).replace(/^0x/, ''),
  };
};

describe('rebuildTronTransaction', () => {
  it('gives the edited raw_data a matching raw_data_hex and txID', () => {
    const original = signable(rawData());
    const edited = withApprovalAmount(
      {method: 'tron_signTransaction', tronTx: original},
      5000000n,
    );
    const rebuilt = rebuildTronTransaction(original, edited.raw_data);
    expect(utils.transaction.txCheck(rebuilt)).toBe(true);
    expect(rebuilt).toEqual(signable(rawData(5000000n)));
    expect(rebuilt.txID).not.toBe(original.txID);
  });

  it('changes only the amount bytes of raw_data_hex', () => {
    const original = signable(rawData());
    const edited = withApprovalAmount(
      {method: 'tron_signTransaction', tronTx: original},
      5000000n,
    );
    const rebuilt = rebuildTronTransaction(original, edited.raw_data);
    const before = original.raw_data_hex.toLowerCase();
    const after = rebuilt.raw_data_hex.toLowerCase();
    expect(after).toHaveLength(before.length);
    expect(after.replace(word(5000000n), '')).toBe(
      before.replace(word(2n ** 256n - 1n), ''),
    );
  });

  it('refuses a transaction whose JSON does not match its own hex', () => {
    const original = {
      ...signable(rawData()),
      raw_data: {...rawData(), fee_limit: 5},
    };
    expect(() => rebuildTronTransaction(original, rawData(1n))).toThrow(
      expect.objectContaining({field: 'tron_mismatch'}),
    );
  });

  it('refuses a transaction it cannot encode', () => {
    expect(() =>
      rebuildTronTransaction({raw_data: {contract: []}}, rawData(1n)),
    ).toThrow(expect.objectContaining({field: 'tron_mismatch'}));
  });
});
