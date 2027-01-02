import ECPairFactory from 'ecpair';
import ecc from '@bitcoinerlab/secp256k1';
import * as bitcoin from 'bitcoinjs-lib';
import {toXOnly} from 'bitcoinjs-lib/src/psbt/bip371';
import {config} from 'dok-wallet-blockchain-networks/config/config';
import BigNumber from 'bignumber.js';
import {
  convertToSmallAmount,
  getExplorerTxUrl,
  parseBalance,
  validateNumber,
} from 'dok-wallet-blockchain-networks/helper';
import {
  CHANGE_CHAIN,
  buildAddressByChain,
  derivePrivateKeyForPath,
  ensureEccInit,
  ensureStandardAddresses,
  extendByGapLimit,
  getBitcoinPurpose,
  getLegacyWindowItems,
  getNetworkByChainName,
  getStandardChainItems,
  isKnownBitcoinChain,
  parsePathTail,
  removeLegacyWindowItems,
  shouldPruneLegacyWindow,
  withReportedBalances,
} from 'dok-wallet-blockchain-networks/service/bitcoinHdAddress';
import {BIP32Factory} from 'bip32';
import * as bip39 from 'bip39';
import {
  formatBtc,
  getUnsafePsbtInput,
  resolvePsbtInputs,
} from 'dok-wallet-blockchain-networks/helper/psbtReview';
import {
  isSameBitcoinAddress,
  withBitcoinBalance,
} from 'dok-wallet-blockchain-networks/helper/bitcoinAccount';
import {
  BITCOIN_TRANSFER_ERRORS,
  readBitcoinTransfer,
} from 'dok-wallet-blockchain-networks/helper/bitcoinTransfer';
import {
  computeBitcoinTransferFee,
  getPaymentSize,
} from 'dok-wallet-blockchain-networks/helper/bitcoinNetworkFee';
import {
  refuseFeeAboveShown,
  SITE_FEE_ABOVE_SHOWN_MESSAGE,
} from 'dok-wallet-blockchain-networks/helper/shownFee';
import {
  pickCoins,
  pickCoinsForEstimate,
  splitChange,
  sumCoins,
} from 'dok-wallet-blockchain-networks/helper/bitcoinCoins';
import {isUnusedSegwitAddress} from 'dok-wallet-blockchain-networks/helper/segwitAddress';
import {provePrevouts} from 'dok-wallet-blockchain-networks/helper/bitcoinPrevouts';
import {isMaybeSent} from 'dok-wallet-blockchain-networks/helper/sendErrors';
import {
  fetchBitcoinAddressUsage,
  fetchBitcoinBalances,
  fetchBitcoinTransactionDetails,
  fetchBitcoinUTXO,
  fetchBitcoinTransactions,
  fetchBitcoinTransaction,
  fetchBitcoinRawTransaction,
  broadcastBitcoinTransaction,
  fetchBitcoinFeeRate,
  isAddressUsageScanAvailable,
} from 'dok-wallet-blockchain-networks/service/bitcoinDataSource';
import {requireAmount} from 'dok-wallet-blockchain-networks/helper/requireHistory';

const varuint = require('varuint-bitcoin');

// BIP-137 header flag base (+ recovery id): 39-42 native segwit P2WPKH,
// 35-38 P2SH-P2WPKH, 31-34 P2PKH, 27-30 P2PKH of an old key (WIF 5…), whose
// address is made of the uncompressed public key. BIP-137 has no taproot flag;
// taproot messages use BIP-322.
const BIP137_FLAG_BASE = {
  bitcoin: 39,
  bitcoin_segwit: 35,
  bitcoin_legacy: 31,
};
const UNCOMPRESSED_FLAG_BASE = 27;
const getBip137FlagBase = (chain_name, keyPair) =>
  keyPair.compressed
    ? BIP137_FLAG_BASE[chain_name] ?? 39
    : UNCOMPRESSED_FLAG_BASE;

const OLD_KEY_CHAINS = ['bitcoin_legacy', 'bitcoin_taproot'];
export const OLD_BITCOIN_KEY_MESSAGE =
  'This is an old Bitcoin key. Its money is on an address that starts with 1: choose the network "Bitcoin Legacy" and import it again.';

const firstOf = data => (Array.isArray(data) ? data[0] : data);

const readWif = privateKey => {
  try {
    ensureEccInit();
    return ECPairFactory(ecc).fromWIF(
      privateKey,
      config.BITCOIN_NETWORK_STRING,
    );
  } catch (e) {
    return null;
  }
};

const isTaprootChain = chain_name => chain_name === 'bitcoin_taproot';

// eslint-disable-next-line no-undef
const toXOnlyPubkey = keyPair => toXOnly(Buffer.from(keyPair.publicKey));

// BIP-341 key-path spends sign with the internal key tweaked by
// taggedHash('TapTweak', xonly(P)); the WIF always stores the untweaked key.
const getTaprootSigner = keyPair =>
  keyPair.tweak(bitcoin.crypto.taggedHash('TapTweak', toXOnlyPubkey(keyPair)));

const getSignerForChain = (chain_name, keyPair) =>
  isTaprootChain(chain_name) ? getTaprootSigner(keyPair) : keyPair;

// Extra PSBT input fields the signer needs per address type: P2SH-P2WPKH
// must carry its redeemScript, P2TR its x-only internal key.
const getPsbtInputExtras = (chain_name, keyPair, network) => {
  if (chain_name === 'bitcoin_segwit') {
    return {
      redeemScript: bitcoin.payments.p2sh({
        redeem: bitcoin.payments.p2wpkh({pubkey: keyPair?.publicKey, network}),
      }).redeem.output,
    };
  }
  if (isTaprootChain(chain_name)) {
    return {tapInternalKey: toXOnlyPubkey(keyPair)};
  }
  return {};
};

// bitcoinjs hands taproot inputs to the validator with the 32-byte x-only
// output key and a Schnorr signature; every other input is ECDSA.
const makeSignatureValidator = ECPair => (pubkey, msghash, signature) =>
  pubkey.length === 32
    ? ecc.verifySchnorr(msghash, pubkey, signature)
    : ECPair.fromPublicKey(pubkey).verify(msghash, signature);

