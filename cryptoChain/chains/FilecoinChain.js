import {validateAddressString} from '@glif/filecoin-address';
import {keyPairFromPrivateKey} from '@nodefactory/filecoin-address';
import BigNumber from 'bignumber.js';
import {IS_SANDBOX} from 'dok-wallet-blockchain-networks/config/config';
import {
  convertToSmallAmount,
  getExplorerTxUrl,
  parseBalance,
} from 'dok-wallet-blockchain-networks/helper';
import {serverNameOf} from 'dok-wallet-blockchain-networks/helper/rpcUrlFilter';
import {getFreeRPCUrl} from 'dok-wallet-blockchain-networks/rpcUrls/rpcUrls';
import {FilScan} from 'dok-wallet-blockchain-networks/service/filScan';
import {
  broadcastToServers,
  refuseOtherWalletPhrase,
} from 'dok-wallet-blockchain-networks/helper/sendErrors';
import {
  HttpJsonRpcConnector,
  LotusClient,
  LotusWalletProvider,
  MnemonicWalletProvider,
} from 'filecoin.js';

export const SHORT_FILECOIN_KEY_MESSAGE =
  'This key is too short: a Filecoin key has 64 characters. If you copied it from the web wallet, put zeros in front of it until it has 64.';

const derivedPath = IS_SANDBOX ? "m/44'/1'/0'/0/0" : "m/44'/461'/0'/0/0";

// The node turned the message down: its own answer (a JSON-RPC error) or an
// HTTP 4xx. Not so when it gave up waiting, or has this very message already.
const isFilecoinRefusal = error =>
  typeof error?.code === 'number' &&
  error.code < 500 &&
  error.code !== 408 &&
  !/timeout|timed out|deadline|canceled|already in mpool/i.test(
    error?.message ?? '',
  );

// The library signs with the key it derives from a phrase. A wallet made from
// a private key has no phrase: its signer gets the key itself.
const createSigningProvider = async ({client, phrase, privateKey, from}) => {
  const provider = new MnemonicWalletProvider(client, phrase, derivedPath);
  if (phrase) {
    await provider.newAddress();
    return provider;
  }
  const keyPair = keyPairFromPrivateKey(privateKey, IS_SANDBOX ? 't' : 'f');
  refuseOtherWalletPhrase(keyPair.address, from);
  const signer = provider.getSigner();
  signer.addresses = [from];
  signer.privKeys = {[from]: keyPair.privateKey.padStart(64, '0')};
  return provider;
};

