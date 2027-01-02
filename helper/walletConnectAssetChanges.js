/*
 * Balance changes of the signing account, read from a node's simulation of a
 * WalletConnect request (pure, never throws). Display only: nothing here
 * decides what is signed or how risky a request is.
 *
 *   Change   = {asset: {type, contract, tokenId?, decimals?}, delta}
 *   SimResult = {status: 'success'|'reverted'|'unreadable', error,
 *                changes: Change[], failed?: number[], lossesOnly?: true}
 *
 * `failed`: which of several transactions (from 1) failed, when others did
 * not. `changes` are then those of the others: one that always fails must not
 * hide what the rest take.
 *
 * `lossesOnly`: several Solana transactions, which the site can send one by
 * one. `changes` then add up what each of them takes from the account; what
 * one brings in is never netted against what another takes.
 *
 * 'unreadable': the answer, or one of its events, could not be read. Never
 * reported as "nothing moved": an event a contract makes up must not hide the
 * real changes beside it.
 *
 * `delta` is a signed integer string in the asset's smallest unit; movements
 * of one asset are netted and a zero net is dropped. `contract` is lower-case
 * 0x for EVM, base58 for Tron, the mint for Solana and null for the chain's
 * own coin.
 *
 * Wrapped-coin events (WETH9 / WTRX `Deposit`, `Withdrawal`) are counted only
 * when the same amount of the chain's coin moves between the same two parties
 * in the same call: staking vaults emit an event with the same signature.
 */
import bs58 from 'bs58';
import {AbiCoder, getBytes, hexlify, toUtf8String} from 'ethers';
import {
  readTronAmount,
  toTronAddress,
} from 'dok-wallet-blockchain-networks/helper/tronTxReview';

const TOPIC = {
  transfer: 'ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',
  transferSingle:
    'c3d58168c5ae7397731d063d5bbf3d657854427343f4c083240f7aacaa2d0f62',
  transferBatch:
    '4a39dc06d4c0dbc64b70af90fd698a233a518aa5d07e595d983b8c0526c8f7fb',
  deposit: 'e1fffcc4923d04b559f4d29a8bfc6cda04eb5b0d3c460751c2402c5c5cc9109c',
  withdrawal:
    '7fcf532c15f0a6db0bd6d0e038bea71d30d808c7d98cb3bf7268a95bf5081b65',
};
const MOVE_TOPICS = [TOPIC.transfer, TOPIC.transferSingle, TOPIC.transferBatch];
// eth_simulateV1 with traceTransfers reports coin transfers as ERC-20 style
// Transfer logs from this address.
const EVM_NATIVE_LOG_ADDRESS = 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
// Networks with EIP-7708 (Arc) write a real log for each coin transfer, from
// this address. A node can report both: then only the first kind counts.
const EVM_COIN_LOG_ADDRESS = 'fffffffffffffffffffffffffffffffffffffffe';
const EVM_TYPES = {fungible: 'erc20', nft: 'erc721', multi: 'erc1155'};
const TRON_TYPES = {fungible: 'trc20', nft: 'trc721', multi: 'trc1155'};
const HEX = /^[0-9a-f]*$/;

const success = changes => ({status: 'success', error: null, changes});
const reverted = error => ({status: 'reverted', error, changes: []});
const unreadable = () => ({
  status: 'unreadable',
  error: 'unreadable',
  changes: [],
});

const toBigInt = value => {
  try {
    if (value === undefined || value === null || value === '') {
      return 0n;
    }
    return BigInt(value);
  } catch (e) {
    return 0n;
  }
};

// Lower-case hex without 0x, or '' for anything that is not hex.
const plainHex = value => {
  if (typeof value !== 'string') {
    return '';
  }
  const hex = value.replace(/^0x/i, '').toLowerCase();
  return HEX.test(hex) ? hex : '';
};

const wordToBigInt = word => (word ? toBigInt(`0x${word}`) : 0n);