const encodeWitnessStack = items =>
  // eslint-disable-next-line no-undef
  Buffer.concat([
    varuint.encode(items.length),
    ...items.flatMap(item => [varuint.encode(item.length), item]),
  ]);

// BIP-340 tagged hash for tags bitcoinjs-lib does not know:
// sha256(sha256(tag) || sha256(tag) || data).
const taggedHash = (tag, data) => {
  // eslint-disable-next-line no-undef
  const tagHash = bitcoin.crypto.sha256(Buffer.from(tag, 'utf8'));
  // eslint-disable-next-line no-undef
  return bitcoin.crypto.sha256(Buffer.concat([tagHash, tagHash, data]));
};

/**
 * BIP-322 "simple" signature for a P2TR address: the serialized witness of
 * to_sign, which spends the virtual to_spend output that commits to the
 * message. Returned as hex: the only caller is bip122 signMessage, whose
 * signature is hex by spec (AppKit decodes it as hex).
 */
const signMessageBip322Simple = ({message, keyPair, address, network}) => {
  const scriptPubKey = bitcoin.address.toOutputScript(address, network);
  const toSpend = new bitcoin.Transaction();
  toSpend.version = 0;
  toSpend.locktime = 0;
  toSpend.addInput(
    // eslint-disable-next-line no-undef
    Buffer.alloc(32, 0),
    0xffffffff,
    0,
    bitcoin.script.compile([
      bitcoin.opcodes.OP_0,
      // eslint-disable-next-line no-undef
      taggedHash('BIP0322-signed-message', Buffer.from(message, 'utf8')),
    ]),
  );
  toSpend.addOutput(scriptPubKey, 0);

  const toSign = new bitcoin.Psbt({network});
  toSign.setVersion(0);
  toSign.setLocktime(0);
  toSign.addInput({
    hash: toSpend.getId(),
    index: 0,
    sequence: 0,
    witnessUtxo: {script: scriptPubKey, value: 0},
    tapInternalKey: toXOnlyPubkey(keyPair),
  });
  toSign.addOutput({
    script: bitcoin.script.compile([bitcoin.opcodes.OP_RETURN]),
    value: 0,
  });
  toSign.signInput(0, getTaprootSigner(keyPair));
  toSign.finalizeAllInputs();
  const [input] = toSign.extractTransaction().ins;
  return encodeWitnessStack(input.witness).toString('hex');
};

// dApp PSBT builders (AppKit Lab's createSignPSBTParams among them) attach
// only a witnessUtxo to every input, whatever the address type. bitcoinjs
// refuses to sign a P2PKH input without the full previous transaction and a
// P2SH-P2WPKH input without its redeemScript, and needs the internal key on
// P2TR inputs, so fill in what our own address type requires before signing.
// The previous transactions come from the same source the send flow uses;
// bitcoinjs then verifies each one hashes to the input's prevout.
const completePsbtInputs = async ({psbtObj, inputs, chain_name, network}) => {
  const missingPrevTx = [];
  inputs.forEach(({index, keyPair, address}) => {
    const input = psbtObj.data.inputs[index];
    if (!input) {
      return;
    }
    const extras = getPsbtInputExtras(chain_name, keyPair, network);
    const missing = Object.fromEntries(
      Object.entries(extras).filter(([field]) => !input[field]),
    );
    if (Object.keys(missing).length) {
      psbtObj.updateInput(index, missing);
    }
    if (chain_name === 'bitcoin_legacy' && !input.nonWitnessUtxo) {
      const txInput = psbtObj.txInputs[index];
      missingPrevTx.push({
        index,
        // eslint-disable-next-line no-undef
        txid: Buffer.from(txInput.hash).reverse().toString('hex'),
        vout: txInput.index,
        address,
      });
    }
  });
  if (!missingPrevTx.length) {
    return;
  }
  const resp = await fetchBitcoinTransactionDetails({
    transaction_data: missingPrevTx.map(({txid, vout, address}) => ({
      txid,
      vout,
      fromAddress: address,
    })),
  });
  const rows = Array.isArray(resp?.data) ? resp.data : [];
  missingPrevTx.forEach(({index, txid, vout}) => {
    const row = rows.find(
      item =>
        item?.txid === txid && Number(item?.vout) === vout && item?.txhash,
    );
    if (!row) {
      throw new Error(
        `PSBT input #${index} spends a legacy (P2PKH) output and needs its previous transaction, which could not be fetched`,
      );
    }
    psbtObj.updateInput(index, {
      // eslint-disable-next-line no-undef
      nonWitnessUtxo: Buffer.from(row.txhash, 'hex'),
    });
  });
};

const getSimpleNetwork = () => config.BITCOIN_NETWORK_STRING;

const getKeyPairAndAddress = (privateKey, chain_name) => {
  ensureEccInit();
  const ECPair = ECPairFactory(ecc);
  const network = getSimpleNetwork();
  const keyPair = ECPair.fromWIF(privateKey, network);
  const address = buildAddressByChain(chain_name, keyPair.publicKey, network);
  return {keyPair, address, network};
};

// The addresses a WalletConnect request may use: the connected one (the key
// the approval carries) and, when the thunk passed `bitcoinAccount`
// (helper/bitcoinAccount), the wallet's other addresses of the same type.
// `keyOf` answers {address, derivePath, privateKey, keyPair} only for an
// address the key really gives, else null.
const openBitcoinAccount = ({privateKey, chain_name, bitcoinAccount}) => {
  // The derive-path and network lookups have no fallback for an unknown name.
  const chainName = isKnownBitcoinChain(chain_name) ? chain_name : 'bitcoin';
  const {address, network} = getKeyPairAndAddress(privateKey, chainName);
  const listed = bitcoinAccount?.addresses;
  const entries =
    listed?.[0]?.address === address
      ? [{...listed[0], privateKey}, ...listed.slice(1)]
      : [{address, privateKey}];
  const keyOf = target => {
    const entry = entries.find(item =>
      isSameBitcoinAddress(item.address, target),
    );
    const wif =
      entry?.privateKey ||
      (entry &&
        derivePrivateKeyForPath({
          chain_name: chainName,
          extendedPrivateKey: bitcoinAccount?.extendedPrivateKey,
          derivePath: entry.derivePath,
        }));
    if (!wif) {
      return null;
    }
    const own = getKeyPairAndAddress(wif, chainName);
    return own.address === entry.address
      ? {
          address: entry.address,
          derivePath: entry.derivePath || getDeriveAddressByChain(chainName),
          privateKey: wif,
          keyPair: own.keyPair,
        }
      : null;
  };
  return {address, chainName, network, entries, keyOf};
};

