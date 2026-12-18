import {
  convertToSmallAmount,
  getExplorerTxUrl,
  isValidStringWithValue,
  parseBalance,
} from 'dok-wallet-blockchain-networks/helper';
import {
  TonClient,
  WalletContractV4,
  Address,
  internal,
  external,
  storeMessage,
  SendMode,
  JettonMaster,
  beginCell,
  toNano,
  Cell,
  loadStateInit,
  storeStateInit,
} from '@ton/ton';
import {keyPairFromSeed, sign} from '@ton/crypto';
import {
  createCellHash,
  createTextBinaryHash,
  getTonDomainFromUrl,
} from 'dok-wallet-blockchain-networks/helper/tonSignData';
import {getRPCUrl} from 'dok-wallet-blockchain-networks/rpcUrls/rpcUrls';
import {
  buildRpcProxyUrl,
  rpcSessionAdapter,
} from 'dok-wallet-blockchain-networks/rpcUrls/rpcSession';
import {TonScan} from 'dok-wallet-blockchain-networks/service/tonScan';
import {WL_APP_NAME} from 'utils/wlData';

// Normalized external message hash (TEP-467): the stable identifier a wallet
// can compute at broadcast time and later resolve to the on-chain transaction
// (toncenter v3 /transactionsByMessage indexes it). Normalization strips the
// stateInit and stores the body as a reference so the hash does not depend on
// serialization or deployment details.
// Fee estimates sign with this key and ask the node to skip the signature
// check, so what the node receives can never be sent.
// eslint-disable-next-line no-undef
const ESTIMATE_SECRET_KEY = Buffer.alloc(64);

// A jetton (token) is held in a jetton wallet of its own, whose address the
// token's master contract gives. That wallet's own data names its owner and
// its token; it is used only when both are the ones expected.
const JETTON_WALLET_MISMATCH_MESSAGE =
  'The token account the network gave does not belong to this wallet and token. Nothing was sent.';

const getOwnJettonWallet = async (client, masterAddress, ownerAddress) => {
  const master = client.open(JettonMaster.create(masterAddress));
  const address = await master.getWalletAddress(ownerAddress);
  const {stack} = await client.runMethod(address, 'get_wallet_data');
  const balance = stack.readBigNumber();
  const owner = stack.readAddress();
  const token = stack.readAddress();
  if (!owner.equals(ownerAddress) || !token.equals(masterAddress)) {
    throw Object.assign(new Error(JETTON_WALLET_MISMATCH_MESSAGE), {
      userTitle: 'Transaction not sent',
    });
  }
  return {address, balance};
};

const getNormalizedExtMessageHash = (walletAddress, transferBody) => {
  const message = external({to: walletAddress, body: transferBody});
  return beginCell()
    .store(storeMessage({...message, init: null}, {forceRef: true}))
    .endCell()
    .hash()
    .toString('hex');
};

// TON Connect sendTransaction `valid_until` is a unix timestamp in seconds
// ("reject if older"). It becomes the wallet contract's 32-bit valid_until,
// so a value that cannot fit that field is treated as milliseconds, which
// some dApps send. Returns the absolute expiry to use as the transfer
// timeout, or undefined when the request has none.
const getTransferTimeout = validUntil => {
  if (validUntil === undefined || validUntil === null) {
    return undefined;
  }
  let expiry = Number(validUntil);
  if (!Number.isFinite(expiry) || expiry <= 0) {
    throw new Error(`Invalid ton_sendMessage valid_until: ${validUntil}`);
  }
  if (expiry > 0xffffffff) {
    expiry = expiry / 1000;
  }
  expiry = Math.floor(expiry);
  if (expiry <= Math.floor(Date.now() / 1000)) {
    throw new Error('ton_sendMessage request expired: valid_until has passed');
  }
  return expiry;
};

