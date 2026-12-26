import BigNumber from 'bignumber.js';
import {
  getPolkadotTxPayload,
  namesFeeAsset,
  describePolkadotCall,
  getPolkadotRefusalReason,
  readPolkadotTip,
} from 'dok-wallet-blockchain-networks/helper/polkadotTxReview';
import {
  convertToSmallAmount,
  getExplorerTxUrl,
  parseBalance,
} from 'dok-wallet-blockchain-networks/helper';
import {ApiPromise, WsProvider} from '@polkadot/api';
import {Keyring} from '@polkadot/keyring';
import {isHex, u8aToHex, u8aToU8a, u8aWrapBytes} from '@polkadot/util';
import {decodeAddress, encodeAddress} from '@polkadot/util-crypto';
import {PolkadotScan} from 'dok-wallet-blockchain-networks/service/PolkadotScan';
import {
  getFreeRPCUrl,
  getPremiumRPCUrl,
} from 'dok-wallet-blockchain-networks/rpcUrls/rpcUrls';
import {PolkadotHttpProvider} from 'dok-wallet-blockchain-networks/rpcUrls/polkadotHttpProvider';
import {
  broadcastStep,
  notSentError,
} from 'dok-wallet-blockchain-networks/helper/sendErrors';
import {leavesTooLittleDot} from 'dok-wallet-blockchain-networks/helper/polkadotMinimum';

export const POLKADOT_OTHER_NETWORK_MESSAGE =
  'This request is for another network than the one the wallet is connected to. Nothing was signed.';

export const POLKADOT_UNREADABLE_CALL_MESSAGE =
  'The wallet could not read this transaction exactly. Nothing was signed.';

// Errors that come from our own validation, not from the RPC. They are
// deterministic, so retrying them on another endpoint would only repeat them.
const POLKADOT_BUSINESS_ERRORS = [
  // The name is older than the minimum: it is 0.01 DOT now (polkadotMinimum).
  'polkadot_receiver_should_1_dot',
  POLKADOT_OTHER_NETWORK_MESSAGE,
  POLKADOT_UNREADABLE_CALL_MESSAGE,
];
const isPolkadotBusinessError = e =>
  !!e?.userTitle || POLKADOT_BUSINESS_ERRORS.includes(e?.message);

// The pool's answers for a transaction it will not take: invalid (1010),
// unknown validity (1011), priority too low (1014). Not a refusal: an
// outdated (stale) nonce, or a transaction the pool has banned for now
// (1012, as it does with one already included). A node that answered late
// may have taken this very transaction, and the next node then answers so.
const POLKADOT_POOL_REFUSAL = /^10(10|11|14):/;
const POLKADOT_ALREADY_SEEN = /^1010:.*(outdated|stale)/i;
const isPolkadotPoolRefusal = e => {
  const message = e?.message ?? '';
  return (
    POLKADOT_POOL_REFUSAL.test(message) && !POLKADOT_ALREADY_SEEN.test(message)
  );
};

// Whether a WalletConnect payload's genesisHash is the connected chain's.
// Read through the same `Hash` codec the signed payload uses, so a JSON byte
// array names the same network as its hex string. Missing, or a value the
// codec refuses (wrong length, not bytes), is not this network: without it
// the payload would be signed over a zero genesis.
const isConnectedGenesis = (api, genesisHash) => {
  if (genesisHash === undefined || genesisHash === null) {
    return false;
  }
  try {
    return (
      api.registry.createType('Hash', genesisHash).toHex() ===
      api.genesisHash.toHex()
    );
  } catch (e) {
    return false;
  }
};

// The call a WalletConnect payload's `method` holds, or null when it is not
// exactly one call of this chain. The codec ignores bytes behind a call and
// fills in missing ones, so only a call that encodes back to the same bytes
// is what will be signed; anything else could hide a tip, or a payload for
// another network, behind the call the user is shown.
const readExactCall = (api, method) => {
  try {
    const call = api.registry.createType('Call', method);
    return isHex(method) && call.toHex() === method.toLowerCase() ? call : null;
  } catch (e) {
    return null;
  }
};

