import ECPairFactory from 'ecpair';
import ecc from '@bitcoinerlab/secp256k1';
import * as bitcoin from 'bitcoinjs-lib';
import {config} from 'dok-wallet-blockchain-networks/config/config';
import BigNumber from 'bignumber.js';
import {
  convertToSmallAmount,
  getExplorerTxUrl,
  parseBalance,
  validateNumber,
} from 'dok-wallet-blockchain-networks/helper';
import {BitcoinFork} from 'dok-wallet-blockchain-networks/service/bitcoinFork/bitcoinFork';
import {Mempool} from 'dok-wallet-blockchain-networks/service/bitcoinFork/mempool';
import {isUnusedSegwitAddress} from 'dok-wallet-blockchain-networks/helper/segwitAddress';
import {provePrevouts} from 'dok-wallet-blockchain-networks/helper/bitcoinPrevouts';
import {getPaymentSize} from 'dok-wallet-blockchain-networks/helper/bitcoinNetworkFee';
import {
  isMaybeSent,
  notSentError,
} from 'dok-wallet-blockchain-networks/helper/sendErrors';
import {
  pickCoins,
  pickCoinsForEstimate,
  splitChange,
  sumCoins,
} from 'dok-wallet-blockchain-networks/helper/bitcoinCoins';
import {toCashAddress} from 'bchaddrjs';

const chainDetails = {
  dogecoin: 'doge',
  litecoin: 'ltc',
  bitcoin_cash: 'bch',
};

const ALL_NETWORKS = {
  bitcoin_cash: config.BITCOIN_CASH_NETWORK,
  dogecoin: config.DOGECOIN_NETWORK_STRING,
  litecoin: config.LITECOIN_NETWORK_STRING,
};

// The output script of a ltc1… address.
const P2WPKH_SCRIPT_BYTES = 22;

export const LITECOIN_ADDRESS_UNKNOWN_MESSAGE =
  'The Litecoin network did not answer, so the address of this key could not be found. Check your connection and try again.';

// A Bitcoin Cash coin can hold a CashToken: its output script then starts with
// this byte and the token. Our library cannot sign such a coin, and spending it
// would burn the token. Anybody can send one, so the payment goes without it.
const CASH_TOKEN_PREFIX = 0xef;
const holdsCashToken = ({scriptpubkey, txhash, vout}) => {
  const script = scriptpubkey
    ? // eslint-disable-next-line no-undef
      Buffer.from(scriptpubkey, 'hex')
    : bitcoin.Transaction.fromHex(txhash).outs[vout].script;
  return script[0] === CASH_TOKEN_PREFIX;
};

const wasUsed = async address => {
  const history = await BitcoinFork.getTransactions({
    chain: chainDetails.litecoin,
    address,
  });
  return history?.length > 0;
};

// One Litecoin key has two addresses: ltc1…, the one a recovery phrase gives
// here, and the older L…. An imported key gets the one that holds the money.
// When neither does, L… only if it was used and ltc1… was not. `knownAddress`
// (a restored backup) decides when it is one of the two.
const findLitecoinAddress = async ({keyPair, legacy, knownAddress}) => {
  // Segwit needs the short form of the public key.
  if (!keyPair.compressed) {
    return legacy;
  }
  const segwit = bitcoin.payments.p2wpkh({
    pubkey: keyPair.publicKey,
    network: ALL_NETWORKS.litecoin,
  }).address;
  if ([legacy, segwit].includes(knownAddress)) {
    return knownAddress;
  }
  try {
    const balances = await Promise.all(
      [legacy, segwit].map(address =>
        BitcoinFork.getBalance({chain: chainDetails.litecoin, address}),
      ),
    );
    if (!new BigNumber(balances[0]).eq(balances[1])) {
      return new BigNumber(balances[0]).gt(balances[1]) ? legacy : segwit;
    }
    return (await wasUsed(legacy)) && !(await wasUsed(segwit))
      ? legacy
      : segwit;
  } catch (e) {
    throw Object.assign(new Error(LITECOIN_ADDRESS_UNKNOWN_MESSAGE), {
      userTitle: 'Wallet not imported',
    });
  }
};

