import {
  DEFAULT_PROTOCOL_PARAMETERS,
  KoiosProvider,
  MeshWallet,
  Transaction,
} from '@meshsdk/core';
import axios from 'axios';
import {
  convertToSmallAmount,
  getExplorerTxUrl,
  parseBalance,
} from 'dok-wallet-blockchain-networks/helper';
import {CardanoChainService} from 'dok-wallet-blockchain-networks/service/cardanoChain';
import {
  getCardanoStakeAddress,
  isValidCardanoAddress,
} from 'dok-wallet-blockchain-networks/helper/cardanoAddress';
import {requireAmount} from 'dok-wallet-blockchain-networks/helper/requireHistory';
import {
  buildScanProxyUrl,
  rpcSessionAdapter,
} from 'dok-wallet-blockchain-networks/rpcUrls/rpcSession';
import {
  broadcastStep,
  isMaybeSent,
  refuseOtherWalletPhrase,
} from 'dok-wallet-blockchain-networks/helper/sendErrors';

// Created on first SDK use so balance/transaction reads — which are plain
// HTTP — never load @meshsdk/core.
let providerInstance;
const provider = () => {
  if (!providerInstance) {
    providerInstance = new KoiosProvider(buildScanProxyUrl('cardano'));
    providerInstance._axiosInstance.defaults.adapter = rpcSessionAdapter;
  }
  return providerInstance;
};

// Koios answers a submit it refuses with an HTTP error (the ledger's reason
// in the body); Mesh throws that answer as JSON text. No answer, or a gateway
// error, may still mean the transaction reached the network.
const isCardanoNodeRefusal = e => {
  try {
    const {status} = JSON.parse(typeof e === 'string' ? e : e?.message) ?? {};
    return typeof status === 'number' && status < 502;
  } catch {
    return false;
  }
};

