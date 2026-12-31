import {
  approveClaimDepositRequest,
  claimOnchainDeposit,
  generateLightningInvoiceViaBitcoinAddress,
  generateLightningInvoiceViaBolt11,
  generateLightningSparkAddress,
  getLightningBalance,
  getLightningTransaction,
  getLightningTransactions,
  isLightningAddressValid,
  prepareLightning,
  refundClaimRequest,
  sendLightning,
  waitForLightningConfirmation,
} from 'myWallet/wallet-lightning.service';
import {isUnusedSegwitAddress} from 'dok-wallet-blockchain-networks/helper/segwitAddress';
import {notSentError} from 'dok-wallet-blockchain-networks/helper/sendErrors';

export const BitcoinLightningChain = (_, phrase) => {
  return {
    getBalance: async () => {
      try {
        const balance = await getLightningBalance(phrase);
        if (balance == null) {
          throw new Error('The Lightning balance could not be read');
        }
        return balance;
      } catch (e) {
        console.error('Error getting lightning balance', e);
        throw e;
      }
    },
    isValidAddress: async ({address}) => {
      return (
        !isUnusedSegwitAddress(address) &&
        (await isLightningAddressValid(address, phrase))
      );
    },
    generateInvoiceViaBolt11: async currentPhrase => {
      return await generateLightningInvoiceViaBolt11(phrase ?? currentPhrase);
    },
    generateSparkAddress: async currentPhrase => {
      return await generateLightningSparkAddress(phrase ?? currentPhrase);
    },
    getTransactions: async () => {
      try {
        const transactions = await getLightningTransactions(phrase);
        if (!Array.isArray(transactions)) {
          throw new Error('The Lightning history could not be read');
        }
        return transactions;
      } catch (e) {
        console.error('Error getting lightning transactions', e);
        throw e;
      }
    },
    getTransaction: async ({txHash}) => {
      return await getLightningTransaction(phrase, txHash);
    },
    generateInvoiceViaBitcoinAddress: async currentPhrase => {
      return await generateLightningInvoiceViaBitcoinAddress(
        phrase ?? currentPhrase,
      );
    },
    getEstimateFee: async ({toAddress, amount}) => {
      if (isUnusedSegwitAddress(toAddress)) {
        throw notSentError('The recipient is not a Bitcoin address.');
      }
      return await prepareLightning(phrase, toAddress, amount);
    },
    // What is being paid is passed on, so the service sends the payment
    // prepared for exactly this recipient and amount.
    send: async ({to, amount} = {}) => {
      return await sendLightning(phrase, to, amount);
    },
    waitForConfirmation: async txData => {
      return await waitForLightningConfirmation(phrase, txData);
    },

    rejectClaimDeposit: async txData => {
      return await refundClaimRequest(phrase, txData);
    },
    approveClaimDeposit: async txData => {
      return await approveClaimDepositRequest(phrase, txData);
    },
    unClaimedOnChainDeposit: async () => {
      return await claimOnchainDeposit(phrase);
    },
  };
};