// What a payload signs besides its call: the account's number for it (nonce),
// how many blocks it stays valid, null when it never ends, and the token that
// pays the fee when it is not the network's coin. Read with the codec the
// signature covers, whatever form the site wrote them in.
const readSignedLimits = (api, payload) => {
  try {
    const signed = api.registry.createType('ExtrinsicPayload', payload, {
      version: payload?.version ?? 4,
    });
    const {nonce, era, assetId} = signed;
    return {
      nonce: nonce.toString(),
      validBlocks: era.isMortalEra ? era.asMortalEra.period.toNumber() : null,
      ...(assetId?.isSome ? {feeAsset: assetId.unwrap().toHuman()} : {}),
    };
  } catch (e) {
    return {};
  }
};

// The least an account can hold on the connected network, in DOT.
const getMinimumBalance = api =>
  parseBalance(api.consts.balances.existentialDeposit.toString(), 10);

// What an account holds, in DOT, and which part of it the network keeps: DOT
// that is locked or staked (what is reserved for the same reason has left
// `free` already), and at least the minimum while something else on the
// network needs the account (`consumers`).
const readAccount = async (api, address) => {
  const account = await api.query.system.account(address);
  const read = name =>
    new BigNumber(
      parseBalance(account?.data?.[name]?.toString() || '0', 10) || 0,
    );
  const free = read('free');
  const isNeeded =
    Number(account?.consumers?.toString() || 0) > 0 &&
    Number(account?.providers?.toString() || 0) <= 1;
  const kept = BigNumber.min(
    BigNumber.max(
      read('frozen').minus(read('reserved')),
      isNeeded ? getMinimumBalance(api) : 0,
      0,
    ),
    free,
  );
  return {free, kept, spendable: free.minus(kept)};
};

// A new account must get at least the minimum, or the network refuses the
// transfer.
const refuseTooLittleForReceiver = async (api, {to, amount}) => {
  if (
    new BigNumber(amount).lt(getMinimumBalance(api)) &&
    !(await readAccount(api, to)).free.gt(0)
  ) {
    throw new Error('polkadot_receiver_should_1_dot');
  }
};

// The transfer is allowed to empty the account (Max does), so the network
// would take a rest below the minimum without a word. Every payment passes
// here: also a swap, and a scheduled payment made when the balance was higher.
// What the network keeps (`kept`) stays there and counts.
const refuseLostRest = (api, {account, amount, fee}) => {
  const minimum = getMinimumBalance(api);
  const {spendable: balance, kept} = account;
  if (leavesTooLittleDot({balance, kept, amount, fee, minimum})) {
    throw notSentError(
      `The payment would leave less than ${minimum} DOT, the least a Polkadot account can hold, and the network would remove the rest. Leave at least ${minimum} DOT or send everything with Max. Nothing was sent.`,
    );
  }
};

// The network takes the fee and then fails a payment of DOT that is locked.
const refuseMoreThanSpendable = ({account, amount, fee}) => {
  const {kept, spendable} = account;
  if (new BigNumber(amount).plus(fee).gt(spendable)) {
    throw notSentError(
      `The payment and its fee need more than the ${spendable.toFixed()} DOT this account can send.${
        kept.gt(0)
          ? ` ${kept.toFixed()} DOT is staked or locked and must stay.`
          : ''
      } Nothing was sent.`,
    );
  }
};

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// `send` returns the H256 codec from author.submitExtrinsic; callers may also
// hand back a hex string or an object carrying `hash`. Check toHex before
// `.hash`: every codec has a `.hash` getter, and it is NOT the tx hash.
const toTxHash = transaction => {
  if (!transaction) {
    return undefined;
  }
  if (typeof transaction === 'string') {
    return transaction;
  }
  if (typeof transaction.toHex === 'function') {
    return transaction.toHex();
  }
  return transaction.hash;
};