export const CardanoChain = () => {
  const recall = async key => {
    const wallet = new MeshWallet({
      key,
      networkId: 1,
      fetcher: provider(),
      submitter: provider(),
    });
    await wallet.init();
    return wallet;
  };

  return {
    isValidAddress: ({address}) => isValidCardanoAddress(address),
    getBalance: async ({address}) => {
      try {
        const resp = await CardanoChainService.getCardanoBalance(address);
        return resp.data;
      } catch (e) {
        console.error('error in get balance from cardano', e);
        throw e;
      }
    },
    // Staked ADA stays in the balance; only the rewards are kept apart, on the
    // stake address. Koios lists no address that was never staked. Not with
    // Mesh: every refresh would load it, and its fetchAccountInfo fails for
    // those addresses.
    getStakingBalance: async ({address}) => {
      const stakeAddress = getCardanoStakeAddress(address);
      if (!stakeAddress) {
        return {stakingBalance: '0'};
      }
      const {data} = await axios.post(
        '/account_info',
        {_stake_addresses: [stakeAddress]},
        {
          baseURL: buildScanProxyUrl('cardano'),
          adapter: rpcSessionAdapter,
          timeout: 10000,
        },
      );
      if (Array.isArray(data) && !data.length) {
        return {stakingBalance: '0'};
      }
      const account = Array.isArray(data)
        ? data.find(item => item?.stake_address === stakeAddress)
        : null;
      return {stakingBalance: requireAmount(account?.rewards_available)};
    },
    getTokenBalance: () => {
      return '0';
    },
    getEstimateFee: async ({toAddress, amount, fromAddress}) => {
      try {
        const wallet = await recall({type: 'address', address: fromAddress});
        const fee = await buildTransaction({
          from: fromAddress,
          wallet,
          amount,
          to: toAddress,
        });
        const finalFee = fee + 0n;
        return {
          fee: parseBalance(finalFee.toString(), 6),
          estimateGas: 0,
          gasFee: 0,
        };
      } catch (e) {
        console.error('Error in cardano gas fee', e);
        throw e;
      }
    },
    getEstimateFeeForToken: async () => {
      return null;
    },
    getTransactions: async ({address}) => {
      try {
        const transactions = await CardanoChainService.getCardanoTransactions(
          address,
        );

        if (Array.isArray(transactions)) {
          return transactions.map(item => {
            const txHash = item?.txHash;
            return {
              amount: item?.amount?.toString(),
              link: txHash,
              url: getExplorerTxUrl('cardano', txHash),
              status: 'SUCCESS',
              date: new Date(item.timestamp),
              from: item?.from,
              to: item?.to,
              totalCourse: '0$',
              transactionType: 'regular', // not easy to get blockNumber and confirmations
            };
          });
        }
        throw new Error('The history could not be read');
      } catch (e) {
        console.error('error in get balance from cardano', e);
        throw e;
      }
    },
    getTransaction: async ({txHash, address}) => {
      try {
        const transaction = await CardanoChainService.getCardanoTransaction({
          txHash,
          address,
        });
        if (transaction) {
          return {
            data: {
              amount: transaction?.amount?.toString(),
              link: txHash,
              url: getExplorerTxUrl('cardano', txHash),
              status: 'SUCCESS',
              date: new Date(transaction.timestamp),
              from: transaction?.from,
              to: transaction?.to,
              totalCourse: '0$',
              blockNumber: transaction?.blockNumber ?? null,
              confirmations: transaction?.confirmations ?? null,
            },
          };
        }
        return {data: null};
      } catch (e) {
        console.error('error in get transaction from cardano', e);
        return {data: null};
      }
    },
    getTokenTransactions: async () => {
      return [];
    },
    send: async ({from, to, amount, phrase, transactionFee}) => {
      try {
        const wallet = await recall({
          type: 'mnemonic',
          words: phrase.split(' '),
        });
        refuseOtherWalletPhrase(await wallet.getChangeAddress(), from);
        const unsignedTx = await buildTransaction({
          wallet,
          from,
          amount,
          transactionFee,
          to,
        });
        const signedTx = await wallet.signTx(unsignedTx);
        // Submit the transaction
        return await broadcastStep(
          () => wallet.submitTx(signedTx),
          isCardanoNodeRefusal,
        );
      } catch (e) {
        console.error('Error in send cardano transaction', e);
        // A refusal written for the user, or a submit that may have been
        // sent; any other error ends in no hash.
        if (e?.userTitle || isMaybeSent(e)) {
          throw e;
        }
      }
    },
    sendToken: () => {
      return null;
    },
    waitForConfirmation: async ({transaction}) => {
      return new Promise(resolve => {
        provider().onTxConfirmed(transaction, () => {
          resolve(true);
        });
        setTimeout(() => {
          resolve('pending');
        }, 90000); // 90 seconds
      });
    },
  };
};

// A payment is paid from the ADA-only coins alone when they hold the amount
// plus this much: about 1 ADA for the change and room for the fee. Coins
// that hold tokens then stay as they are.
const ADA_ONLY_MARGIN = 1500000n;

const isAdaOnlyUtxo = utxo =>
  utxo.output.amount.every(asset => asset.unit === 'lovelace');

const sumLovelace = utxos =>
  utxos.reduce(
    (sum, utxo) =>
      utxo.output.amount.reduce(
        (total, asset) =>
          asset.unit === 'lovelace' ? total + BigInt(asset.quantity) : total,
        sum,
      ),
    0n,
  );

// Every token the coins hold, summed per unit.
const sumTokens = utxos => {
  const tokens = new Map();
  for (const utxo of utxos) {
    for (const asset of utxo.output.amount) {
      if (asset.unit !== 'lovelace') {
        tokens.set(
          asset.unit,
          (tokens.get(asset.unit) ?? 0n) + BigInt(asset.quantity),
        );
      }
    }
  }
  return [...tokens].map(([unit, quantity]) => ({
    unit,
    quantity: quantity.toString(),
  }));
};

const formatAda = lovelace => parseBalance(lovelace.toString(), 6);

const notSent = message =>
  Object.assign(new Error(message), {userTitle: 'Transaction not sent'});