export const FilecoinChain = chain_name => {
  const allRpcUrls = getFreeRPCUrl(chain_name);

  const retryFunc = async (cb, defaultResponse) => {
    for (let i = 0; i < allRpcUrls.length; i++) {
      try {
        const connector = new HttpJsonRpcConnector(allRpcUrls[i]);
        const lotusClient = new LotusClient(connector);
        const wallet = new LotusWalletProvider(lotusClient);
        return await cb({wallet, lotusClient});
      } catch (e) {
        console.log(
          'Error for filecoin rpc',
          serverNameOf(allRpcUrls[i]),
          'Errors:',
          e,
        );
        if (i === allRpcUrls.length - 1) {
          if (defaultResponse) {
            return defaultResponse;
          } else {
            throw e;
          }
        }
      }
    }
  };

  function calculateFilecoinGasFee(gasUsed, gasLimit, baseFee, gasPremium) {
    const bnGasUsed = new BigNumber(gasUsed);
    const bnGasLimit = new BigNumber(gasLimit);
    const bnBaseFee = new BigNumber(baseFee);
    const bnGasPremium = new BigNumber(gasPremium);
    const overEstimation = bnGasLimit.minus(bnGasUsed.times(11).div(10));
    const overEstimationBurn = overEstimation.gt(0)
      ? overEstimation.times(bnGasLimit.minus(bnGasUsed)).div(bnGasUsed)
      : new BigNumber(0);

    const totalFee = bnGasUsed
      .times(bnBaseFee)
      .plus(bnGasLimit.times(bnGasPremium))
      .plus(overEstimationBurn.times(bnBaseFee));

    return totalFee.toString();
  }

  return {
    isValidAddress: ({address}) => {
      try {
        return validateAddressString(address);
      } catch (e) {
        console.error('Error in isValidAddress filecoin', e);
        return false;
      }
    },
    isValidPrivateKey: async ({privateKey}) => {
      try {
        // The library makes an address of a longer or shorter text too.
        if (!/^(0x)?[0-9a-f]{64}$/i.test(privateKey)) {
          return false;
        }
        const generatedKeypair = await FilecoinChain(
          chain_name,
        ).createWalletByPrivateKey({privateKey});
        return !!generatedKeypair?.address;
      } catch (e) {
        console.error('Error in isValidPrivateKey filecoin', e);
        return false;
      }
    },
    // The web wallet used to leave out zeros at the start of a key. Only the
    // user can tell such a key from one that was not copied to the end.
    getPrivateKeyProblem: ({privateKey}) =>
      /^(0x)?([0-9a-f]{2}){30,31}$/i.test(privateKey)
        ? SHORT_FILECOIN_KEY_MESSAGE
        : null,
    createWalletByPrivateKey: async ({privateKey}) => {
      try {
        const generatedKeypair = keyPairFromPrivateKey(
          privateKey,
          IS_SANDBOX ? 't' : 'f',
        );
        return {
          address: generatedKeypair?.address?.toString(),
          privateKey: privateKey,
        };
      } catch (e) {
        console.error('Error in create wallet from private key in filecoin', e);
        return null;
      }
    },
    getBalance: async ({address}) =>
      retryFunc(async ({wallet}) => {
        try {
          const balance = await wallet.getBalance(address);
          return balance.toString();
        } catch (e) {
          console.error('Error in get balance from filecoin', e);
          throw e;
        }
      }),
    getEstimateFee: async ({toAddress, fromAddress, amount}) =>
      retryFunc(async ({wallet}) => {
        try {
          const amountToSend = convertToSmallAmount(amount, 18);
          const nonce = await wallet.getNonce(fromAddress);
          const {GasFeeCap, GasLimit, GasPremium} =
            await wallet.estimateMessageGas({
              To: toAddress,
              From: fromAddress,
              Value: amountToSend,
              Nonce: nonce,
            });
          const {baseFee, gasUsed} = await FilScan.getTransactionFees();
          const totalGasFee = calculateFilecoinGasFee(
            gasUsed.toString(),
            GasLimit.toString(),
            baseFee.toString(),
            GasPremium.toString(),
          );
          return {
            // What the network holds back until the payment is in a block. Max
            // and the balance check go by it.
            fee: parseBalance(
              new BigNumber(GasLimit.toString())
                .times(GasFeeCap.toString())
                .toFixed(0),
              18,
            ),
            // What the payment will likely cost.
            estimatedFee: parseBalance(totalGasFee, 18),
            estimateGas: {
              nonce: nonce,
              gasLimit: GasLimit,
              gasFeeCap: GasFeeCap.toString(),
              gasPremium: GasPremium.toString(),
            },
          };
        } catch (e) {
          console.error('Error in filecoin gas fee', e);
          throw e;
        }
      }, null),
    getTransactions: async ({address}) => {
      try {
        const transactions = await FilScan.getTransactions({address});
        return transactions.map(item => {
          const txHash = item?.txHash || '';
          return {
            amount: item?.amount?.toString(),
            link: txHash ? txHash : '',
            url: getExplorerTxUrl('filecoin', txHash),
            status: item?.status || 'PENDING',
            date: item?.timestamp ? new Date(item.timestamp) : new Date(),
            from: item?.from,
            to: item?.to,
            transactionType: 'regular',
            blockNumber: item?.blockNumber,
          };
        });
      } catch (e) {
        console.error('error in get transactions from filecoin', e);
        throw e;
      }
    },
    getTransaction: async ({txHash}) => {
      try {
        const transaction = await FilScan.getTransaction({txHash});
        const finalTransaction = transaction.data;
        if (finalTransaction) {
          return {
            data: {
              amount: finalTransaction?.amount?.toString(),
              link: txHash ? txHash : '',
              url: getExplorerTxUrl('filecoin', txHash),
              status: finalTransaction?.status || 'PENDING',
              date: finalTransaction?.timestamp
                ? new Date(finalTransaction.timestamp)
                : new Date(),
              from: finalTransaction?.from,
              to: finalTransaction?.to,
              blockNumber: finalTransaction?.blockNumber ?? null,
              confirmations: finalTransaction?.confirmations ?? null,
            },
          };
        }
        return {data: null};
      } catch (e) {
        console.error('error in get transaction from filecoin', e);
        return {data: null};
      }
    },
    send: async ({
      to,
      from,
      amount,
      phrase,
      privateKey,
      estimateGas: {nonce, gasLimit, gasFeeCap, gasPremium},
    }) => {
      try {
        // Signed once, with the nonce of the estimate: every node gets the
        // same message, so a second one can never be a second payment. The
        // library's createMessage asks for a new nonce when it is 0.
        const walletProvider = await createSigningProvider({
          client: new LotusClient(new HttpJsonRpcConnector(allRpcUrls[0])),
          phrase,
          privateKey,
          from,
        });
        const signedMessage = await walletProvider.signMessage({
          To: to,
          From: from,
          Nonce:
            nonce ?? (await retryFunc(({wallet}) => wallet.getNonce(from))),
          Value: convertToSmallAmount(amount, 18),
          GasLimit: gasLimit,
          GasFeeCap: new BigNumber(gasFeeCap),
          GasPremium: new BigNumber(gasPremium),
          Method: 0,
          Params: '',
          Version: 0,
        });
        return await broadcastToServers(
          allRpcUrls,
          async rpcUrl => {
            const lotusClient = new LotusClient(
              new HttpJsonRpcConnector(rpcUrl),
            );
            const cid = (
              await new LotusWalletProvider(lotusClient).sendSignedMessage(
                signedMessage,
              )
            )?.['/'];
            if (!cid) {
              throw new Error('The node did not name the payment');
            }
            return cid;
          },
          isFilecoinRefusal,
        );
      } catch (e) {
        console.error('Error in send filecoin transaction', e);
        throw e;
      }
    },
    waitForConfirmation: async ({transaction, interval, retries}) =>
      retryFunc(async ({lotusClient}) => {
        const sleep = ms =>
          new Promise(resolve => setTimeout(() => resolve('pending'), ms));
        const awaitTransactionConfirmation = async () => {
          try {
            const receipt = await lotusClient.state.waitMsg(
              {'/': transaction},
              0,
            );
            const exitCode = receipt?.Receipt?.ExitCode;
            if (typeof exitCode !== 'number') {
              return 'pending';
            }
            return exitCode === 0 ? receipt : {status: 'failed'};
          } catch (e) {
            if (e.code >= 500) {
              return 'pending';
            }
            throw e;
          }
        };
        return Promise.race([
          awaitTransactionConfirmation(),
          sleep(interval * retries),
        ]);
      }, null),
  };
};