export const DogecoinOrLitecoinChain = chain_name => {
  const isBitcoinCash = chain_name === 'bitcoin_cash';
  const network = ALL_NETWORKS[chain_name];

  return {
    isValidAddress: ({address}) => {
      try {
        bitcoin.address.toOutputScript(
          convertAddress(address, chain_name),
          network,
        );
        return !isUnusedSegwitAddress(address);
      } catch (e) {
        return false;
      }
    },
    isValidPrivateKey: ({privateKey}) => {
      try {
        const ECPair = ECPairFactory(ecc);
        const keyPair = ECPair.fromWIF(privateKey, network);
        return !!keyPair?.publicKey;
      } catch (e) {
        return false;
      }
    },
    createWalletByPrivateKey: async ({privateKey, knownAddress}) => {
      const ECPair = ECPairFactory(ecc);
      const keyPair = ECPair.fromWIF(privateKey, network);
      let {address} = bitcoin.payments.p2pkh({
        pubkey: keyPair.publicKey,
        network: network,
      });
      if (isBitcoinCash) {
        address = toCashAddress(address).replace('bitcoincash:', '');
      }
      if (chain_name === 'litecoin') {
        address = await findLitecoinAddress({
          keyPair,
          legacy: address,
          knownAddress,
        });
      }
      return {
        address,
        privateKey: keyPair.toWIF(),
      };
    },
    getBalance: async ({address}) => {
      try {
        return await BitcoinFork.getBalance({
          chain: chainDetails[chain_name],
          address,
        });
      } catch (e) {
        console.error(`error in get balance from ${chain_name}`, e);
        throw e;
      }
    },
    getEstimateFee: async ({
      fromAddress,
      toAddress,
      amount,
      privateKey,
      feeMultiplier,
      estimateGas: virtualSize,
      feesType,
      sendsAll,
    }) => {
      try {
        const amountToSend = new BigNumber(amount);
        return await buildUTXO({
          privateKey,
          changeAddress: fromAddress,
          amount: amountToSend.times(new BigNumber(10).exponentiatedBy(8)),
          toAddress: toAddress,
          chain_name,
          network,
          isGenerateFee: true,
          feeMultiplier,
          virtualSize,
          feesType,
          sendsAll,
        });
      } catch (e) {
        console.error(`Error in ${chain_name} gas fee`, e);
        throw e;
      }
    },
    getTransactions: async ({address}) => {
      try {
        const transactions = await BitcoinFork.getTransactions({
          chain: chainDetails[chain_name],
          address,
        });
        if (Array.isArray(transactions)) {
          return transactions.map(item => {
            const txHash = item?.hash;
            return {
              amount: item?.amount.toString(),
              link: txHash,
              url: getExplorerTxUrl(chain_name, txHash),
              status: item?.status ? 'SUCCESS' : 'Pending',
              date: new Date(item?.timestamp), //new Date(transaction.raw_data.timestamp),
              from: item?.from,
              to: item?.to,
              totalCourse: '0$',
              transactionType: 'regular',
              blockNumber: item?.blockNumber ?? null,
              confirmations: item?.confirmations ?? null,
            };
          });
        }
        throw new Error('The history could not be read');
      } catch (e) {
        console.error(`error getting transactions for ${chain_name} ${e}`);
        throw e;
      }
    },
    getTransaction: async ({txHash, address, deriveAddresses}) => {
      try {
        const allAddresses = deriveAddresses?.map?.(item => item?.address);
        const response = await BitcoinFork.getTransaction({
          transactionId: txHash,
          chain: chainDetails[chain_name],
          address,
          derive_addresses: allAddresses,
        });
        if (!response) return {data: null};
        return {
          data: {
            amount: response?.amount?.toString(),
            link: txHash,
            url: getExplorerTxUrl(chain_name, txHash),
            status: response?.status ? 'SUCCESS' : 'Pending',
            date: response?.timestamp ? new Date(response?.timestamp) : null,
            from: response?.from,
            to: response?.to,
            totalCourse: '0$',
            blockNumber: response?.blockNumber ?? null,
            confirmations: response?.confirmations ?? null,
          },
        };
      } catch (e) {
        console.error(`error getting transaction for ${chain_name} ${e}`);
        return {data: null};
      }
    },
    send: async ({to, from, amount, privateKey, transactionFee}) => {
      try {
        const amountToSend = new BigNumber(amount);
        const built = await buildUTXO({
          privateKey: privateKey,
          changeAddress: from,
          toAddress: to,
          amount: amountToSend.times(new BigNumber(10).exponentiatedBy(8)),
          fee: transactionFee,
          chain_name,
          network,
        });

        if (built) {
          return await BitcoinFork.createTransaction({
            chain: chainDetails[chain_name],
            txHex: built,
            txid: bitcoin.Transaction.fromHex(built).getId(),
          });
        } else {
          throw new Error('no built found');
        }
      } catch (e) {
        console.error(`Error in send ${chain_name} transaction`, e);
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
        console.error(`No transaction id found for ${chain_name}`);
        return null;
      }
      return new Promise(resolve => {
        let numberOfRetries = 0;
        let timer = setInterval(async () => {
          try {
            numberOfRetries += 1;
            console.log(
              `[${Date.now()}]in waitForConfirmation, going to call ${chain_name}, transactionID: ${transactionID}`,
            );
            const isConfirmed = await BitcoinFork.getTransaction({
              chain: chainDetails[chain_name],
              transactionId: transactionID,
            });
            // status alone is not proof of confirmation: some providers
            // report mempool txs as confirmed (Blockchair block_id -1),
            // so also require a real block height.
            if (isConfirmed?.status && Number(isConfirmed?.blockNumber) > 0) {
              clearInterval(timer);
              resolve(isConfirmed);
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
  };
};

const buildUTXO = async ({
  privateKey,
  changeAddress,
  toAddress,
  amount,
  fee,
  chain_name,
  network,
  isGenerateFee,
  feeMultiplier,
  virtualSize,
  feesType,
  sendsAll,
}) => {
  if (isUnusedSegwitAddress(toAddress)) {
    throw notSentError('The recipient is not a Litecoin address.');
  }
  let vSize = virtualSize;
  let createdTx;
  let fees;
  let estimate;
  const feeRate = isGenerateFee
    ? validateNumber(
        await BitcoinFork.getTransactionFees({chain: chainDetails[chain_name]}),
      ) || 20
    : null;
  const normal = feeMultiplier?.normal || 1.4;
  const recommended = feeMultiplier?.recommended || 1.65;
  const multiplier = feesType === 'normal' ? normal : recommended;
  const totalFeeRate = Math.round(feeRate * multiplier);
  if (!vSize) {
    const utxos = await BitcoinFork.getUTXO({
      chain: chainDetails[chain_name],
      address: changeAddress,
    });
    const ECPair = ECPairFactory(ecc);
    const keyPair = ECPair.fromWIF(privateKey, network);
    const tx = new bitcoin.Psbt({network: network});
    if (fee) {
      const feeBn = convertToSmallAmount(fee, 8);
      fees = new BigNumber(feeBn ? feeBn?.toString() : 10000);
    }
    const amountSats = BigInt(new BigNumber(amount).toFixed(0));
    const needed = amountSats + BigInt(fees?.toFixed(0) ?? 0);
    if (sumCoins(utxos) < needed) {
      throw new Error('Insufficient balance to broadcast transaction');
    }
    // Only use the required utxos
    const estimateWith = coins => {
      const toScript = address =>
        bitcoin.address.toOutputScript(
          convertAddress(address, chain_name),
          network,
        );
      const receiver = toScript(toAddress);
      const own = toScript(changeAddress);
      return pickCoinsForEstimate({
        coins,
        amount: amountSats,
        feeRate: totalFeeRate,
        chain_name,
        sizeOf: (inputCount, hasChange) =>
          getPaymentSize({
            // ltc1… is spent like bc1q…, all others like an address with 1.
            chain_name:
              own.length === P2WPKH_SCRIPT_BYTES ? 'bitcoin' : 'bitcoin_legacy',
            isUncompressed: !keyPair.compressed,
            inputCount,
            outputs: hasChange ? [receiver, own] : [receiver],
          }),
        sendsAll,
      });
    };
    // Every coin with the value its own transaction proves. Only Litecoin has
    // segwit coins here; the others always come with their transaction.
    const proveCoins = async picked => {
      const requested = picked.map(item => ({
        fromAddress: changeAddress,
        txid: item.hash,
        value: item.value,
        vout: item?.vout,
      }));
      const resp = await BitcoinFork.fetchTransactionDetails({
        chain: chainDetails[chain_name],
        transactionData: requested,
        address: changeAddress,
      });
      return provePrevouts({
        requested,
        rows: resp?.data,
        fetchRawTx:
          chain_name === 'litecoin'
            ? async txid =>
                (await Mempool.fetchTransactionHex({chain: 'ltc', txid}))?.data
            : null,
        isEstimate: isGenerateFee,
      });
    };
    const isBitcoincash = chain_name === 'bitcoin_cash';
    let usableCoins = utxos;
    let usedUTXOs;
    let inputData;
    // Anybody can send any number of token coins, so once there is one, all
    // others are looked at together, not one with each round. A server that
    // cannot answer for all of them leaves it to the rounds.
    let areAllChecked = false;
    const findOtherTokenCoins = async () => {
      if (areAllChecked) {
        return [];
      }
      areAllChecked = true;
      try {
        const others = usableCoins.filter(coin => !usedUTXOs.includes(coin));
        return others.length
          ? (await proveCoins(others)).filter(holdsCashToken)
          : [];
      } catch (e) {
        console.warn('Not all coins could be checked for tokens', e?.message);
        return [];
      }
    };
    for (;;) {
      estimate = isGenerateFee ? estimateWith(usableCoins) : undefined;
      usedUTXOs = estimate?.picked ?? pickCoins(usableCoins, needed);
      inputData = await proveCoins(usedUTXOs);
      // Only its own transaction says that a coin holds a token, so the choice
      // is made again without the ones found.
      const tokenCoins = isBitcoincash ? inputData.filter(holdsCashToken) : [];
      if (!tokenCoins.length) {
        break;
      }
      tokenCoins.push(...(await findOtherTokenCoins()));
      usableCoins = usableCoins.filter(
        ({hash, vout}) =>
          !tokenCoins.some(
            coin => coin.txid === hash && Number(coin.vout) === Number(vout),
          ),
      );
      const left = sumCoins(usableCoins);
      if (!left || (!sendsAll && left < needed)) {
        throw notSentError(
          `The wallet can send ${parseBalance(
            left.toString(),
            8,
          )} BCH. The rest is on coins that hold CashTokens, which this wallet cannot send.`,
        );
      }
    }
    // An estimate leaves the fee out of its transaction: only the size counts.
    const {change, extraFee} =
      estimate ?? splitChange(sumCoins(usedUTXOs) - needed, chain_name);
    if (usableCoins !== utxos && estimate) {
      estimate.spendable ??= sumCoins(usableCoins);
    }
    let extraInput = {};
    if (isBitcoincash) {
      const hashType =
        bitcoin.Transaction.SIGHASH_ALL |
        bitcoin.Transaction.SIGHASH_BITCOINCASHBIP143;
      extraInput = {
        sighashType: hashType,
      };
    }
    inputData.map(utxo => {
      if (utxo.scriptpubkey) {
        tx.addInput({
          hash: utxo.txid,
          index: utxo.vout,
          sequence: 0xfffffffd,

          witnessUtxo: {
            // eslint-disable-next-line no-undef
            script: Buffer.from(utxo.scriptpubkey, 'hex'),
            value: utxo.value, // value in satoshi
          },
          ...extraInput,
        });
      } else if (utxo.txhash) {
        tx.addInput({
          hash: utxo.txid,
          index: utxo.vout,
          sequence: 0xfffffffd,
          // eslint-disable-next-line no-undef
          nonWitnessUtxo: Buffer.from(utxo.txhash, 'hex'),
          ...extraInput,
        });
      }
    });

    // Add outputs
    tx.addOutput({
      address: convertAddress(toAddress, chain_name),
      value: Number(estimate?.paid ?? amount),
    });
    if (change > 0n) {
      tx.addOutput({
        address: convertAddress(changeAddress, chain_name),
        value: Number(change),
      });
    }
    // Estimating (no fee yet): the library's default-style limit. For a real
    // send the limit is set below, once the size is known.
    if (!fees) {
      tx.setMaximumFeeRate(10000);
    }

    // Sign inputs
    await tx.signAllInputsAsync(keyPair);
    const validator = (pubkey, msghash, signature) =>
      ECPair.fromPublicKey(pubkey).verify(msghash, signature);
    const isvalidate = tx.validateSignaturesOfAllInputs(validator);
    if (!isvalidate) {
      throw new Error(`Error in validation of ${chain_name} transaction`);
    }
    tx.finalizeAllInputs();
    if (fees) {
      // What a transaction pays is fixed by its inputs and outputs. It must
      // not be more than the fee the user was shown, except for a rest too
      // small to come back. The library's own rate check gets that fee's rate
      // as its limit.
      const maxFee = fees.toNumber() + Number(extraFee);
      if (tx.getFee() > maxFee) {
        throw new Error(
          `This ${chain_name} transaction would pay a higher fee than shown, so it was not sent.`,
        );
      }
      const size = tx.extractTransaction(true).virtualSize();
      tx.setMaximumFeeRate(Math.floor(maxFee / size) + 1);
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

const convertAddress = (address, chain_name) => {
  const isBitcoinCash = chain_name === 'bitcoin_cash';
  if (
    isBitcoinCash &&
    !address?.startsWith('1') &&
    !address?.startsWith('bitcoincash:')
  ) {
    return `bitcoincash:${address}`;
  }
  return address;
};