// Outcome of the extrinsic at `index` from the block's system events:
// {success: true}, {success: false, errorInfo} or undefined if neither
// ExtrinsicSuccess nor ExtrinsicFailed was emitted for it.
const getExtrinsicOutcome = (api, allRecords, index) => {
  let outcome;
  allRecords
    .filter(
      ({phase}) => phase.isApplyExtrinsic && phase.asApplyExtrinsic.eq(index),
    )
    .forEach(({event}) => {
      if (outcome) {
        return;
      }
      if (api.events.system.ExtrinsicSuccess.is(event)) {
        outcome = {success: true};
      } else if (api.events.system.ExtrinsicFailed.is(event)) {
        const [dispatchError] = event.data;
        let errorInfo;
        if (dispatchError.isModule) {
          // for module errors, we have the section indexed, lookup
          const decoded = api.registry.findMetaError(dispatchError.asModule);
          errorInfo = `${decoded.section}.${decoded.name}`;
        } else {
          // Other, CannotLookup, BadOrigin, no extra info
          errorInfo = dispatchError.toString();
        }
        outcome = {success: false, errorInfo};
      }
    });
  return outcome;
};

// Premium (secure-rpc proxy) first, then the public Asset Hub endpoints.
const getPolkadotRpcUrls = () =>
  [getPremiumRPCUrl('polkadot'), ...getFreeRPCUrl('polkadot')].filter(Boolean);

// One HTTP transport for proxy and public endpoints: it attaches the
// short-lived x-rpc-session token for proxy URLs (passthrough otherwise),
// applies the 20s fetch timeout.
const createProvider = url =>
  url.startsWith('ws') ? new WsProvider(url) : new PolkadotHttpProvider(url);

// ApiPromise.create downloads the chain metadata, so unlike Solana's cheap
// Connection the api is cached per URL. Concurrent callers share the same
// in-flight init promise.
const apiCache = new Map();

// Identity check so a slow, failing caller can't drop a newer healthy entry.
// Eviction is also the only metadata refresh path: an HTTP api never
// re-fetches metadata after a runtime upgrade.
const evictApi = (url, promise) => {
  if (apiCache.get(url) !== promise) {
    return;
  }
  apiCache.delete(url);
  promise.then(api => api.disconnect()).catch(() => {});
};

const getOrCreateApi = url => {
  let promise = apiCache.get(url);
  if (!promise) {
    // Without throwOnConnect, create() resolves only on success and never
    // rejects, so a dead endpoint would hang instead of falling through.
    promise = ApiPromise.create({
      provider: createProvider(url),
      throwOnConnect: true,
      noInitWarn: true,
    }).catch(e => {
      evictApi(url, promise);
      throw e;
    });
    apiCache.set(url, promise);
  }
  return promise;
};

// A recipient is a Polkadot address (SS58 prefix 0) of a 32-byte account. The
// same key has other addresses on other networks (Kusama, Bittensor): paid
// there, an exchange would not credit the DOT. decodeAddress also passes any
// hex string through as raw bytes of any length, which is not an address a
// person can check, so hex is refused.
const POLKADOT_SS58_PREFIX = 0;
export const isPolkadotAccountAddress = address => {
  try {
    if (typeof address !== 'string' || /^0x/i.test(address)) {
      return false;
    }
    return decodeAddress(address, false, POLKADOT_SS58_PREFIX).length === 32;
  } catch {
    return false;
  }
};