// The rate a sendTransfer pays: the network's rate times the "Recommended"
// multiplier of the Send screen (buildUTXO).
const WALLET_CONNECT_FEE_MULTIPLIER = 1.65;
const DEFAULT_FEE_RATE = 20;
// How far the fee of a sendTransfer may be above the one on the screen when it
// is signed: a tenth, and never less than a few hundred satoshis.
const SHOWN_FEE_MARGIN = 0.1;
const MIN_SHOWN_FEE_MARGIN_SATS = 546;

// A Bitcoin address never contains ':'. The address library also reads
// prefixed Bitcoin Cash addresses ("bitcoincash:q…") and would build a
// Bitcoin output for the same key hash from one, so they are refused here.
export const isPlainBitcoinAddress = address =>
  typeof address === 'string' &&
  address.length > 0 &&
  !address.includes(':') &&
  !isUnusedSegwitAddress(address);

export const BitcoinChain = () => {
  return {
    isValidAddress: ({address}) => {
      try {
        if (!isPlainBitcoinAddress(address)) {
          return false;
        }
        ensureEccInit();
        bitcoin.address.toOutputScript(address, config.BITCOIN_NETWORK_STRING);
        return true;
      } catch (e) {
        return false;
      }
    },
    // An old key (WIF 5…) cannot spend from bc1q… and 3… addresses. A bc1p…
    // address is made of the same half of either form of its public key.
    isValidPrivateKey: ({privateKey, chain_name}) => {
      const keyPair = readWif(privateKey);
      return (
        !!keyPair?.publicKey &&
        (keyPair.compressed || OLD_KEY_CHAINS.includes(chain_name))
      );
    },
    // Why a key that is right in itself does not fit this address type.
    getPrivateKeyProblem: ({privateKey, chain_name}) => {
      const keyPair = readWif(privateKey);
      return keyPair &&
        !keyPair.compressed &&
        !OLD_KEY_CHAINS.includes(chain_name)
        ? OLD_BITCOIN_KEY_MESSAGE
        : null;
    },
    getAccounts: ({privateKey, chain_name, bitcoinAccount}) => {
      try {
        const {entries, keyOf} = openBitcoinAccount({
          privateKey,
          chain_name,
          bitcoinAccount,
        });
        return withBitcoinBalance(entries)
          .map(item => keyOf(item.address))
          .filter(Boolean)
          .map(({address, derivePath, keyPair}) => ({
            address,
            // eslint-disable-next-line no-undef
            publicKey: Buffer.from(keyPair.publicKey).toString('hex'),
            path: derivePath,
            intention: 'payment',
          }));
      } catch (e) {
        console.error('Error in bitcoin getAccountAddresses', e);
        throw e;
      }
    },
    signMessage: ({signTypeData, privateKey, chain_name, bitcoinAccount}) => {
      try {
        const data = firstOf(signTypeData);
        const message = data?.message ?? data;
        if (typeof message !== 'string') {
          throw new Error('Invalid signMessage: message must be text');
        }
        const account = openBitcoinAccount({
          privateKey,
          chain_name,
          bitcoinAccount,
        });
        const {network} = account;
        // The site may name one of the wallet's other addresses.
        const signer = account.keyOf(data?.address || account.address);
        if (!signer) {
          throw new Error(
            'The address the site asked to sign with does not belong to this wallet',
          );
        }
        const {keyPair, address} = signer;
        if (isTaprootChain(chain_name)) {
          return {
            address,
            signature: signMessageBip322Simple({
              message,
              keyPair,
              address,
              network,
            }),
          };
        }
        // eslint-disable-next-line no-undef
        const prefix = Buffer.from('Bitcoin Signed Message:\n', 'utf8');
        // eslint-disable-next-line no-undef
        const messageBuffer = Buffer.from(message, 'utf8');
        // eslint-disable-next-line no-undef
        const buffer = Buffer.concat([
          varuint.encode(prefix.length),
          prefix,
          varuint.encode(messageBuffer.length),
          messageBuffer,
        ]);
        const hash = bitcoin.crypto.hash256(buffer);
        const {signature, recoveryId} = ecc.signRecoverable(
          hash,
          keyPair.privateKey,
        );
        const flagBase = getBip137FlagBase(chain_name, keyPair);
        const flag = flagBase + recoveryId;
        // eslint-disable-next-line no-undef
        const compactSig = Buffer.concat([
          // eslint-disable-next-line no-undef
          Buffer.from([flag]),
          // eslint-disable-next-line no-undef
          Buffer.from(signature),
        ]);
        return {
          address,
          signature: compactSig.toString('hex'),
        };
      } catch (e) {
        console.error('Error in bitcoin signMessage', e);
        throw e;
      }
    },
    signPsbt: async ({
      signTypeData,
      privateKey,
      chain_name,
      bitcoinAccount,
    }) => {
      try {
        const data = firstOf(signTypeData);
        const {psbt, signInputs, broadcast} = data;
        const account = openBitcoinAccount({
          privateKey,
          chain_name,
          bitcoinAccount,
        });
        const {network} = account;
        const psbtObj = bitcoin.Psbt.fromBase64(psbt, {network});
        // Which address signs which input: the same reading as the review on
        // the request screen (an empty signInputs means every input we own).
        const resolved = resolvePsbtInputs(psbtObj, signInputs, {
          ownAddresses: account.entries.map(entry => entry.address),
          network,
        });
        if (resolved.error) {
          throw new Error(`${resolved.error} It was not signed.`);
        }
        if (!resolved.inputs.length) {
          throw new Error('No PSBT inputs belong to this wallet');
        }
        const inputs = resolved.inputs.map(input => {
          const key = account.keyOf(input.address);
          if (!key) {
            throw new Error(
              `The key for input #${input.index} is not available. It was not signed.`,
            );
          }
          return {...input, keyPair: key.keyPair};
        });
        const unsafe = getUnsafePsbtInput(
          psbtObj,
          inputs.map(input => input.index),
        );
        if (unsafe) {
          throw new Error(`${unsafe.reason} It was not signed.`);
        }
        await completePsbtInputs({psbtObj, inputs, chain_name, network});
        inputs.forEach(input => {
          psbtObj.signInput(
            input.index,
            getSignerForChain(chain_name, input.keyPair),
            input.sighashTypes,
          );
          psbtObj.finalizeInput(input.index);
        });
        if (broadcast) {
          const unsigned = psbtObj.data.inputs.filter(
            input => !input.finalScriptSig && !input.finalScriptWitness,
          );
          if (unsigned.length) {
            throw new Error('PSBT has unsigned inputs; cannot broadcast');
          }
          const txHex = psbtObj.extractTransaction().toHex();
          const txid = await broadcastBitcoinTransaction({txHex});
          return {psbt: psbtObj.toBase64(), txid};
        }
        return {psbt: psbtObj.toBase64()};
      } catch (e) {
        console.error('Error in bitcoin signPsbt', e);
        throw e;
      }
    },
    // The coins and fee of a bip122 sendTransfer, for the request screen and
    // for sendRawTransaction below. No keys. undefined when the request cannot
    // be sent as asked; throws when the network did not answer.
    estimateWalletConnectFee: async ({signTypeData, chain_name, addresses}) => {
      const network = getSimpleNetwork();
      const transfer = readBitcoinTransfer(signTypeData, {network});
      if (transfer.error || !addresses?.length) {
        return undefined;
      }
      const usable = withBitcoinBalance(addresses);
      const [response, rate] = await Promise.all([
        fetchBitcoinUTXO({
          derive_addresses: usable.map(({address, derivePath}) => ({
            address,
            derivePath,
          })),
        }),
        fetchBitcoinFeeRate(),
      ]);
      if (!Array.isArray(response?.data)) {
        throw new Error('The Bitcoin network did not answer');
      }
      return (
        computeBitcoinTransferFee({
          utxos: usable.flatMap(({address}) =>
            response.data
              .filter(utxo => utxo?.address === address)
              .map(utxo => ({
                txid: utxo.transaction_hash,
                vout: utxo.index,
                value: utxo.value,
                address,
              })),
          ),
          amountSats: transfer.amountSats,
          recipient: transfer.recipient,
          memo: transfer.memo,
          changeAddress: addresses[0].address,
          feeRate: Math.max(
            1,
            Math.round(
              (validateNumber(rate) || DEFAULT_FEE_RATE) *
                WALLET_CONNECT_FEE_MULTIPLIER,
            ),
          ),
          chain_name: isKnownBitcoinChain(chain_name) ? chain_name : 'bitcoin',
          network,
        }) ?? undefined
      );
    },
    // bip122 sendTransfer. Sends what readBitcoinTransfer read (the request
    // screen shows the same) with the coins and fee worked out above: the
    // connected address first, the wallet's other addresses only when needed,
    // change back to the connected address.
    sendRawTransaction: async ({
      signTypeData,
      privateKey,
      chain_name,
      bitcoinAccount,
      shownFeeSats,
    }) => {
      try {
        const chain = BitcoinChain();
        const account = openBitcoinAccount({
          privateKey,
          chain_name,
          bitcoinAccount,
        });
        const transfer = readBitcoinTransfer(signTypeData, {
          network: account.network,
        });
        if (transfer.error) {
          throw new Error(BITCOIN_TRANSFER_ERRORS[transfer.error]);
        }
        const fee = await chain.estimateWalletConnectFee({
          signTypeData,
          chain_name: account.chainName,
          addresses: account.entries,
        });
        if (!fee) {
          throw new Error('The network fee could not be worked out');
        }
        if (fee.problem) {
          throw new Error(
            `Not enough BTC: this payment needs ${formatBtc(
              fee.totalSats,
            )} BTC with its network fee, and this wallet has ${formatBtc(
              fee.availableSats,
            )} BTC.`,
          );
        }
        // Rate and coins may have moved since the screen. When it could not
        // work the fee out it said so, and there is nothing to compare.
        if (shownFeeSats != null) {
          refuseFeeAboveShown({
            fee: fee.feeSats,
            shown: shownFeeSats,
            margin: Math.max(
              Number(shownFeeSats) * SHOWN_FEE_MARGIN,
              MIN_SHOWN_FEE_MARGIN_SATS,
            ),
            message: SITE_FEE_ABOVE_SHOWN_MESSAGE,
          });
        }
        const spending = [
          ...new Set(fee.selected.map(utxo => utxo.address)),
        ].map(address => {
          const key = account.keyOf(address);
          if (!key) {
            throw new Error('The key of one of the addresses is not available');
          }
          return {
            address,
            derivePath: key.derivePath,
            privateKey: key.privateKey,
            balance: fee.selected
              .filter(utxo => utxo.address === address)
              .reduce((sum, utxo) => sum + Number(utxo.value), 0),
          };
        });
        const txid = await chain.send({
          to: transfer.recipient,
          from: spending[0].address,
          amount: formatBtc(transfer.amountSats),
          privateKey: spending[0].privateKey,
          chain_name: account.chainName,
          deriveAddresses: spending,
          balance: spending[0].balance,
          transactionFee: formatBtc(fee.feeSats),
          selectedUTXOs: fee.selected.map(({txid: hash, vout, address}) => ({
            txid: hash,
            vout,
            fromAddress: address,
          })),
          memo: transfer.memo,
          changeAddress: account.address,
          spendAllSelected: true,
        });
        if (!txid) {
          throw new Error('Bitcoin transaction broadcast failed');
        }
        return {txid};
      } catch (e) {
        console.error('Error in bitcoin sendRawTransaction', e);
        throw e;
      }
    },
    createWalletByPrivateKey: ({privateKey, chain_name}) => {
      ensureEccInit();
      const customNetwork = getNetworkByChainName(chain_name);
      const ECPair = ECPairFactory(ecc);
      const keyPair = ECPair.fromWIF(privateKey, customNetwork);
      return {
        address: buildAddressByChain(
          chain_name,
          keyPair.publicKey,
          customNetwork,
        ),
        privateKey: keyPair.toWIF(),
      };
    },
    getBalance: async ({
      address,
      chain_name,
      extendedPublicKey,
      deriveAddresses,
      isLegacyScanDone,
    }) => {
      let newDeriveAddresses = deriveAddresses;
      // A lost/near-empty list may be an old wallet whose funds sit on the
      // old-scheme window, so the resolved flag is ignored for this call and
      // that window is re-derived from the xpub and rescanned in the same pass.
      let legacyResolved =
        !!isLegacyScanDone &&
        Array.isArray(deriveAddresses) &&
        deriveAddresses.length > 1;
      try {
        // BIP44 discovery: make sure the standard receive/change window
        // exists, then extend it past the last used address (gap limit).
        newDeriveAddresses = ensureStandardAddresses({
          chain_name,
          deriveAddresses: newDeriveAddresses,
          accountKey: extendedPublicKey,
          includeLegacyWindow: !legacyResolved,
        });
        if (extendedPublicKey && isAddressUsageScanAvailable()) {
          if (!legacyResolved) {
            try {
              const legacyItems = getLegacyWindowItems(
                chain_name,
                newDeriveAddresses,
              );
              if (legacyItems.length) {
                const usage = await fetchBitcoinAddressUsage({
                  addresses: legacyItems.map(item => item.address),
                });
                // All-or-nothing: one used legacy address keeps all of them.
                if (
                  shouldPruneLegacyWindow({
                    legacyItems,
                    usage,
                    keepAddresses: new Set([address]),
                  })
                ) {
                  newDeriveAddresses = removeLegacyWindowItems(
                    chain_name,
                    newDeriveAddresses,
                  );
                }
              }
              legacyResolved = true;
            } catch (e) {
              // Nothing pruned; the coin's flag stays unset so the scan
              // retries on the next refresh.
              console.warn('bitcoin legacy-window scan failed', e?.message);
            }
          }
          try {
            for (let round = 0; round < 3; round++) {
              const standardItems = getStandardChainItems(
                chain_name,
                newDeriveAddresses,
              );
              const usage = await fetchBitcoinAddressUsage({
                addresses: standardItems.map(item => item.address),
              });
              const usedAddresses = new Set(
                standardItems
                  .filter(item => usage[item.address])
                  .map(item => item.address),
              );
              const extended = extendByGapLimit({
                chain_name,
                deriveAddresses: newDeriveAddresses,
                accountKey: extendedPublicKey,
                usedAddresses,
              });
              if (extended === newDeriveAddresses) {
                break;
              }
              newDeriveAddresses = extended;
            }
          } catch (e) {
            console.warn('bitcoin gap-limit scan failed', e?.message);
          }
        }
        if (newDeriveAddresses?.length && newDeriveAddresses?.[0]?.address) {
          const resp = await fetchBitcoinBalances({
            derive_addresses: newDeriveAddresses,
          });
          return {
            ...keepOwnAddresses(requireBalances(resp), newDeriveAddresses),
            isLegacyScanDone: legacyResolved,
          };
        } else {
          const ownItems = [
            {
              derivePath: getDeriveAddressByChain(chain_name),
              address,
            },
          ];
          const resp = await fetchBitcoinBalances({
            derive_addresses: ownItems,
          });
          return keepOwnAddresses(requireBalances(resp), ownItems);
        }
      } catch (e) {
        console.error('error in get balance from bitcoin', e);
        throw e;
      }
    },
    getEstimateFee: async ({
      fromAddress,
      toAddress,
      amount,
      privateKey,
      chain_name,
      deriveAddresses,
      balance,
      extendedPrivateKey,
      feeMultiplier,
      estimateGas: virtualSize,
      feesType,
      selectedUTXOs,
      sendsAll,
      memo,
    }) => {
      try {
        const amountToSend = new BigNumber(amount);
        return await buildUTXO({
          privateKey,
          fromAddress,
          amount: amountToSend.times(new BigNumber(10).exponentiatedBy(8)),
          toAddress,
          chain_name,
          deriveAddresses,
          balance,
          extendedPrivateKey,
          isGenerateFee: true,
          feeMultiplier,
          virtualSize,
          feesType,
          selectedUTXOs,
          sendsAll,
          memo,
        });
      } catch (e) {
        console.error('Error in bitcoin gas fee', e);
        throw e;
      }
    },
    getUTXOs: async ({deriveAddresses}) => {
      try {
        const allDeriveAddress = deriveAddresses;
        const {data: utxos} = await fetchBitcoinUTXO({
          derive_addresses: allDeriveAddress,
        });

        const allUtxos = utxos.reduce((acc, utxo) => {
          if (!utxo) {
            return acc;
          }

          const tx = {
            txid: utxo.transaction_hash,
            value: +utxo.value / 1e8,
            fromAddress: utxo.address,
            vout: utxo.index,
          };

          const existing = acc.find(entry => entry.label === utxo.address);

          if (existing) {
            existing.data.push(tx);
          } else {
            acc.push({
              label: utxo.address,
              data: [tx],
            });
          }

          return acc;
        }, []);
        return allUtxos;
      } catch (e) {
        console.error(`error getting UTXOs for bitcoin ${e}`);
        throw e;
      }
    },
    getTransactions: async ({address, deriveAddresses}) => {
      try {
        const allAddresses = deriveAddresses?.map?.(item => item?.address);
        const transactions = await fetchBitcoinTransactions({
          address,
          derive_addresses: allAddresses,
        });
        if (Array.isArray(transactions)) {
          return transactions.map(item => {
            const txHash = item?.hash;
            return {
              amount: item?.amount?.toString(),
              link: txHash,
              url: getExplorerTxUrl('bitcoin', txHash),
              status: item?.status ? 'SUCCESS' : 'Pending',
              date: item?.timestamp, //new Date(transaction.raw_data.timestamp),
              from: item?.from,
              to: item?.to,
              totalCourse: '0$',
              transactionType: 'regular',
              blockNumber: item?.blockNumber || null,
              confirmations: item?.confirmations ?? null,
            };
          });
        }
        throw new Error('The history could not be read');
      } catch (e) {
        console.error(`error getting transactions for bitcoin ${e}`);
        throw e;
      }
    },
    getTransaction: async ({txHash, address, deriveAddresses}) => {
      try {
        const allAddresses = deriveAddresses?.map?.(item => item?.address);
        const response = await fetchBitcoinTransaction({
          transactionId: txHash,
          address,
          derive_addresses: allAddresses,
        });
        if (!response) return null;
        return {
          data: {
            amount: response?.amount?.toString() || '0',
            link: response.hash,
            url: getExplorerTxUrl('bitcoin', txHash),
            status: response?.status ? 'SUCCESS' : 'Pending',
            date: response?.timestamp,
            from: response?.from,
            to: response?.to,
            fee: response?.fee,
            totalCourse: '0',
            blockNumber: response?.blockNumber || null,
            confirmations: response?.confirmations ?? null,
          },
        };
      } catch (e) {
        console.error(`error getting transaction for bitcoin ${e}`);
        return {data: null};
      }
    },
    send: async ({
      to,
      from,
      amount,
      privateKey,
      transactionFee,
      chain_name,
      deriveAddresses,
      balance,
      extendedPrivateKey,
      selectedUTXOs,
      memo,
      changeAddress,
      spendAllSelected,
    }) => {
      try {
        const amountToSend = new BigNumber(amount);
        const built = await buildUTXO({
          privateKey,
          fromAddress: from,
          amount: amountToSend.times(new BigNumber(10).exponentiatedBy(8)),
          toAddress: to,
          chain_name,
          deriveAddresses,
          balance,
          extendedPrivateKey,
          isGenerateFee: false,
          fee: transactionFee,
          selectedUTXOs,
          memo,
          changeAddress,
          spendAllSelected,
        });
        if (built) {
          return await broadcastBitcoinTransaction({
            txHex: built,
          });
        } else {
          throw new Error('no built found');
        }
      } catch (e) {
        console.error('Error in send bitcoin transaction', e);
        // A refusal written for the user, or a payment that may be out; any
        // other error ends in no hash.
        if (e?.userTitle || isMaybeSent(e)) {
          throw e;
        }
      }
    },
    waitForConfirmation: async ({transaction}) => {
      const transactionID = transaction;
      if (!transactionID) {
        console.error('No transaction id found for bitcoin');
        return null;
      }
      return new Promise(resolve => {
        let numberOfRetries = 0;
        let timer = setInterval(async () => {
          try {
            numberOfRetries += 1;
            console.log(
              `[${Date.now()}]in waitForConfirmation, going to call bitcoin, transactionID: ${transactionID}`,
            );
            const response = await fetchBitcoinTransaction({
              transactionId: transaction,
            });
            // status alone is not proof of confirmation: some providers
            // report mempool txs as confirmed (Blockchair block_id -1),
            // so also require a real block height.
            if (response?.status && Number(response?.blockNumber) > 0) {
              clearInterval(timer);
              resolve(response);
            } else if (numberOfRetries >= 15) {
              clearInterval(timer);
              resolve('pending');
            }
          } catch (e) {
            // The tx is already broadcast — a transient provider error must
            // not fail the flow, keep polling until the retry limit.
            console.error('Error in get tranaction', e);
            if (numberOfRetries >= 15) {
              clearInterval(timer);
              resolve('pending');
            }
          }
        }, 5000);
      });
    },
    createCustomDerivedAddress: async ({chain_name, mnemonic, derivePath}) => {
      try {
        ensureEccInit();
        const customNetwork = getNetworkByChainName(chain_name);
        const seed = bip39.mnemonicToSeedSync(mnemonic);
        const bip32 = BIP32Factory(ecc);
        const root = bip32.fromSeed(seed, customNetwork);
        const child1 = root.derivePath(derivePath);
        return {
          account: {
            privateKey: child1.toWIF(),
            address: buildAddressByChain(
              chain_name,
              // eslint-disable-next-line no-undef
              Buffer.from(child1.publicKey),
              customNetwork,
            ),
            derivePath: derivePath,
          },
        };
      } catch (error) {
        console.error(error);
        throw error;
      }
    },
  };
};