export const createTally = () => {
  const entries = new Map();
  return {
    add(asset, amount) {
      if (!amount) {
        return;
      }
      const key = `${asset.type}|${asset.contract}|${asset.tokenId ?? ''}`;
      const entry = entries.get(key);
      if (entry) {
        entry.delta += amount;
      } else {
        entries.set(key, {asset, delta: amount});
      }
    },
    changes() {
      return [...entries.values()]
        .filter(entry => entry.delta !== 0n)
        .map(entry => ({asset: entry.asset, delta: entry.delta.toString()}));
    },
  };
};

// Adds the account's side of a movement from `from` to `to` (both as
// 40-character hex).
const addMovement = (tally, account, asset, from, to, amount) => {
  if (from === account) {
    tally.add(asset, -amount);
  }
  if (to === account) {
    tally.add(asset, amount);
  }
};

/**
 * Token events of one call. `logs` are {contract (40 hex), contractId (as
 * shown), topics (64-hex words), data (hex)}; `native` lists the coin
 * movements of the same call {from, to, amount}; `account` is 40 hex.
 */
const readTokenLogs = ({logs, native, account, types, tally}) => {
  for (const log of logs) {
    const [signature, ...args] = log.topics;
    const address = index => args[index]?.slice(24);
    const fungible = {type: types.fungible, contract: log.contractId};
    if (signature === TOPIC.transfer && args.length === 2) {
      addMovement(
        tally,
        account,
        fungible,
        address(0),
        address(1),
        wordToBigInt(log.data.slice(0, 64)),
      );
    } else if (signature === TOPIC.transfer && args.length === 3) {
      addMovement(
        tally,
        account,
        {
          type: types.nft,
          contract: log.contractId,
          tokenId: wordToBigInt(args[2]).toString(),
        },
        address(0),
        address(1),
        1n,
      );
    } else if (signature === TOPIC.transferSingle && args.length === 3) {
      addMovement(
        tally,
        account,
        {
          type: types.multi,
          contract: log.contractId,
          tokenId: wordToBigInt(log.data.slice(0, 64)).toString(),
        },
        address(1),
        address(2),
        wordToBigInt(log.data.slice(64, 128)),
      );
    } else if (signature === TOPIC.transferBatch && args.length === 3) {
      const [ids, values] = AbiCoder.defaultAbiCoder().decode(
        ['uint256[]', 'uint256[]'],
        `0x${log.data}`,
      );
      ids.forEach((id, i) =>
        addMovement(
          tally,
          account,
          {type: types.multi, contract: log.contractId, tokenId: id.toString()},
          address(1),
          address(2),
          values[i] ?? 0n,
        ),
      );
    } else if (
      (signature === TOPIC.deposit || signature === TOPIC.withdrawal) &&
      args.length === 1
    ) {
      const holder = address(0);
      const amount = wordToBigInt(log.data.slice(0, 64));
      const isDeposit = signature === TOPIC.deposit;
      const paired = native.some(
        move =>
          move.amount === amount &&
          move.from === (isDeposit ? holder : log.contract) &&
          move.to === (isDeposit ? log.contract : holder),
      );
      if (paired && holder === account) {
        tally.add(fungible, isDeposit ? amount : -amount);
      }
    } else if (
      account &&
      MOVE_TOPICS.includes(signature) &&
      [...args, log.data].some(part => part.includes(account))
    ) {
      // A movement written in another form that names the account (old
      // collections such as CryptoKitties put everything into the data): what
      // moved cannot be told, so it is never passed over.
      throw new Error('A token event in an unknown form');
    }
  }
};

/**
 * eth_simulateV1 answer (the `result` array) → SimResult. A call with status
 * 0x0 makes the whole request `reverted`.
 */