// The change goes back to the sender with every token of the spent coins,
// so it must hold the network's minimum ADA for its size.
const refuseSmallChange = ({tx, from, tokens, finalChange, maxSend}) => {
  if (!tokens.length && finalChange <= 0n) {
    return;
  }
  const minChange = tx.txBuilder.calculateMinLovelaceForOutput({
    address: from,
    amount: [
      {
        unit: 'lovelace',
        quantity: (finalChange > 0n ? finalChange : 0n).toString(),
      },
      ...tokens,
    ],
  });
  if (finalChange >= minChange) {
    return;
  }
  const canSend = maxSend - minChange;
  const advice =
    canSend > 0n
      ? `You can send up to ${formatAda(canSend)} ADA.`
      : 'Add ADA to this address first.';
  throw Object.assign(
    notSent(
      tokens.length
        ? `The tokens on this address need ${formatAda(
            minChange,
          )} ADA to stay with them. ${advice}`
        : `The ADA left after this payment is below the network minimum of ${formatAda(
            minChange,
          )} ADA. ${advice}`,
    ),
    {smallChange: true},
  );
};

const buildTransaction = async ({wallet, from, to, amount, transactionFee}) => {
  if (!from) {
    throw new Error('Could not get sender address');
  }
  const utxos = await wallet.getUtxos();
  if (!utxos || utxos.length === 0) {
    throw new Error('No UTXOs available in sender wallet');
  }

  // Convert input amounts to BigInt for precise calculations
  const amountToSend = BigInt(convertToSmallAmount(amount, 6));
  let fee = 0n;
  if (transactionFee) {
    fee = BigInt(convertToSmallAmount(transactionFee, 6));
  }

  // The same coins are chosen for the fee estimate and the send: the margin
  // does not depend on the fee. Many small ADA-only coins can cost more fee
  // than the margin leaves for the change; the token coins then pay too (a
  // higher fee only makes the ADA-only change smaller, so the send, given
  // the estimate's fee, makes the same choice).
  const adaOnlyUtxos = utxos.filter(isAdaOnlyUtxo);
  const build = inputs =>
    buildFromInputs({
      wallet,
      from,
      to,
      inputs,
      amountToSend,
      fee,
      transactionFee,
    });
  if (
    adaOnlyUtxos.length < utxos.length &&
    sumLovelace(adaOnlyUtxos) >= amountToSend + ADA_ONLY_MARGIN
  ) {
    try {
      return await build(adaOnlyUtxos);
    } catch (e) {
      if (!e?.smallChange) {
        throw e;
      }
    }
  }
  return build(utxos);
};

const buildFromInputs = async ({
  wallet,
  from,
  to,
  inputs,
  amountToSend,
  fee,
  transactionFee,
}) => {
  const totalNeeded = amountToSend + fee;
  const totalAvailableLovelace = sumLovelace(inputs);
  const tokens = sumTokens(inputs);

  // Check if there's enough Lovelace
  if (totalAvailableLovelace < totalNeeded) {
    throw new Error(
      `Insufficient funds. Available: ${totalAvailableLovelace.toString()} Lovelace, ` +
        `Required: ${totalNeeded.toString()} Lovelace (including fee)`,
    );
  }

  // Calculate change amount
  const changeAmount = totalAvailableLovelace - totalNeeded;

  // Build transaction
  let tx = new Transaction({initiator: wallet});
  tx.txBuilder.reset();
  tx.setTxInputs(inputs);

  // Add recipient output
  tx.txBuilder.txOut(to, [
    {unit: 'lovelace', quantity: amountToSend.toString()},
  ]);

  // Add change output if there's any change or any token to return
  if (changeAmount > 0 || tokens.length) {
    tx.txBuilder.txOut(from, [
      {unit: 'lovelace', quantity: changeAmount.toString()},
      ...tokens,
    ]);
  }
  if (fee > 0) {
    tx.txBuilder.setFee(fee.toString());
  } else {
    tx.txBuilder.setFee(DEFAULT_PROTOCOL_PARAMETERS.minFeeB);
  }

  // Build and sign the transaction
  const unsignedTx = await tx.build(false);
  const finalFee = transactionFee ? fee : tx.txBuilder.calculateFee();
  refuseSmallChange({
    tx,
    from,
    tokens,
    finalChange: totalAvailableLovelace - amountToSend - finalFee,
    maxSend: totalAvailableLovelace - finalFee,
  });
  if (transactionFee) {
    return unsignedTx;
  }
  return finalFee;
};