// The coins on these addresses, with the path and key of their address.
const fetchCoins = async derive_addresses => {
  if (!derive_addresses.length) {
    return [];
  }
  const {data: utxos} = await fetchBitcoinUTXO({derive_addresses});
  return (Array.isArray(utxos) ? utxos : []).flatMap(item => {
    const owner = derive_addresses.find(
      subItem => item?.address === subItem.address,
    );
    return owner
      ? [
          {
            txid: item.transaction_hash,
            value: item.value,
            fromAddress: item.address,
            vout: item.index,
            derivePath: owner.derivePath,
            privateKey: owner.privateKey,
          },
        ]
      : [];
  });
};

// The wallet's coins for a payment of `needed`: only the picked ones when the
// user picked some, else those of the addresses with a balance. The saved
// balances can be old, so the other addresses are asked when these coins are
// not enough.
const findCoins = async ({addresses, selectedUTXOs, needed}) => {
  if (Array.isArray(selectedUTXOs) && selectedUTXOs.length) {
    const picked = await fetchCoins(
      addresses.filter(item =>
        selectedUTXOs.some(utxo => utxo.fromAddress === item.address),
      ),
    );
    return picked.filter(coin =>
      selectedUTXOs.some(
        utxo => utxo.vout === coin.vout && utxo.txid === coin.txid,
      ),
    );
  }
  const [funded, others] = [true, false].map(hasBalance =>
    addresses.filter(item => Number(item?.balance) > 0 === hasBalance),
  );
  const coins = await fetchCoins(funded);
  return sumCoins(coins) >= needed
    ? coins
    : [...coins, ...(await fetchCoins(others))];
};