export const parseEvmSimulation = (result, {account} = {}) => {
  try {
    if (!Array.isArray(result)) {
      return unreadable();
    }
    const me = plainHex(account);
    const tally = createTally();
    for (const block of result) {
      for (const call of Array.isArray(block?.calls) ? block.calls : []) {
        const status = call?.status;
        if (
          typeof status === 'string' ? /^0x0+$/i.test(status) : status === 0
        ) {
          return reverted(call?.error?.message || 'reverted');
        }
        const logs = (Array.isArray(call?.logs) ? call.logs : [])
          .filter(log => Array.isArray(log?.topics) && log.topics.length)
          .map(log => {
            const contract = plainHex(log.address);
            return {
              contract,
              contractId: `0x${contract}`,
              topics: log.topics.map(plainHex),
              data: plainHex(log.data),
            };
          })
          .filter(log => log.contract.length === 40);
        const native = [];
        const tokenLogs = [];
        const coinLogAddress = logs.some(
          log => log.contract === EVM_NATIVE_LOG_ADDRESS,
        )
          ? EVM_NATIVE_LOG_ADDRESS
          : EVM_COIN_LOG_ADDRESS;
        for (const log of logs) {
          if (
            log.contract === coinLogAddress &&
            log.topics[0] === TOPIC.transfer &&
            log.topics.length === 3
          ) {
            const move = {
              from: log.topics[1].slice(24),
              to: log.topics[2].slice(24),
              amount: wordToBigInt(log.data.slice(0, 64)),
            };
            native.push(move);
            addMovement(
              tally,
              me,
              {type: 'native', contract: null},
              move.from,
              move.to,
              move.amount,
            );
          } else if (log.contract !== EVM_COIN_LOG_ADDRESS) {
            tokenLogs.push(log);
          }
        }
        readTokenLogs({
          logs: tokenLogs,
          native,
          account: me,
          types: EVM_TYPES,
          tally,
        });
      }
    }
    return success(tally.changes());
  } catch (e) {
    return unreadable();
  }
};

const tokenInfoOf = account => {
  const parsed = account?.data?.parsed;
  const info = parsed?.info;
  return parsed?.type === 'account' && info?.mint && info?.tokenAmount
    ? info
    : null;
};

// Who may withdraw a stake account's SOL, or null for another account.
const stakeWithdrawerOf = account =>
  account?.data?.program === 'stake'
    ? account.data.parsed?.info?.meta?.authorized?.withdrawer ?? null
    : null;
const STAKED_SOL = {type: 'stake', contract: null, decimals: 9};

/**
 * Solana simulation → SimResult. Each item is one transaction:
 *   {addresses, pre, post, err, feeLamports, feePayer}
 * `pre` / `post` are the jsonParsed accounts at `addresses` before and after
 * (null for an account that does not exist). The account's SOL change is its
 * own lamports; its token changes are those of token accounts it owns, by
 * mint. A missing side counts as zero, and so does a side the account does
 * not own: a token account handed to another owner, or the wallet account
 * given to a program, is its whole balance leaving. SOL in a stake account
 * counts (as an asset of its own) while the account may withdraw it. The
 * network fee is added back when the account paid it (the fee card shows it).
 * With several transactions only what each one takes is added up
 * (`lossesOnly`): the site can send any of them on its own.
 */
