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
  notSentError,
  TOKEN_DECIMALS_CHANGED_MESSAGE,
} from 'dok-wallet-blockchain-networks/helper/sendErrors';
import {
  requireAmount,
  requireHistory,
} from 'dok-wallet-blockchain-networks/helper/requireHistory';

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

// The library takes it with and without 0x, and with fewer digits.
const isZeroAddress = ({address}) => /^(0x)?0+$/i.test(address);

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
    return requireAmount(
      await fetchAptosApi(`/accounts/${address}/balance/${asset}`),
    );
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

  // Null when the node says that there is no such account or resource.
  const fetchResource = async (address, type) => {
    try {
      const resource = await fetchAptosApi(
        `/accounts/${address}/resource/${encodeURIComponent(type)}`,
      );
      return resource?.data;
    } catch (e) {
      if (e?.response?.status === 404) {
        return null;
      }
      throw e;
    }
  };

  // Aptos has two kinds of tokens: a coin named by its type
  // (address::module::Name), and the newer fungible asset named by its address
  // only (native USDC and USDT). Gives {coinType} or {assetAddress}, after
  // comparing the decimals on the network with the ones the wallet shows the
  // amount with.
  const readToken = async (contractAddress, decimals) => {
    const [address, isCoinType] = contractAddress.split('::');
    const coin = isCoinType
      ? await fetchResource(address, `0x1::coin::CoinInfo<${contractAddress}>`)
      : null;
    const info =
      coin ?? (await fetchResource(address, '0x1::fungible_asset::Metadata'));
    if (!info || Number(info.decimals) !== Number(decimals)) {
      throw notSentError(TOKEN_DECIMALS_CHANGED_MESSAGE);
    }
    return coin ? {coinType: contractAddress} : {assetAddress: address};
  };

  const prepareTransaction = async ({
    fromAddress,
    toAddress,
    amount,
    gasPrice,
    coinType,
    assetAddress,
    estimateGas,
  }) => {
    const options = {
      gasUnitPrice: gasPrice,
      maxGasAmount: estimateGas,
    };
    return assetAddress
      ? aptosProvider().transferFungibleAsset({
          // The library reads nothing but the address here.
          sender: {accountAddress: fromAddress},
          fungibleAssetMetadataAddress: assetAddress,
          recipient: toAddress,
          amount,
          options,
        })
      : aptosProvider().transferCoinTransaction({
          sender: fromAddress,
          recipient: toAddress,
          amount,
          coinType,
          options,
        });
  };
  // WalletConnect: a function id the review screen could not read, one that
  // hands the account to others, or a request for another account is never
  // signed.
  const assertSignable = (method, data, account) => {
    const reason = getAptosRefusalReason(
      method,
      data,
      account.accountAddress.toString(),
    );
    if (reason) {
      throw new Error(`${reason} It was not signed.`);
    }
  };
  const simulateTransaction = async (account, transaction) => {
    const [response] = await aptosProvider().transaction.simulate.simple({
      signerPublicKey: account.publicKey,
      transaction,
      // As much gas as the account can pay for. The library's own limit takes
      // 0.2 APT, and the node refuses an account that holds less.
      options: {estimateMaxGasAmount: true},
    });
    return response;
  };
  // {transaction, testRun}: what the wallet signs for a site's payload, and
  // the node's test run of it (null without one).
  const buildTransactionFromPayload = async ({account, payload}) => {
    const build = options =>
      aptosProvider().transaction.build.simple({
        sender: account.accountAddress,
        data: {
          function: payload?.function,
          typeArguments:
            payload?.type_arguments ?? payload?.typeArguments ?? [],
          functionArguments: payload?.arguments ?? payload?.functionArguments,
        },
        options,
      });
    const transaction = await build();
    const testRun = await simulateTransaction(account, transaction).catch(
      () => null,
    );
    // Without a good test run the library's limit stays.
    if (!testRun?.success) {
      return {transaction, testRun};
    }
    const {gas_unit_price, max_gas_amount} = transaction.rawTransaction;
    // Twice what the test run used, but never more than the library's limit.
    const maxGasAmount = Number(testRun.gas_used) * 2;
    return {
      transaction:
        maxGasAmount > 0 && maxGasAmount < Number(max_gas_amount)
          ? await build({maxGasAmount, gasUnitPrice: Number(gas_unit_price)})
          : transaction,
      testRun,
    };
  };
  const calculateFee = async ({transaction, privateKey}) => {
    const userTransactionResponse = await simulateTransaction(
      getAccountFromPrivateKey(privateKey),
      transaction,
    );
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
        getAptosSdk().AccountAddress.fromStringStrict(address);
        return !isZeroAddress({address});
      } catch {
        return false;
      }
    },
    isZeroAddress,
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
    // The fee of a site's transaction in octas, as {feeUnits}: what its test
    // run used (the signer makes a new one). Null for a payload the wallet
    // refuses to sign and without a good test run.
    // No keys: the node skips the check of the sender's key.
    estimateWalletConnectFee: async ({method, signTypeData, account}) => {
      if (getAptosRefusalReason(method, signTypeData, account)) {
        return null;
      }
      const payload = getAptosTxPayload(method, signTypeData);
      const {transaction, testRun} = await buildTransactionFromPayload({
        account: {accountAddress: account},
        payload,
      });
      if (!testRun?.success) {
        return null;
      }
      const price = BigInt(transaction.rawTransaction.gas_unit_price);
      return {feeUnits: (BigInt(testRun.gas_used) * price).toString()};
    },
    signRawTransaction: async ({payload, privateKey}) => {
      try {
        const txPayload = getAptosTxPayload(
          'aptos_signTransaction',
          payload?.transactionData,
        );
        const account = getAccountFromPrivateKey(privateKey);
        assertSignable(
          'aptos_signTransaction',
          payload?.transactionData,
          account,
        );
        const {transaction} = await buildTransactionFromPayload({
          account,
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
        const account = getAccountFromPrivateKey(privateKey);
        assertSignable('aptos_signAndSubmitTransaction', signTypeData, account);
        const {transaction} = await buildTransactionFromPayload({
          account,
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
        throw e;
      }
    },
    getTokenBalance: async ({address, contractAddress}) => {
      try {
        const balance = await fetchAptosBalance(address, contractAddress);
        // A fungible asset can be saved like a coin, with a made-up name
        // behind its address; the node knows it by the address only.
        return balance === '0' && contractAddress.includes('::')
          ? await fetchAptosBalance(address, contractAddress.split('::')[0])
          : balance;
      } catch (e) {
        console.error(`error getting token balance for aptos ${e}`);
        throw e;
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
          ...(await readToken(contractAddress, decimals)),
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
        const finalData = [];
        requireHistory(transactions).forEach(item => {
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
        throw e;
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
        // A fungible asset (native USDC, USDT) names the asset first.
        const [toAddress, amount] = (payload?.arguments || []).slice(
          payload?.function === '0x1::primary_fungible_store::transfer' ? 1 : 0,
        );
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
        if (isMaybeSent(e) || e?.userTitle) {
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
          ...(await readToken(contractAddress, decimal)),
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
        if (isMaybeSent(e) || e?.userTitle) {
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