const buildUTXO = async ({
  fromAddress,
  amount,
  toAddress,
  privateKey,
  chain_name,
  deriveAddresses,
  balance,
  extendedPrivateKey,
  isGenerateFee,
  fee,
  feeMultiplier,
  virtualSize,
  feesType,
  selectedUTXOs,
  sendsAll,
  memo,
  // WalletConnect only: one of the wallet's own addresses for the change.
  // Without it the change address is picked below, as for every other send.
  changeAddress: ownChangeAddress,
  // WalletConnect only: the selected coins are what the request screen
  // counted with, so all of them are spent.
  spendAllSelected,
}) => {
  ensureEccInit();
  // memo is a hex-encoded OP_RETURN payload (exchange providers like LI.FI
  // route shared-vault BTC deposits by it). Validate up front: a malformed
  // or oversized memo must fail the build, never produce a memo-less send —
  // a vault deposit without its memo is unrecoverable.
  if (memo) {
    const isValidMemo =
      typeof memo === 'string' &&
      /^[0-9a-fA-F]+$/.test(memo) &&
      memo.length % 2 === 0 &&
      memo.length <= 160; // 80 bytes, the standard OP_RETURN relay limit
    if (!isValidMemo) {
      throw new Error('Invalid bitcoin memo: expected hex of at most 80 bytes');
    }
  }
  let vSize = virtualSize;
  let createdTx;
  let fees;
  let estimate;
  const feeRate = isGenerateFee
    ? validateNumber(await fetchBitcoinFeeRate()) || DEFAULT_FEE_RATE
    : null;
  const normal = feeMultiplier?.normal || 1.4;
  const recommended = feeMultiplier?.recommended || 1.65;
  const multiplier = feesType === 'normal' ? normal : recommended;
  const totalFeeRate = Math.round(feeRate * multiplier);

  if (!vSize) {
    if (fee) {
      const feeBn = convertToSmallAmount(fee, 8);
      fees = new BigNumber(feeBn ? feeBn?.toString() : 10000);
    }
    const amountSats = BigInt(new BigNumber(amount).toFixed(0));
    const needed = amountSats + BigInt(fees?.toFixed(0) ?? 0);
    const allDeriveAddress =
      Array.isArray(deriveAddresses) && deriveAddresses.length > 1
        ? deriveAddresses
        : [
            {
              derivePath: getDeriveAddressByChain(chain_name),
              address: fromAddress,
              balance: balance,
              privateKey,
            },
          ];
    const coins = await findCoins({
      addresses: allDeriveAddress,
      selectedUTXOs,
      needed,
    });
    if (!isPlainBitcoinAddress(toAddress)) {
      throw new Error('The recipient is not a Bitcoin address');
    }
    const customNetwork = getNetworkByChainName(chain_name);
    const memoScript = memo
      ? // eslint-disable-next-line no-undef
        bitcoin.payments.embed({data: [Buffer.from(memo, 'hex')]}).output
      : null;
    if (isGenerateFee && sumCoins(coins) >= needed) {
      const toScript = address =>
        bitcoin.address.toOutputScript(address, customNetwork);
      const outputs = [toScript(toAddress), memoScript].filter(Boolean);
      // Every address of a wallet is of one type.
      const withChange = [...outputs, toScript(fromAddress)];
      const isUncompressed = readWif(privateKey)?.compressed === false;
      estimate = pickCoinsForEstimate({
        coins,
        amount: amountSats,
        feeRate: totalFeeRate,
        chain_name,
        sizeOf: (inputCount, hasChange) =>
          getPaymentSize({
            chain_name,
            isUncompressed,
            inputCount,
            outputs: hasChange ? withChange : outputs,
          }),
        sendsAll,
        isPicked: !!selectedUTXOs?.length,
      });
    }
    const usedUTXOs =
      estimate?.picked ??
      (spendAllSelected ? coins : pickCoins(coins, needed, chain_name));
    const rest = sumCoins(usedUTXOs) - needed;
    if (!usedUTXOs.length || (!estimate && rest < 0n)) {
      throw Object.assign(
        new Error(
          'The coins of this wallet are not enough for this amount and its network fee. Nothing was sent. Refresh your balance and check the amount.',
        ),
        {userTitle: 'Transaction not sent'},
      );
    }
    // An estimate leaves the fee out of its transaction: only the size counts.
    const {change, extraFee} = estimate ?? splitChange(rest, chain_name);
    const usedDerivedAddress = allDeriveAddress.filter(item =>
      usedUTXOs.some(coin => coin.fromAddress === item.address),
    );
    const tx = new bitcoin.Psbt({network: customNetwork});
    const resp = await fetchBitcoinTransactionDetails({
      transaction_data: usedUTXOs,
    });
    // Every coin with the value its own transaction proves, in this order:
    // the addInput index stays aligned with the signInput index below. The
    // sum above (and so the change) is made of the same, checked values.
    // For a fee only the coins that got no answer at all are fetched: some
    // servers answer once per transaction, also when two of its coins are
    // spent.
    const inputData = await provePrevouts({
      requested: usedUTXOs,
      rows: resp?.data,
      fetchRawTx: fetchBitcoinRawTransaction,
      isEstimate: isGenerateFee,
    });
    let keyPairs = {};
    const ECPair = ECPairFactory(ecc);
    const bip32 = BIP32Factory(ecc);

    // A single-address wallet already knows its one derivePath/privateKey;
    // fall back to it rather than depending on extendedPrivateKey derivation,
    // which isn't always available (e.g. the WalletConnect send flow).
    const singleDeriveAddress =
      usedDerivedAddress?.length === 1 ? usedDerivedAddress[0] : null;
    const resolveDerivePath = item =>
      item?.derivePath || singleDeriveAddress?.derivePath;
    for (let i = 0; i < inputData.length; i++) {
      const derivePath = resolveDerivePath(inputData[i]);
      const tempPrivateKey =
        inputData[i]?.privateKey || singleDeriveAddress?.privateKey;
      if (!keyPairs[derivePath] && tempPrivateKey) {
        keyPairs[derivePath] = ECPair.fromWIF(tempPrivateKey, customNetwork);
      } else if (!keyPairs[derivePath] && !tempPrivateKey) {
        const root = bip32.fromBase58(extendedPrivateKey, customNetwork);
        // Works for both standard (…/chain/index) and legacy (…/index/0)
        // paths: always derive the last two path segments in order.
        const {chainIndex, addressIndex} = parsePathTail(derivePath);
        const childNode = root.derive(chainIndex).derive(addressIndex);
        // Convert BIP32 node to ECPair for React Native compatibility
        keyPairs[derivePath] = ECPair.fromPrivateKey(
          // eslint-disable-next-line no-undef
          Buffer.from(childNode.privateKey),
          {network: customNetwork},
        );
      }
    }

    inputData.forEach(utxo => {
      const prevout = utxo.scriptpubkey
        ? {
            witnessUtxo: {
              // eslint-disable-next-line no-undef
              script: Buffer.from(utxo.scriptpubkey, 'hex'),
              value: utxo.value, // value in satoshi
            },
          }
        : {
            // eslint-disable-next-line no-undef
            nonWitnessUtxo: Buffer.from(utxo.txhash, 'hex'),
          };
      tx.addInput({
        hash: utxo.txid,
        index: utxo.vout,
        sequence: 0xfffffffd,
        ...prevout,
        ...getPsbtInputExtras(
          chain_name,
          keyPairs[resolveDerivePath(utxo)],
          customNetwork,
        ),
      });
    });

    // Add outputs
    tx.addOutput({
      address: toAddress,
      value: Number(estimate?.paid ?? amount),
    });
    if (memoScript) {
      tx.addOutput({script: memoScript, value: 0});
    }
    if (change > 0n) {
      const changeAddress =
        ownChangeAddress ||
        (await getChangeAddress(
          usedDerivedAddress,
          deriveAddresses,
          extendedPrivateKey,
          isGenerateFee,
        ));
      tx.addOutput({
        address: changeAddress,
        value: Number(change),
      });
    }

    // Sign inputs
    for (let i = 0; i < inputData.length; i++) {
      const derivePath = resolveDerivePath(inputData[i]);
      await tx.signInput(
        i,
        getSignerForChain(chain_name, keyPairs[derivePath]),
      );
    }
    const isvalidate = tx.validateSignaturesOfAllInputs(
      makeSignatureValidator(ECPair),
    );
    if (!isvalidate) {
      throw new Error('Error in validation of bitcoin transaction');
    }
    tx.finalizeAllInputs();
    // What it pays is fixed by its inputs and outputs: never more than shown,
    // except for a rest too small to come back.
    if (fees && fees.plus(extraFee.toString()).lt(tx.getFee())) {
      throw Object.assign(
        new Error(
          'This Bitcoin transaction would pay a higher fee than shown, so it was not sent.',
        ),
        {userTitle: 'Transaction not sent'},
      );
    }
    createdTx = tx.extractTransaction();
  }
  if (isGenerateFee) {
    // A signature can come out a byte longer next time.
    vSize = vSize || Math.max(createdTx.virtualSize(), estimate.size);
    const recommendPrice = Math.round(recommended * feeRate);
    const normalPrice = Math.round(normal * feeRate);
    const feesOptions = [
      {
        title: 'Recommended',
        gasPrice: recommendPrice,
      },
      {
        title: 'Normal',
        gasPrice: normalPrice,
      },
    ];
    const totalFees = Math.round(totalFeeRate * vSize);
    return {
      fee: parseBalance(totalFees, 8),
      estimateGas: vSize,
      feesOptions,
      ...(estimate?.spendable != null && {
        spendableBalance: parseBalance(estimate.spendable.toString(), 8),
      }),
    };
  }
  return createdTx.toHex();
};