export const parseSolanaSimulation = (items, {account} = {}) => {
  try {
    if (!Array.isArray(items)) {
      return unreadable();
    }
    const lossesOnly = items.length > 1;
    const total = createTally();
    const failed = [];
    for (const [index, item] of items.entries()) {
      if (item?.err) {
        failed.push(index + 1);
        continue;
      }
      const tally = lossesOnly ? createTally() : total;
      const addresses = Array.isArray(item?.addresses) ? item.addresses : [];
      const pre = Array.isArray(item?.pre) ? item.pre : [];
      const post = Array.isArray(item?.post) ? item.post : [];
      addresses.forEach((address, i) => {
        const before = pre[i] ?? null;
        const after = post[i] ?? null;
        if (address === account) {
          // Given to a program, the account's SOL is no longer the wallet's.
          const kept =
            after && (!before || after.owner === before.owner) ? after : null;
          tally.add(
            {type: 'native', contract: null},
            toBigInt(kept?.lamports) - toBigInt(before?.lamports),
          );
        }
        [
          [before, -1n],
          [after, 1n],
        ].forEach(([state, sign]) => {
          if (stakeWithdrawerOf(state) === account) {
            tally.add(STAKED_SOL, sign * toBigInt(state.lamports));
          }
        });
        // Each side counts only while the account owns the token account,
        // so a change of owner is the whole balance leaving (or arriving).
        const owned = state => {
          const info = tokenInfoOf(state);
          return info && info.owner === account ? info : null;
        };
        const splOf = info => ({
          type: 'spl',
          contract: info.mint,
          decimals: Number(info.tokenAmount.decimals),
        });
        const amountOf = info => toBigInt(info.tokenAmount.amount);
        const mineBefore = owned(before);
        const mineAfter = owned(after);
        if (mineBefore) {
          tally.add(splOf(mineBefore), -amountOf(mineBefore));
        }
        if (mineAfter) {
          tally.add(splOf(mineAfter), amountOf(mineAfter));
        }
      });
      if (item?.feeLamports != null && item.feePayer === account) {
        tally.add({type: 'native', contract: null}, toBigInt(item.feeLamports));
      }
      if (lossesOnly) {
        tally
          .changes()
          .filter(change => change.delta.startsWith('-'))
          .forEach(change => total.add(change.asset, BigInt(change.delta)));
      }
    }
    if (failed.length && failed.length === items.length) {
      const {err} = items[0];
      return reverted(typeof err === 'string' ? err : JSON.stringify(err));
    }
    return {
      ...success(total.changes()),
      ...(failed.length ? {failed} : {}),
      ...(lossesOnly ? {lossesOnly} : {}),
    };
  } catch (e) {
    return unreadable();
  }
};

// Any Tron address form → 40-character hex (without 41), or ''. TronGrid uses
// 41-prefixed hex, base58check "T…" addresses, and in `visible` answers a
// base58 encoding of the 20 bytes plus checksum without the 41 prefix (log
// addresses).
const tronHex = value => {
  if (typeof value !== 'string' || !value) {
    return '';
  }
  const hex = plainHex(value);
  if (hex.length === 42 && hex.startsWith('41')) {
    return hex.slice(2);
  }
  if (hex.length === 40) {
    return hex;
  }
  try {
    const bytes = bs58.decode(value);
    if (bytes.length === 25 && bytes[0] === 0x41) {
      return hexlify(bytes.slice(1, 21)).slice(2);
    }
    if (bytes.length === 24 || bytes.length === 20) {
      return hexlify(bytes.slice(0, 20)).slice(2);
    }
  } catch (e) {
    return '';
  }
  return '';
};

const tronBase58 = hex => toTronAddress(`41${hex}`);

// TRC-10 ids are digits; in a hex (non-visible) transaction they are the hex
// of those digits.
export const trc10Id = (name, visible) => {
  if (visible !== false) {
    return String(name);
  }
  try {
    return toUtf8String(getBytes(`0x${plainHex(name)}`));
  } catch (e) {
    return String(name);
  }
};

const tronMessage = message => {
  const hex = plainHex(message);
  if (hex && hex.length % 2 === 0 && hex === String(message).toLowerCase()) {
    try {
      return toUtf8String(getBytes(`0x${hex}`));
    } catch (e) {
      return String(message);
    }
  }
  return String(message);
};

