import {
  convertToSmallAmount,
  fetchRequest,
  getExplorerTxUrl,
  parseBalance,
  validateNumber,
} from 'dok-wallet-blockchain-networks/helper';
import {
  getAptosRefusalReason,
  getAptosTxPayload,
} from 'dok-wallet-blockchain-networks/helper/aptosTxReview';
import {IS_SANDBOX} from 'dok-wallet-blockchain-networks/config/config';
import {getRPCUrl} from 'dok-wallet-blockchain-networks/rpcUrls/rpcUrls';
import {Buffer} from 'buffer';
import {
  broadcastStep,
  isMaybeSent,
} from 'dok-wallet-blockchain-networks/helper/sendErrors';

// The dApp's origin, as a browser wallet reports `application`.
const toOrigin = url => {
  try {
    return new URL(url).origin;
  } catch (e) {
    return url || undefined;
  }
};

let aptosSdk;
const getAptosSdk = () => (aptosSdk ??= require('@aptos-labs/ts-sdk'));

const APT_COIN = '0x1::aptos_coin::AptosCoin';

export const AptosChain = () => {
  let aptosProviderInstance;
  const aptosProvider = () => {
    if (!aptosProviderInstance) {
      const {Aptos, AptosConfig, Network} = getAptosSdk();
      aptosProviderInstance = new Aptos(
        new AptosConfig({
          network: IS_SANDBOX ? Network.TESTNET : Network.MAINNET,
        }),
      );
    }
    return aptosProviderInstance;
  };

  const fetchAptosApi = path => fetchRequest(`${getRPCUrl('aptos')}${path}`);

  const fetchAptosBalance = async (address, asset) => {
    const balance = await fetchAptosApi(
      `/accounts/${address}/balance/${asset}`,
    );
    return balance?.toString() || '0';
  };

  const getAccountFromPrivateKey = privateKey => {
    const {Account, Ed25519PrivateKey} = getAptosSdk();
    const pk = new Ed25519PrivateKey(privateKey);
    return Account.fromPrivateKey({
      privateKey: pk,
      legacy: true,
    });
  };

  // Signs here, then submits. An answer from the node (HTTP 4xx) turns the
  // payment down; anything else from the submit may have reached the network.
  const signAndSubmitPayment = async (signer, transaction) => {
    const provider = aptosProvider();
    const senderAuthenticator = provider.transaction.sign({
      signer,
      transaction,
    });
    return broadcastStep(
      () =>
        provider.transaction.submit.simple({transaction, senderAuthenticator}),
      e => e?.status >= 400 && e?.status < 500,
    );
  };

  const prepareTransaction = async ({
    fromAddress,
    toAddress,
    amount,
    gasPrice,
    coinType,
    estimateGas,
  }) => {
    return aptosProvider().transferCoinTransaction({
      sender: fromAddress,
      recipient: toAddress,
      amount,
      coinType,
      options: {
        gasUnitPrice: gasPrice,
        maxGasAmount: estimateGas,
      },
    });
  };
  // WalletConnect: a function id the review screen could not read, or one
  // that hands the account to another key, is never signed.
  const assertSignable = payload => {
    const reason = getAptosRefusalReason(payload);
    if (reason) {
      throw new Error(`${reason} It was not signed.`);
    }
  };
  const buildTransactionFromPayload = async ({sender, payload}) => {
    return aptosProvider().transaction.build.simple({
      sender,
      data: {
        function: payload?.function,
        typeArguments: payload?.type_arguments ?? payload?.typeArguments ?? [],
        functionArguments: payload?.arguments ?? payload?.functionArguments,
      },
    });
  };
  const calculateFee = async ({transaction, privateKey}) => {
    const account = getAccountFromPrivateKey(privateKey);
    const [userTransactionResponse] =
      await aptosProvider().transaction.simulate.simple({
        signerPublicKey: account.publicKey,
        transaction,
      });
    if (
      !userTransactionResponse?.success &&
      !userTransactionResponse?.vm_status?.includes('0x203ed')
    ) {
      throw new Error('Simulation is failed for aptos chain');
    }
    const gasPrice =
      validateNumber(userTransactionResponse?.gas_unit_price) || 0;
    const gasUsed = validateNumber(userTransactionResponse?.gas_used) || 0;
    if (!gasPrice || !gasUsed) {
      throw new Error('gas price or gas used is not valid');
    }
    return {
      gasPrice,
      gasUsed,
    };
  };
  return {
    isValidAddress: ({address}) => {
      try {
        return !!getAptosSdk().AccountAddress.fromStringStrict(address);
      } catch {
        return false;
      }
    },
    isValidPrivateKey: async ({privateKey}) => {
      try {
        const {Ed25519PrivateKey} = getAptosSdk();
        return !!new Ed25519PrivateKey(privateKey);
      } catch (e) {
        return false;
      }
    },
    createWalletByPrivateKey: async ({privateKey}) => {
      const account = getAccountFromPrivateKey(privateKey);
      return {
        address: account?.accountAddress?.toString(),
        privateKey: privateKey,
      };
    },
    // AIP-62 (as Petra): sign the "APTOS\n…" full message text and return it
    // as `fullMessage`. The `application` line is the origin WalletConnect
    // Verify confirmed (`verifiedOrigin`), never the URL the dApp claims in
    // its metadata; without a verified origin the line is left out, so the
    // signature cannot be passed off as one made for another site.
    signMessage: ({signTypeData, privateKey, chainId, verifiedOrigin}) => {
      try {
        const input =
          typeof signTypeData === 'string'
            ? {message: signTypeData}
            : signTypeData || {};
        const {message} = input;
        if (typeof message !== 'string') {
          throw new Error(
            'Invalid aptos_signMessage: message must be a string',
          );
        }
        const nonce = input.nonce == null ? '' : String(input.nonce);
        const account = getAccountFromPrivateKey(privateKey);
        const address = account.accountAddress.toString();
        const application =
          input.application && verifiedOrigin
            ? toOrigin(verifiedOrigin)
            : undefined;
        const aptosChainId = input.chainId
          ? Number(String(chainId).split(':').pop())
          : undefined;
        const lines = ['APTOS'];
        if (input.address) {
          lines.push(`address: ${address}`);
        }
        if (application) {
          lines.push(`application: ${application}`);
        }
        if (aptosChainId !== undefined) {
          lines.push(`chainId: ${aptosChainId}`);
        }
        lines.push(`message: ${message}`, `nonce: ${nonce}`);
        const fullMessage = lines.join('\n');
        const signature = account.sign(Buffer.from(fullMessage, 'utf8'));
        return {
          address,
          application,
          chainId: aptosChainId,
          fullMessage,
          message,
          nonce,
          prefix: 'APTOS',
          signature: signature.toString(),
        };
      } catch (e) {
        console.error('Error in aptos signMessage', e);
        throw e;
      }
    },
    signRawTransaction: async ({payload, privateKey}) => {
      try {
        const txPayload = getAptosTxPayload(
          'aptos_signTransaction',
          payload?.transactionData,
        );
        assertSignable(txPayload);
        const account = getAccountFromPrivateKey(privateKey);
        const transaction = await buildTransactionFromPayload({
          sender: account.accountAddress,
          payload: txPayload,
        });
        const senderAuthenticator =
          account.signTransactionWithAuthenticator(transaction);
        const {generateSignedTransaction} = getAptosSdk();
        const signedTransaction = generateSignedTransaction({
          transaction,
          senderAuthenticator,
        });
        return {
          // eslint-disable-next-line no-undef
          signedTransaction: Buffer.from(signedTransaction).toString('base64'),
        };
      } catch (e) {
        console.error('Error in aptos signRawTransaction', e);
        throw e;
      }
    },
    sendRawTransaction: async ({signTypeData, privateKey}) => {
      try {
        const txPayload = getAptosTxPayload(
          'aptos_signAndSubmitTransaction',
          signTypeData,
        );
        assertSignable(txPayload);
        const account = getAccountFromPrivateKey(privateKey);
        const transaction = await buildTransactionFromPayload({
          sender: account.accountAddress,
          payload: txPayload,
        });
        const committedTransaction = await signAndSubmitPayment(
          account,
          transaction,
        );
        return {hash: committedTransaction?.hash};
      } catch (e) {
        console.error('Error in aptos sendRawTransaction', e);
        throw e;
      }
    },
    getBalance: async ({address}) => {
      try {
        return await fetchAptosBalance(address, APT_COIN);
      } catch (e) {
        console.error('error in get balance from aptos', e);
        return '0';
      }
    },
    getTokenBalance: async ({address, contractAddress}) => {
      try {
        // Extract base address (before ::) for FA lookup
        const faAddress = contractAddress.split('::')[0];
        return await fetchAptosBalance(address, faAddress);
      } catch (e) {
        console.error(`error getting token balance for aptos ${e}`);
        return '0';
      }
    },
    getEstimateFee: async ({toAddress, amount, privateKey, fromAddress}) => {
      try {
        const transaction = await prepareTransaction({
          fromAddress,
          toAddress,
          amount: convertToSmallAmount(amount, 8),
          coinType: APT_COIN,
        });
        const {gasPrice, gasUsed} = await calculateFee({
          transaction,
          privateKey,
        });
        return {
          fee: parseBalance((gasUsed * gasPrice).toString(), 8),
          estimateGas: gasUsed,
          gasFee: gasPrice,
        };
      } catch (e) {
        console.error('Error in aptos gas fee', e);
        throw e;
      }
    },
    getEstimateFeeForToken: async ({
      toAddress,
      amount,
      privateKey,
      fromAddress,
      contractAddress,
      decimals,
    }) => {
      try {
        const transaction = await prepareTransaction({
          fromAddress,
          toAddress,
          amount: convertToSmallAmount(amount, decimals),
          coinType: contractAddress,
        });

        const {gasPrice, gasUsed} = await calculateFee({
          transaction,
          privateKey,
        });

        return {
          fee: parseBalance((gasUsed * gasPrice).toString(), 8),
          estimateGas: gasUsed,
          gasFee: gasPrice,
        };
      } catch (e) {
        console.error('Error in aptos gas fee', e);
        throw e;
      }
    },
    getTransactions: async ({address}) => {
      try {
        const transactions = await fetchAptosApi(
          `/accounts/${address}/transactions?limit=10`,
        );
        if (!Array.isArray(transactions)) {
          return [];
        }
        const finalData = [];
        transactions.forEach(item => {
          if (item?.type !== 'user_transaction') {
            return;
          }
          const payload = item?.payload;
          const coinType = payload?.type_arguments?.[0];
          const isTransfer =
            payload?.function === '0x1::aptos_account::transfer' ||
            ((payload?.function === '0x1::coin::transfer' ||
              payload?.function === '0x1::aptos_account::transfer_coins') &&
              coinType === APT_COIN);
          if (!isTransfer) {
            return;
          }
          const txHash = item?.hash;
          const args = payload?.arguments || [];
          const toAddress = args[0];
          const amount = args[1];
          if (!amount) {
            return;
          }
          finalData.push({
            amount: amount?.toString(),
            link: txHash,
            url: getExplorerTxUrl('aptos', txHash),
            status: item?.success ? 'SUCCESS' : 'Failed',
            date: Math.floor(Number(item?.timestamp) / 1000),
            from: item?.sender,
            to: toAddress,
            totalCourse: '0$',
            transactionType: 'regular',
            blockNumber: item?.version,
          });
        });
        return finalData;
      } catch (e) {
        console.error(`error getting transactions for aptos ${e}`);
        return [];
      }
    },
    getTransaction: async ({txHash}) => {
      try {
        if (!txHash) {
          return {data: null};
        }
        const item = await fetchAptosApi(`/transactions/by_hash/${txHash}`);
        if (!item || item?.type !== 'user_transaction') {
          return null;
        }
        const payload = item?.payload;
        const args = payload?.arguments || [];
        const toAddress = args[0];
        const amount = args[1];
        if (!amount) {
          return null;
        }
        let confirmations = null;
        const txVersion = item?.version
          ? parseInt(String(item.version), 10)
          : null;
        if (txVersion !== null) {
          try {
            const ledgerInfo = await fetchAptosApi('/');
            const currentVersion = parseInt(
              String(ledgerInfo?.ledger_version),
              10,
            );
            confirmations = currentVersion - txVersion;
          } catch (e) {
            console.warn('Could not fetch ledger info for confirmations', e);
          }
        }
        return {
          data: {
            amount: amount?.toString(),
            link: txHash,
            url: getExplorerTxUrl('aptos', txHash),
            status: item?.success ? 'SUCCESS' : 'Failed',
            date: Math.floor(Number(item?.timestamp) / 1000),
            from: item?.sender,
            to: toAddress,
            totalCourse: '0$',
            blockNumber: txVersion,
            confirmations,
          },
        };
      } catch (e) {
        console.error(`error getting transaction for aptos ${e}`);
        return {data: null};
      }
    },
    getTokenTransactions: async () => {
      return [];
    },
    send: async ({to, from, amount, privateKey, estimateGas, gasFee}) => {
      try {
        const account = getAccountFromPrivateKey(privateKey);
        const transaction = await prepareTransaction({
          fromAddress: from,
          toAddress: to,
          amount: convertToSmallAmount(amount, 8),
          coinType: APT_COIN,
          gasPrice: gasFee,
          estimateGas,
        });

        const committedTransaction = await signAndSubmitPayment(
          account,
          transaction,
        );
        return committedTransaction?.hash;
      } catch (e) {
        console.error('Error in send aptos transaction', e);
        if (isMaybeSent(e)) {
          throw e;
        }
      }
    },
    sendToken: async ({
      from,
      contractAddress,
      to,
      amount,
      privateKey,
      decimal,
      gasFee,
      estimateGas,
    }) => {
      try {
        const account = getAccountFromPrivateKey(privateKey);
        const transaction = await prepareTransaction({
          fromAddress: from,
          toAddress: to,
          amount: convertToSmallAmount(amount, decimal),
          coinType: contractAddress,
          gasPrice: gasFee,
          estimateGas,
        });
        const committedTransaction = await signAndSubmitPayment(
          account,
          transaction,
        );
        return committedTransaction?.hash;
      } catch (e) {
        console.error('Error in send aptos token transaction', e);
        if (isMaybeSent(e)) {
          throw e;
        }
      }
    },
    waitForConfirmation: async ({transaction}) => {
      const result = await aptosProvider().waitForTransaction({
        transactionHash: transaction,
        options: {
          // With it the library throws for a failed payment as for a lost
          // answer.
          checkSuccess: false,
          timeoutSecs: 120,
        },
      });
      return result?.success === false
        ? {status: 'failed', hash: transaction}
        : result;
    },
  };
};