const requireBalances = resp => {
  requireAmount(resp?.data?.totalBalance);
  return resp.data;
};

// The saved address list (and with it the change address) must come only
// from the wallet's own derivation: the balance response may add balances,
// never addresses.
const keepOwnAddresses = (data, ownItems) =>
  Array.isArray(data?.deriveAddresses)
    ? {
        ...data,
        deriveAddresses: withReportedBalances(ownItems, data.deriveAddresses),
      }
    : data;

// First receive address of the mainnet account for this address type.
const getDeriveAddressByChain = chain_name =>
  `m/${getBitcoinPurpose(chain_name)}'/0'/0'/0/0`;

// The first of these addresses that surely has no history. Undefined when all
// of them were used, or when nobody can tell in time: the caller then picks one
// itself, because a payment must not fail over this.
const ADDRESS_USAGE_TIMEOUT_MS = 8000;
const findNeverUsed = async items => {
  if (!items.length || !isAddressUsageScanAvailable()) {
    return undefined;
  }
  let timer;
  try {
    const usage = await Promise.race([
      fetchBitcoinAddressUsage({addresses: items.map(item => item.address)}),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('no answer in time')),
          ADDRESS_USAGE_TIMEOUT_MS,
        );
      }),
    ]);
    return items.find(item => usage?.[item.address] === false);
  } catch (e) {
    console.warn('bitcoin change address lookup failed', e?.message);
    return undefined;
  } finally {
    clearTimeout(timer);
  }
};