export const PolkadotChain = () => {
  // Runs cb against each endpoint in turn. Business errors are rethrown at
  // once; anything else evicts that endpoint's api and moves to the next.
  // On the last endpoint: throw, or return defaultResponse when given.
  const retryFunc = async (cb, defaultResponse) => {
    const rpcs = getPolkadotRpcUrls();
    for (let i = 0; i < rpcs.length; i++) {
      const apiPromise = getOrCreateApi(rpcs[i]);
      try {
        return await cb(await apiPromise);
      } catch (e) {
        console.log('Error for polkadot rpc', rpcs[i], 'Errors:', e);
        if (isPolkadotBusinessError(e)) {
          throw e;
        }
        evictApi(rpcs[i], apiPromise);
        if (i === rpcs.length - 1) {
          if (defaultResponse === undefined) {
            throw e;
          }
          return defaultResponse;
        }
      }
    }
  };

  return {
    isValidAddress: ({address}) => isPolkadotAccountAddress(address),
    isValidPrivateKey: async ({privateKey}) => {
      try {
        const keyring = new Keyring({ss58Format: 0});
        const keypair = keyring.addFromSeed(
          // eslint-disable-next-line no-undef
          Buffer.from(privateKey, 'hex'),
        );
        return !!keypair?.address;
      } catch (e) {
        return false;
      }
    },
    createWalletByPrivateKey: async ({privateKey}) => {
      const keyring = new Keyring({ss58Format: 0});
      const keypair = keyring.addFromSeed(
        // eslint-disable-next-line no-undef
        Buffer.from(privateKey, 'hex'),
      );
      return {
        address: keypair.address,
        privateKey: privateKey,
      };
    },
    // Read-only decode of the call inside a polkadot_signTransaction payload
    // for the review screen, with this connection's metadata. Resolves
    // {otherNetwork: true} when the payload's genesis is not this chain's
    // (another network, or none that can be read: its call cannot be read
    // with this metadata, and sendRawTransaction refuses it),
    // {unreadable: true} when `method` is not exactly one call of this chain
    // (refused as well), and null when no node answered. Nothing here is
    // signed.
    describeWalletConnectCall: async ({signTypeData}) => {
      try {
        return await retryFunc(async api => {
          const transactionPayload = getPolkadotTxPayload(signTypeData);
          if (!isConnectedGenesis(api, transactionPayload?.genesisHash)) {
            return {otherNetwork: true};
          }
          // A call that does not decode is an answer, not a node failure: it
          // must not drop the cached connection.
          const call = readExactCall(api, transactionPayload?.method);
          if (!call) {
            return {unreadable: true};
          }
          return {
            ...describePolkadotCall(call),
            decimals: api.registry.chainDecimals?.[0],
            symbol: api.registry.chainTokens?.[0],
            ...readSignedLimits(api, transactionPayload),
          };
        }, null);
      } catch (e) {
        return null;
      }
    },
    // The fee of a polkadot_signTransaction payload with its tip, in Planck, as
    // {feeUnits}. Null for a payload the wallet refuses to sign; throws when
    // no node answered. No keys.
    estimateWalletConnectFee: async ({signTypeData, account}) =>
      retryFunc(async api => {
        const payload = getPolkadotTxPayload(signTypeData);
        const tip = readPolkadotTip(payload);
        const call = isConnectedGenesis(api, payload?.genesisHash)
          ? readExactCall(api, payload?.method)
          : null;
        if (
          !call ||
          tip === null ||
          namesFeeAsset(payload) ||
          getPolkadotRefusalReason(describePolkadotCall(call))
        ) {
          return null;
        }
        // The network's figure does not count the tip.
        const {partialFee} = await api.tx(call).paymentInfo(account);
        return {
          feeUnits: (BigInt(partialFee.toString()) + BigInt(tip)).toString(),
        };
      }),
    // WalletConnect polkadot_signTransaction: signs only, the dApp broadcasts.
    // Refuses (business error: no eviction, no other endpoint) a payload whose
    // genesis is not this chain's, whose `method` is not exactly one call or
    // gives another account rights over this one, or whose tip is not a plain
    // number, before the key is touched.
    sendRawTransaction: async ({signTypeData, privateKey}) => {
      try {
        return await retryFunc(async api => {
          const transactionPayload = getPolkadotTxPayload(signTypeData);
          if (!isConnectedGenesis(api, transactionPayload?.genesisHash)) {
            throw new Error(POLKADOT_OTHER_NETWORK_MESSAGE);
          }
          const tip = readPolkadotTip(transactionPayload);
          const call = readExactCall(api, transactionPayload?.method);
          if (tip === null || !call) {
            throw new Error(POLKADOT_UNREADABLE_CALL_MESSAGE);
          }
          const refusal = getPolkadotRefusalReason(describePolkadotCall(call));
          if (refusal) {
            throw Object.assign(new Error(refusal), {
              userTitle: 'Transaction not signed',
            });
          }
          const keyring = new Keyring({ss58Format: 0});
          const keypair = keyring.addFromSeed(
            // eslint-disable-next-line no-undef
            Buffer.from(privateKey, 'hex'),
          );
          // Always with this chain's own signed extensions (the registry's):
          // they say which fields, the tip among them, the signature covers.
          const payload = api.registry.createType(
            'ExtrinsicPayload',
            // The tip as it was read above, the number the screen shows.
            {...transactionPayload, tip: tip.toString()},
            {version: transactionPayload?.version ?? 4},
          );
          const {signature} = payload.sign(keypair);
          return {id: 1, signature};
        });
      } catch (e) {
        console.error('Error in polkadot signTransaction', e);
        throw e;
      }
    },
    signMessage: async ({signTypeData, privateKey}) => {
      try {
        const keyring = new Keyring({ss58Format: 0});
        const keypair = keyring.addFromSeed(
          // eslint-disable-next-line no-undef
          Buffer.from(privateKey, 'hex'),
        );
        const message = signTypeData?.message ?? signTypeData;
        if (typeof message !== 'string') {
          throw new Error(
            'Invalid polkadot_signMessage: data must be a string',
          );
        }
        // WalletConnect polkadot_signMessage (SignerPayloadRaw) sends `data`
        // hex-encoded. The dApp has usually wrapped the text in
        // <Bytes>…</Bytes> before hex-encoding, so decode the hex and rely on
        // u8aWrapBytes being a no-op on wrapped input. A non-hex string is
        // still UTF-8 encoded, keeping plain-text callers working. Every
        // `type`, 'payload' included, is wrapped, as polkadot-js extension
        // signRaw does.
        const toSign = u8aWrapBytes(u8aToU8a(message));
        const signature = keypair.sign(toSign);
        return {signature: u8aToHex(signature)};
      } catch (e) {
        console.error('Error in polkadot signMessage', e);
        throw e;
      }
    },
    getBalance: async ({address}) =>
      retryFunc(async api => {
        const resp = await api.query.system.account(address);
        return resp?.data.free?.toString() || '0';
      }, '0'),
    // The part of the balance the account cannot send, in DOT.
    getMinimumBalance: async ({address}) =>
      retryFunc(async api => (await readAccount(api, address)).kept.toFixed()),
    getEstimateFee: async ({toAddress, amount, fromAddress, sendsAll}) => {
      try {
        return await retryFunc(async api => {
          await refuseTooLittleForReceiver(api, {to: toAddress, amount});
          const info = await api.tx.balances
            .transferAllowDeath(toAddress, convertToSmallAmount(amount, 10))
            .paymentInfo(fromAddress);
          const fee = parseBalance(info?.partialFee?.toString(), 10);
          const account = await readAccount(api, fromAddress);
          if (!sendsAll) {
            refuseLostRest(api, {account, amount, fee});
          }
          return {
            fee,
            minimumBalance: account.kept.toFixed(),
            spendableBalance: account.spendable.toFixed(),
            estimateGas: '',
            gasFee: '',
          };
        });
      } catch (e) {
        console.error('Error in polkadot gas fee', e);
        throw e;
      }
    },
    getTransactions: async ({address}) => {
      try {
        const transactions = await PolkadotScan.getTransactions(address);
        if (Array.isArray(transactions?.data)) {
          return transactions?.data?.map(item => {
            const txHash = item?.hash;

            return {
              amount: item?.amount_v2 || '',
              link: txHash,
              url: getExplorerTxUrl('polkadot', item?.extrinsic_index),
              status: item?.success ? 'SUCCESS' : 'Failed',
              date: new Date(item?.block_timestamp * 1000), //new Date(transaction.raw_data.timestamp),
              from: item?.from,
              to: item?.to,
              totalCourse: '0$',
              transactionType: 'regular',
              blockNumber: item.block_num,
            };
          });
        }
        return [];
      } catch (e) {
        console.error(`error getting transactions for polkadot ${e}`);
        return [];
      }
    },
    getTransaction: async ({txHash, address}) => {
      try {
        const [transaction, latestBlockNumber] = await Promise.all([
          PolkadotScan.getTransaction(txHash),
          PolkadotScan.getLatestBlockNumber(),
        ]);
        if (transaction) {
          const txData = transaction?.data;
          const extrinsic_index = txData?.extrinsic_index;
          const block_timestamp = txData?.block_timestamp;
          const blockNumber = txData?.block_num ?? null;
          const confirmations =
            blockNumber !== null && latestBlockNumber !== null
              ? Math.max(0, latestBlockNumber - parseInt(blockNumber, 10))
              : null;
          const legacyTransfer = txData?.transfer;
          let from, to, amount, success;
          if (legacyTransfer) {
            from = legacyTransfer.from;
            to = legacyTransfer.to;
            amount = legacyTransfer.amount || '';
            success = legacyTransfer.success;
          } else {
            from = txData?.account_id ?? null;
            success = txData?.success ?? false;

            const callsParam = txData?.params?.find(p => p.name === 'calls');
            if (callsParam && Array.isArray(callsParam.value)) {
              const transferCalls = callsParam.value.filter(
                call =>
                  call.call_module === 'Balances' && Array.isArray(call.params),
              );
              const decodeDestAddress = call => {
                const destHex = call.params.find(p => p.name === 'dest')?.value
                  ?.Id;
                if (!destHex) {
                  return null;
                }
                try {
                  return encodeAddress(destHex, 0);
                } catch {
                  return destHex;
                }
              };
              // If we have the user's address, find the transfer matching them
              let matchedCall = null;
              if (address) {
                matchedCall = transferCalls.find(
                  call => decodeDestAddress(call) === address,
                );
              }
              const relevantCall = matchedCall ?? transferCalls[0];
              if (relevantCall) {
                to = decodeDestAddress(relevantCall);
                const valueParam = relevantCall.params.find(
                  p => p.name === 'value',
                );
                amount = valueParam?.value ?? '';
              }
            } else {
              const destParam = txData?.params?.find(p => p.name === 'dest');
              const destHex = destParam?.value?.Id ?? null;
              if (destHex) {
                try {
                  to = encodeAddress(destHex, 0);
                } catch {
                  to = destHex;
                }
              } else {
                to = null;
              }
              const valueParam = txData?.params?.find(p => p.name === 'value');
              amount = valueParam?.value ?? '';
            }
          }
          return {
            data: {
              amount,
              link: txHash,
              url: getExplorerTxUrl('polkadot', extrinsic_index),
              status: success ? 'SUCCESS' : 'Failed',
              date: new Date(block_timestamp * 1000),
              from,
              to,
              totalCourse: '0$',
              blockNumber,
              confirmations,
            },
          };
        }
      } catch (e) {
        console.error(`error getting transactions for polkadot ${e}`);
        return {data: null};
      }
    },
    send: async ({to, from, amount, privateKey, transactionFee, isMax}) => {
      try {
        // Reads and signing may rotate across endpoints; the broadcast below
        // happens exactly once, through the api that signed, so a transport
        // error can never re-submit the transfer on another endpoint.
        const {api, signedTx} = await retryFunc(async currentApi => {
          await refuseTooLittleForReceiver(currentApi, {to, amount});
          const account = await readAccount(currentApi, from);
          const fee = transactionFee || 0;
          refuseMoreThanSpendable({account, amount, fee});
          // `isMax` also marks an amount that was lowered to leave the fee.
          if (!isMax) {
            refuseLostRest(currentApi, {account, amount, fee});
          }
          const keyring = new Keyring({ss58Format: 0});
          const keypair = keyring.addFromSeed(
            // eslint-disable-next-line no-undef
            Buffer.from(privateKey, 'hex'),
          );
          // signAsync fetches nonce and blockHash like signAndSend but does
          // not broadcast.
          const tx = await currentApi.tx.balances
            .transferAllowDeath(to, convertToSmallAmount(amount, 10))
            .signAsync(keypair);
          return {api: currentApi, signedTx: tx};
        });
        // "1010: Invalid Transaction" and the like: the node turned it down.
        // Anything else from here may have reached the network.
        return await broadcastStep(
          () => api.rpc.author.submitExtrinsic(signedTx),
          isPolkadotPoolRefusal,
          signedTx.hash?.toHex(),
        );
      } catch (e) {
        console.error('Error in send polkadot transaction', e);
        throw e;
      }
    },
    // Confirms the submitted extrinsic, not "the latest block succeeded":
    // Polkadot blocks always carry successful inherents (timestamp.set), so
    // checking any ExtrinsicSuccess in the head block reports every transfer
    // as confirmed, including ones that failed or were never included.
    // Scans forward from the head at call time until a block contains our
    // hash, then reads only that extrinsic's system events. Resolves
    // {hash, blockHash} on ExtrinsicSuccess, {status: 'failed', err} on
    // ExtrinsicFailed and 'pending' if not included within retries × interval,
    // matching the shapes the send flow already handles for other chains.
    waitForConfirmation: async ({
      transaction,
      interval = 6000,
      retries = 10,
    } = {}) => {
      const txHash = toTxHash(transaction);
      if (!txHash) {
        console.error('No transaction hash found for polkadot');
        return null;
      }
      // Kept outside retryFunc so an endpoint rotation resumes the scan
      // instead of restarting from a newer head and skipping blocks.
      let nextBlockNumber;
      return retryFunc(async api => {
        for (let attempt = 0; attempt < retries; attempt++) {
          const head = (await api.rpc.chain.getHeader()).number.toNumber();
          if (nextBlockNumber === undefined) {
            // The extrinsic was broadcast just before this call; one block
            // back covers an inclusion that happened in between.
            nextBlockNumber = Math.max(head - 1, 0);
          }
          for (; nextBlockNumber <= head; nextBlockNumber++) {
            const blockHash = await api.rpc.chain.getBlockHash(nextBlockNumber);
            const signedBlock = await api.rpc.chain.getBlock(blockHash);
            const index = signedBlock.block.extrinsics.findIndex(ext =>
              ext.hash.eq(txHash),
            );
            if (index === -1) {
              continue;
            }
            const apiAt = await api.at(blockHash);
            const allRecords = await apiAt.query.system.events();
            const outcome = getExtrinsicOutcome(api, allRecords, index);
            if (!outcome?.success) {
              console.log(
                `polkadot ${txHash}:: ExtrinsicFailed:: ${outcome?.errorInfo}`,
              );
              return {status: 'failed', err: outcome?.errorInfo};
            }
            return {hash: txHash, blockHash: blockHash.toHex()};
          }
          if (attempt < retries - 1) {
            await sleep(interval);
          }
        }
        return 'pending';
      });
    },
  };
};