/**
 * Tron → SimResult. `transaction` is the request's transaction (its
 * `raw_data.contract`); `response` is the triggerconstantcontract answer, or
 * null when nothing had to be simulated (TRX / TRC-10 sends). TronGrid
 * answers result.result: true with a `message` for a reverted call, so a
 * message or a FAILED ret also counts as reverted. Without result.result the
 * node refused the question (a wrong address form, say) and ran nothing:
 * unreadable, as is an amount this parser and the signer could read apart.
 */
export const parseTronSimulation = (response, {account, transaction} = {}) => {
  try {
    if (response) {
      if (response.result && response.result.result !== true) {
        return unreadable();
      }
      const failed =
        !!response.result?.message ||
        response.transaction?.ret?.[0]?.ret === 'FAILED';
      if (failed) {
        return reverted(
          response.result?.message
            ? tronMessage(response.result.message)
            : 'reverted',
        );
      }
    }
    const me = tronHex(account);
    const tally = createTally();
    const nativeAsset = {type: 'native', contract: null};
    const native = [];
    const contracts = Array.isArray(transaction?.raw_data?.contract)
      ? transaction.raw_data.contract
      : [];
    for (const contract of contracts) {
      const value = contract?.parameter?.value || {};
      const owner = tronHex(value.owner_address);
      const amount = readTronAmount(value.amount);
      const callValue = readTronAmount(value.call_value);
      const callTokenValue = readTronAmount(value.call_token_value);
      if (amount === null || callValue === null || callTokenValue === null) {
        return unreadable();
      }
      if (contract?.type === 'TransferContract') {
        addMovement(
          tally,
          me,
          nativeAsset,
          owner,
          tronHex(value.to_address),
          amount,
        );
      } else if (contract?.type === 'TransferAssetContract') {
        addMovement(
          tally,
          me,
          {
            type: 'trc10',
            contract: trc10Id(value.asset_name, transaction.visible),
          },
          owner,
          tronHex(value.to_address),
          amount,
        );
      } else if (contract?.type === 'TriggerSmartContract') {
        const move = {
          from: owner,
          to: tronHex(value.contract_address),
          amount: callValue,
        };
        native.push(move);
        addMovement(tally, me, nativeAsset, move.from, move.to, move.amount);
        // TRC-10 tokens sent along with the call.
        if (value.token_id !== undefined && value.token_id !== null) {
          addMovement(
            tally,
            me,
            {type: 'trc10', contract: String(value.token_id)},
            move.from,
            move.to,
            callTokenValue,
          );
        }
      }
    }
    const internal = Array.isArray(response?.internal_transactions)
      ? response.internal_transactions
      : [];
    for (const tx of internal) {
      if (tx?.rejected) {
        continue;
      }
      const amount = (Array.isArray(tx.callValueInfo) ? tx.callValueInfo : [])
        .filter(info => !info?.tokenId)
        .reduce((sum, info) => sum + toBigInt(info?.callValue), 0n);
      const move = {
        from: tronHex(tx.caller_address),
        to: tronHex(tx.transferTo_address),
        amount,
      };
      native.push(move);
      addMovement(tally, me, nativeAsset, move.from, move.to, amount);
      // TRC-10 tokens moved by the call.
      for (const info of tx.callValueInfo || []) {
        if (info?.tokenId) {
          addMovement(
            tally,
            me,
            {type: 'trc10', contract: String(info.tokenId)},
            move.from,
            move.to,
            toBigInt(info.callValue),
          );
        }
      }
    }
    const logs = (Array.isArray(response?.logs) ? response.logs : [])
      .filter(log => Array.isArray(log?.topics) && log.topics.length)
      .map(log => {
        const contract = tronHex(log.address);
        return {
          contract,
          contractId: contract ? tronBase58(contract) : '',
          topics: log.topics.map(plainHex),
          data: plainHex(log.data),
        };
      })
      .filter(log => log.contract);
    readTokenLogs({logs, native, account: me, types: TRON_TYPES, tally});
    return success(tally.changes());
  } catch (e) {
    return unreadable();
  }
};