export const TonChain = () => {
  const tonProxyBase = buildRpcProxyUrl('ton');
  const tonEndpoint = tonProxyBase
    ? `${tonProxyBase}/api/v2/jsonRPC`
    : getRPCUrl('ton');
  // Created on first SDK use so balance-only sessions never load @ton/ton.
  let tonClientInstance;
  const tonClient = () =>
    (tonClientInstance ??= new TonClient({
      endpoint: tonEndpoint,
      httpAdapter: rpcSessionAdapter,
    }));

  return {
    isValidAddress: ({address}) => {
      try {
        return !!Address.parse(address);
      } catch (e) {
        return false;
      }
    },
    isValidPrivateKey: async ({privateKey}) => {
      try {
        // eslint-disable-next-line no-undef
        return !!keyPairFromSeed(Buffer.from(privateKey, 'hex'));
      } catch (e) {
        return false;
      }
    },
    createWalletByPrivateKey: async ({privateKey}) => {
      // eslint-disable-next-line no-undef
      const keyPair = keyPairFromSeed(Buffer.from(privateKey, 'hex'));
      const wallet = WalletContractV4.create({
        publicKey: keyPair.publicKey,
        workchain: 0,
      });
      return {
        address: wallet?.address?.toString(),
        privateKey: privateKey,
      };
    },
    getSessionProperties: ({privateKey}) => {
      // eslint-disable-next-line no-undef
      const keyPair = keyPairFromSeed(Buffer.from(privateKey, 'hex'));
      const wallet = WalletContractV4.create({
        publicKey: keyPair.publicKey,
        workchain: 0,
      });
      // eslint-disable-next-line no-undef
      const ton_getPublicKey = Buffer.from(keyPair.publicKey).toString('hex');
      const stateInitCell = beginCell()
        .store(storeStateInit(wallet.init))
        .endCell();
      const ton_getStateInit = stateInitCell.toBoc().toString('base64');
      return {ton_getPublicKey, ton_getStateInit};
    },
    sendRawTransaction: async ({signTypeData, privateKey}) => {
      try {
        // ton_sendMessage params follow TON Connect sendTransaction and
        // arrive as TonSendTransactionParams[]; tolerate a bare object.
        const request = Array.isArray(signTypeData)
          ? signTypeData[0]
          : signTypeData;
        if (!Array.isArray(request?.messages) || !request.messages.length) {
          throw new Error(
            'Invalid ton_sendMessage request: messages are required',
          );
        }
        // Reject expired requests before touching the network or seqno.
        const timeout = getTransferTimeout(request.valid_until);
        // eslint-disable-next-line no-undef
        const keyPair = keyPairFromSeed(Buffer.from(privateKey, 'hex'));
        const wallet = WalletContractV4.create({
          publicKey: keyPair.publicKey,
          workchain: 0,
        });
        // Spec: when `from` is set the wallet MUST NOT send from another
        // address (same rule as ton_signData below).
        if (request.from) {
          let fromAddress;
          try {
            fromAddress = Address.parse(request.from);
          } catch (e) {
            throw new Error(`Cannot send from invalid address ${request.from}`);
          }
          if (!fromAddress.equals(wallet.address)) {
            throw new Error(
              `Cannot send from ${
                request.from
              }: connected TON address is ${wallet.address.toString()}`,
            );
          }
        }
        const walletContract = tonClient().open(wallet);
        const seqno = await walletContract.getSeqno();
        const messages = request.messages.map(msg => {
          const body = msg.payload ? Cell.fromBase64(msg.payload) : undefined;
          const init = msg.stateInit
            ? loadStateInit(Cell.fromBase64(msg.stateInit).beginParse())
            : undefined;
          return internal({
            to: msg.address,
            value: BigInt(msg.amount),
            body,
            init,
            bounce: false,
          });
        });
        const transfer = walletContract.createTransfer({
          sendMode: SendMode.PAY_GAS_SEPARATELY,
          secretKey: keyPair.secretKey,
          seqno,
          messages,
          // undefined keeps the SDK default (now + 60s).
          timeout,
        });
        await walletContract.send(transfer);
        return {boc: transfer.toBoc().toString('base64')};
      } catch (e) {
        console.error('Error in ton sendMessage', e);
        throw e;
      }
    },
    // `requestOrigin` is the origin WalletConnect Verify reports for this
    // request; the signature is bound to it when there is one, and only
    // otherwise to the URL the site states about itself (`domain`).
    signMessage: async ({signTypeData, privateKey, domain, requestOrigin}) => {
      try {
        const data = Array.isArray(signTypeData)
          ? signTypeData[0]
          : signTypeData;
        // eslint-disable-next-line no-undef
        const keyPair = keyPairFromSeed(Buffer.from(privateKey, 'hex'));
        const wallet = WalletContractV4.create({
          publicKey: keyPair.publicKey,
          workchain: 0,
        });
        const timestamp = Math.floor(Date.now() / 1000);
        const parsedDomain = getTonDomainFromUrl(requestOrigin || domain);
        // Spec: when `from` is set the wallet MUST NOT sign from another
        // address. Accept raw ("0:...") or friendly forms of our own address.
        if (data?.from) {
          let fromAddress;
          try {
            fromAddress = Address.parse(data.from);
          } catch (e) {
            throw new Error(`Cannot sign from invalid address ${data.from}`);
          }
          if (!fromAddress.equals(wallet.address)) {
            throw new Error(
              `Cannot sign from ${
                data.from
              }: connected TON address is ${wallet.address.toString()}`,
            );
          }
        }
        let messageHash;
        if (data?.type === 'text' || data?.type === 'binary') {
          messageHash = createTextBinaryHash({
            type: data.type,
            content: data.type === 'text' ? data.text : data.bytes,
            workChain: wallet.address.workChain,
            addressHash: wallet.address.hash,
            domain: parsedDomain,
            timestamp,
          });
        } else if (data?.type === 'cell') {
          if (typeof data.schema !== 'string' || !data.schema) {
            throw new Error(
              'Invalid ton_signData cell payload: missing schema',
            );
          }
          try {
            messageHash = createCellHash({
              schema: data.schema,
              cell: data.cell,
              address: wallet.address,
              domain: parsedDomain,
              timestamp,
            });
          } catch (e) {
            throw new Error(
              `Invalid ton_signData cell payload: ${e?.message || 'bad cell'}`,
            );
          }
        } else {
          throw new Error('Unsupported ton_signData type');
        }
        const signature = sign(messageHash, keyPair.secretKey);
        return {
          // eslint-disable-next-line no-undef
          signature: Buffer.from(signature).toString('base64'),
          address: wallet.address.toString(),
          timestamp,
          domain: parsedDomain,
          payload: data,
        };
      } catch (e) {
        console.error('Error in ton signData', e);
        throw e;
      }
    },
    getBalance: async ({address}) => {
      try {
        const balance = await tonClient().getBalance(address);
        return balance?.toString() || '0';
      } catch (e) {
        console.error('error in get balance from ton', e);
        return '0';
      }
    },
    getTokenBalance: async ({address, contractAddress}) => {
      try {
        const {balance} = await getOwnJettonWallet(
          tonClient(),
          Address.parse(contractAddress),
          Address.parse(address),
        );
        return balance.toString();
      } catch (e) {
        console.error(`error getting token balance for ton ${e}`);
        return '0';
      }
    },
    getEstimateFee: async ({toAddress, amount, privateKey, memo}) => {
      try {
        // eslint-disable-next-line no-undef
        const keyPair = keyPairFromSeed(Buffer.from(privateKey, 'hex'));

        const wallet = WalletContractV4.create({
          publicKey: keyPair.publicKey,
          workchain: 0,
        });

        const walletContract = tonClient().open(wallet);
        const seqno = await walletContract.getSeqno();
        const transfer = walletContract.createTransfer({
          sendMode: SendMode.PAY_GAS_SEPARATELY,
          secretKey: ESTIMATE_SECRET_KEY,
          seqno,
          messages: [
            internal({
              to: toAddress,
              value: BigInt(convertToSmallAmount(amount, 9)),
              body: isValidStringWithValue(memo)
                ? memo
                : `Transfer from ${WL_APP_NAME}`,
              bounce: false,
            }),
          ],
        });
        const fees = await tonClient().estimateExternalMessageFee(
          wallet.address,
          {body: transfer, ignoreSignature: true},
        );
        const sourceFees = fees?.source_fees;
        const total =
          sourceFees.fwd_fee +
          sourceFees.in_fwd_fee +
          sourceFees.gas_fee +
          sourceFees.storage_fee +
          15000;
        return {
          fee: parseBalance(total?.toString(), 9),
          transactionFee: parseBalance(total?.toString(), 9),
        };
      } catch (e) {
        console.error('Error in ton gas fee', e);
        throw e;
      }
    },
    getEstimateFeeForToken: async ({
      toAddress,
      contractAddress,
      amount,
      decimals,
      privateKey,
      memo,
    }) => {
      try {
        // eslint-disable-next-line no-undef
        const keyPair = keyPairFromSeed(Buffer.from(privateKey, 'hex'));
        const wallet = WalletContractV4.create({
          publicKey: keyPair.publicKey,
          workchain: 0,
        });
        const walletContract = tonClient().open(wallet);
        const jettonWalletAddress = Address.parse(contractAddress);
        const toParseAddress = Address.parse(toAddress);
        const jettonMaster = tonClient().open(
          JettonMaster.create(jettonWalletAddress),
        );
        const myJettonWalletAddr = await jettonMaster.getWalletAddress(
          wallet.address,
        );
        let seqno = await walletContract.getSeqno();
        const forwardPayload = beginCell()
          .storeUint(0, 32) // 0 opcode means we have a comment
          .storeStringTail(
            isValidStringWithValue(memo)
              ? memo
              : `Transfer from ${WL_APP_NAME}`,
          )
          .endCell();

        const messageBody = beginCell()
          .storeUint(0x0f8a7ea5, 32) // opcode for jetton transfer
          .storeUint(0, 64) // query id
          .storeCoins(convertToSmallAmount(amount, decimals)) // jetton amount, amount * 10^9
          .storeAddress(toParseAddress)
          .storeAddress(wallet.address) // response destination
          .storeBit(0) // no custom payload
          .storeCoins(toNano('0.000000001')) // forward amount - if >0, will send notification message
          .storeBit(1) // we store forwardPayload as a reference
          .storeRef(forwardPayload)
          .endCell();

        // Send it
        const transfer = walletContract.createTransfer({
          seqno,
          secretKey: ESTIMATE_SECRET_KEY,
          messages: [
            internal({
              value: toNano('0.2'),
              to: myJettonWalletAddr,
              body: messageBody,
            }),
          ],
        });
        transfer.hash();
        const fees = await tonClient().estimateExternalMessageFee(
          wallet.address,
          {body: transfer, ignoreSignature: true},
        );
        const sourceFees = fees?.source_fees;
        const total =
          sourceFees.fwd_fee +
          sourceFees.in_fwd_fee +
          sourceFees.gas_fee +
          sourceFees.storage_fee +
          200000000 +
          15000;
        return {
          fee: parseBalance(total?.toString(), 9),
          transactionFee: parseBalance(total?.toString(), 9),
        };
      } catch (e) {
        console.error('Error in ton token gas fee', e);
        throw e;
      }
    },
    getTransactions: async ({address}) => {
      try {
        const transactions = await tonClient().getTransactions(address, {
          limit: 20,
        });
        // const transactionsss = await TonScan.getTonTransactions(address);
        // console.log('dasdsa', transactionsss);
        if (Array.isArray(transactions)) {
          return transactions?.map(item => {
            const txHash = item.hash()?.toString('hex');
            let date, to, from, amount;
            from = item?.inMessage?.info?.src?.toString();
            if (from) {
              date = new Date(item?.inMessage?.info?.createdAt * 1000);
              to = item?.inMessage?.info.dest?.toString();
              amount = item?.inMessage?.info?.value?.coins?.toString() || '0';
            } else {
              const outMessages = item.outMessages.values();
              date = new Date(outMessages?.[0]?.info?.createdAt * 1000);
              to = outMessages?.[0]?.info?.dest?.toString();
              from = outMessages?.[0]?.info?.src?.toString();
              amount = outMessages?.[0]?.info?.value?.coins?.toString() || '0';
            }
            return {
              amount: amount,
              link: txHash,
              url: getExplorerTxUrl('ton', txHash),
              status: from && to ? 'SUCCESS' : 'FAILED',
              date: date,
              from: from,
              to: to,
              totalCourse: '0$',
              transactionType: 'regular',
            };
          });
        }
        return [];
      } catch (e) {
        console.error('error getting transactions for tonchain', e);
        return [];
      }
    },
    getTransaction: async ({txHash}) => {
      try {
        if (typeof txHash !== 'string' || !txHash) {
          return {data: null};
        }
        // Links opened from the transaction list carry a real tx hash;
        // fresh sends carry the normalized external message hash — try
        // both lookups.
        let res = await TonScan.getTransactionByHash({txHash});
        let transactions = res?.data;
        if (!Array.isArray(transactions) || transactions.length === 0) {
          res = await TonScan.getTransactionsByMessage({msgHash: txHash});
          transactions = res?.data;
        }
        if (!Array.isArray(transactions) || transactions.length === 0) {
          // Not indexed yet — the screen keeps its seeded PENDING.
          return {data: null};
        }
        const item = transactions[0];
        let date, to, from, amount;
        from = item?.in_msg?.source
          ? Address.parse(item?.in_msg?.source)?.toString()
          : undefined;
        if (from) {
          date = new Date(item?.now * 1000);
          to = item?.in_msg?.destination
            ? Address.parse(item?.in_msg?.destination)?.toString()
            : undefined;
          amount = item?.in_msg?.value || '0';
        } else {
          const outMsg = item?.out_msgs?.[0];
          date = new Date(item?.now * 1000);
          to = outMsg?.destination
            ? Address.parse(outMsg?.destination).toString()
            : undefined;
          from = outMsg?.source
            ? Address.parse(outMsg?.source).toString()
            : undefined;
          amount = outMsg?.value || '0';
        }
        const executionFailed =
          item?.description?.compute_ph?.success === false ||
          item?.description?.action?.success === false;
        // toncenter v3 returns the tx hash in base64; tonscan.org expects hex.
        const txHashHex = item?.hash
          ? // eslint-disable-next-line no-undef
            Buffer.from(item.hash, 'base64').toString('hex')
          : txHash;

        return {
          data: {
            amount: amount || '0',
            // The input identifier, so the details screen's
            // `data?.link === txHash` check matches.
            link: txHash,
            url: getExplorerTxUrl('ton', txHashHex),
            status: executionFailed ? 'FAILED' : 'SUCCESS',
            date: date,
            from: from,
            to: to,
            totalCourse: '0$',
            blockNumber: item?.mc_block_seqno ?? null,
          },
        };
      } catch (e) {
        console.error('error getting transaction for tonchain', e);
        return {data: null};
      }
    },
    getTokenTransactions: async ({address, contractAddress}) => {
      try {
        const res = await TonScan.getTokenTransactions({
          address,
          contractAddress,
        });
        const data = Array.isArray(res?.data) ? res?.data : [];
        return data.map(transaction => {
          const txHash = transaction?.transaction_hash;
          return {
            amount: transaction?.amount,
            link: txHash,
            url: getExplorerTxUrl('ton', txHash),
            status: 'Unknown',
            date: new Date(transaction?.transaction_now * 1000), //new Date(transaction.raw_data.timestamp),
            from: Address.parse(transaction?.source_wallet)?.toString(),
            to: Address.parse(transaction?.destination)?.toString(),
            totalCourse: '0$',
          };
        });
      } catch (e) {
        console.error(`error getting getTokenTransactions for ton ${e}`);
        return [];
      }
    },
    send: async ({to, amount, privateKey, memo, isMax}) => {
      try {
        // eslint-disable-next-line no-undef
        const keyPair = keyPairFromSeed(Buffer.from(privateKey, 'hex'));

        const wallet = WalletContractV4.create({
          publicKey: keyPair.publicKey,
          workchain: 0,
        });
        const walletContract = tonClient().open(wallet);
        const seqno = await walletContract.getSeqno();

        // The whole balance leaves only when the user chose Max. A balance
        // read here can fail or be stale, so it never decides this.
        const transfer = walletContract.createTransfer({
          sendMode: isMax
            ? SendMode.CARRY_ALL_REMAINING_BALANCE
            : SendMode.PAY_GAS_SEPARATELY,
          secretKey: keyPair.secretKey,
          seqno,
          messages: [
            internal({
              to: to,
              value: BigInt(convertToSmallAmount(amount, 9)),
              body: isValidStringWithValue(memo)
                ? memo
                : `Transfer from ${WL_APP_NAME}`,
              bounce: false,
            }),
          ],
        });

        const hash = getNormalizedExtMessageHash(wallet.address, transfer);
        await walletContract.send(transfer);
        return {hash, seqno, walletContract};
      } catch (e) {
        console.error('Error in send ton transaction', e);
        throw e;
      }
    },
    sendToken: async ({
      contractAddress,
      to,
      amount,
      privateKey,
      decimal,
      memo,
    }) => {
      try {
        // eslint-disable-next-line no-undef
        const keyPair = keyPairFromSeed(Buffer.from(privateKey, 'hex'));
        const wallet = WalletContractV4.create({
          publicKey: keyPair.publicKey,
          workchain: 0,
        });
        const walletContract = tonClient().open(wallet);
        const toParseAddress = Address.parse(to);
        const {address: myJettonWalletAddr} = await getOwnJettonWallet(
          tonClient(),
          Address.parse(contractAddress),
          wallet.address,
        );
        let seqno = await walletContract.getSeqno();
        const forwardPayload = beginCell()
          .storeUint(0, 32) // 0 opcode means we have a comment
          .storeStringTail(
            isValidStringWithValue(memo) ? memo : `${WL_APP_NAME}`,
          )
          .endCell();

        const messageBody = beginCell()
          .storeUint(0x0f8a7ea5, 32) // opcode for jetton transfer
          .storeUint(0, 64) // query id
          .storeCoins(convertToSmallAmount(amount, decimal)) // jetton amount, amount * 10^9
          .storeAddress(toParseAddress)
          .storeAddress(wallet.address) // response destination
          .storeBit(0) // no custom payload
          .storeCoins(toNano('0.000000001')) // forward amount - if >0, will send notification message
          .storeBit(1) // we store forwardPayload as a reference
          .storeRef(forwardPayload)
          .endCell();

        // Send it
        const transfer = walletContract.createTransfer({
          seqno,
          secretKey: keyPair.secretKey,
          messages: [
            internal({
              value: toNano('0.2'),
              to: myJettonWalletAddr,
              body: messageBody,
            }),
          ],
        });
        const hash = getNormalizedExtMessageHash(wallet.address, transfer);
        await walletContract.send(transfer);
        return {hash, seqno, walletContract};
      } catch (e) {
        console.error('Error in send ton transaction', e);
        throw e;
      }
    },
    waitForConfirmation: async ({transaction}) => {
      if (!transaction?.seqno || !transaction?.walletContract) {
        console.error('No transaction id found for ton');
        return null;
      }
      return new Promise((resolve, reject) => {
        let numberOfRetries = 0;
        let timer = setInterval(async () => {
          try {
            numberOfRetries += 1;
            const currentSeqno = await transaction?.walletContract?.getSeqno();

            if (currentSeqno >= transaction?.seqno) {
              clearInterval(timer);
              return resolve(true);
            } else if (numberOfRetries === 5) {
              clearInterval(timer);
              resolve('pending');
            }
          } catch (e) {
            clearInterval(timer);
            console.error('Error in get tranaction', e);
            reject(e);
          }
        }, 10000);
      });
    },
  };
};