// Change goes to the first never used internal-chain address (…/1/i), like
// BlueWallet/Electrum. An empty one is not enough: it may have been used and
// emptied, and using it again ties the payments together. No new address is
// derived here: the balance refresh keeps GAP_LIMIT unused ones ready, and
// change must not go to an address the wallet does not list yet. Nor to one the
// user added (isCustom): it is of another account, which a restore from the
// phrase does not look at. Falls back to the first empty one, then to the
// sending address for coins without an internal chain (private-key imports). An
// estimate asks nothing: every address of one type costs the same.
const getChangeAddress = async (
  usedAddresses,
  allDeriveAddresses,
  extendedPrivateKey,
  isEstimate,
) => {
  const allItems = Array.isArray(allDeriveAddresses) ? allDeriveAddresses : [];
  const spendingSet = new Set((usedAddresses || []).map(item => item?.address));
  // Watch-only entries are only spendable later through the xprv fallback in
  // buildUTXO — never route change to one when that key is unavailable.
  const canSpendXpubDerived = !!extendedPrivateKey;
  const internal = allItems
    .filter(
      item =>
        !item?.isCustom &&
        parsePathTail(item?.derivePath).chainIndex === CHANGE_CHAIN &&
        (item?.privateKey || canSpendXpubDerived),
    )
    .sort(
      (a, b) =>
        parsePathTail(a?.derivePath).addressIndex -
        parsePathTail(b?.derivePath).addressIndex,
    );
  const empty = internal.filter(
    item => !(Number(item?.balance) > 0) && !spendingSet.has(item?.address),
  );
  const neverUsed = isEstimate ? undefined : await findNeverUsed(empty);
  return (
    neverUsed?.address ||
    empty[0]?.address ||
    internal[0]?.address ||
    usedAddresses?.[0]?.address ||
    allItems[0]?.address
  );
};
