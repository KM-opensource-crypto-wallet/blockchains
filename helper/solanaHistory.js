import {sumOwnTransfers} from 'dok-wallet-blockchain-networks/helper/ownTransfers';

/*
 * What a parsed Solana transaction moved for one wallet. An address can be
 * named in a transaction of other people: a batch payment, a stake that is not
 * its own. So only the parts of the own address count.
 */

const messageOf = item => item?.transaction?.message || {};

const parsedOf = (item, program) =>
  (messageOf(item).instructions || [])
    .filter(instruction => instruction?.program === program)
    .map(({parsed}) => ({type: parsed?.type, info: parsed?.info || {}}));

// SOL that moves in the instructions of the transaction itself.
const readLamports = item =>
  [...parsedOf(item, 'system'), ...parsedOf(item, 'vote')]
    .filter(({info}) => info.lamports != null)
    .map(({info}) => ({
      from: info.source ?? info.nonceAccount ?? info.voteAccount,
      to: info.destination ?? info.newAccount,
      amount: info.lamports.toString(),
    }));

const sum = amounts =>
  amounts.reduce((total, amount) => total + BigInt(amount), 0n).toString();

// The step that says what the transaction is for, first one first.
const STAKE_STEPS = Object.freeze([
  ['deactivate', 'unstake'],
  ['withdraw', 'withdraw'],
  ['initialize', 'stake'],
  ['initializeChecked', 'stake'],
  ['delegate', 'stake'],
]);

const readOwnStaking = (item, address) => {
  const own = parsedOf(item, 'stake').filter(({info}) =>
    [
      info.stakeAuthority,
      info.withdrawAuthority,
      info.authority,
      // Not the staker: anyone can name this wallet as the one of their stake.
      info.authorized?.withdrawer,
      info.withdrawer,
      info.destination,
    ].includes(address),
  );
  if (!own.length) {
    return null;
  }
  const [stepType, transactionType] =
    STAKE_STEPS.find(([type]) => own.some(step => step.type === type)) || [];
  const steps = own.filter(({type}) => type === stepType).map(({info}) => info);
  const [first] = steps;
  switch (transactionType) {
    case 'unstake': {
      const accountKeys = messageOf(item).accountKeys || [];
      const balances = item?.meta?.postBalances || item?.meta?.preBalances;
      return {
        transactionType,
        from: address,
        to: first.stakeAccount || address,
        amount: sum(
          steps.map(({stakeAccount}) => {
            const index = accountKeys.findIndex(
              key => key?.pubkey?.toString() === stakeAccount,
            );
            return balances?.[index] ?? 0;
          }),
        ),
      };
    }
    case 'withdraw':
      return {
        transactionType,
        from: first.stakeAccount || address,
        to: first.destination || address,
        amount: sum(steps.map(({lamports}) => lamports ?? 0)),
      };
    case 'stake': {
      const accounts = steps.map(({stakeAccount}) => stakeAccount);
      return {
        transactionType,
        from: address,
        to: first.voteAccount || first.stakeAccount || address,
        amount: sum(
          readLamports(item)
            .filter(({to}) => accounts.includes(to))
            .map(({amount}) => amount),
        ),
      };
    }
    // Split, merge, a change of the authority: no amount of its own.
    default:
      return {
        transactionType: 'stake',
        from: address,
        to: address,
        amount: '0',
      };
  }
};

/**
 * The SOL page: {from, to, amount, transactionType}, or null when the
 * transaction neither moved SOL of this address nor touched its stake.
 */
export const readSolTransfer = (item, address) => {
  const staking = readOwnStaking(item, address);
  if (staking) {
    return staking;
  }
  const own = sumOwnTransfers(readLamports(item), address);
  return own && {...own, transactionType: 'regular'};
};

const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
// `paymentType` of a payment that went out (helper/transactionDetails).
const SENT = 0;

// How much more of the token the wallet holds after the transaction, or null
// when the node lists no balance of it.
const readGain = ({preTokenBalances, postTokenBalances}, mint, address) => {
  const amounts = list =>
    (list || [])
      .filter(balance => balance?.mint === mint && balance.owner === address)
      .map(({uiTokenAmount}) => uiTokenAmount?.amount);
  const after = amounts(postTokenBalances);
  const before = amounts(preTokenBalances);
  return after.length && ![...after, ...before].includes(undefined)
    ? BigInt(sum(after)) - BigInt(sum(before))
    : null;
};

/**
 * The page of a token: {from, to, amount} of `mint`, or null. One payment can
 * take the tokens from several accounts of the sender. A token of the newer
 * program can keep a fee of what is sent: a received payment is what arrived.
 */
export const readTokenTransfer = (item, mint, address) => {
  const {accountKeys = [], instructions = []} = messageOf(item);
  const meta = item?.meta || {};
  const {preTokenBalances, postTokenBalances} = meta;
  const balanceOf = (account, lists) =>
    account &&
    lists
      .flatMap(list => list || [])
      .find(
        balance =>
          accountKeys[balance?.accountIndex]?.pubkey?.toString() === account,
      );
  const parts = instructions
    .filter(({parsed} = {}) =>
      ['transfer', 'transferChecked', 'transferCheckedWithFee'].includes(
        parsed?.type,
      ),
    )
    .map(({programId, parsed: {info}}) => {
      const amount = info?.amount ?? info?.tokenAmount?.amount;
      const source = balanceOf(info?.source, [
        preTokenBalances,
        postTokenBalances,
      ]);
      const destination = balanceOf(info?.destination, [
        postTokenBalances,
        preTokenBalances,
      ]);
      return {
        amount,
        canHaveFee: programId?.toString() === TOKEN_2022_PROGRAM,
        // A plain transfer does not name its mint; the token balances the node
        // lists for the transaction do.
        mint: info?.mint || source?.mint || destination?.mint,
        // Both ends are token accounts: people are their owners.
        from:
          source?.owner ||
          info?.authority ||
          info?.multisigAuthority ||
          info?.source,
        to: destination?.owner || info?.destination,
      };
    })
    .filter(part => part.amount != null && part.mint === mint);
  const own = sumOwnTransfers(parts, address);
  // Less can arrive than was sent to this wallet, whatever it paid itself, also
  // when both accounts are its own.
  const isFeePossible = parts.some(
    ({canHaveFee, to}) => canHaveFee && to === address,
  );
  const gain =
    isFeePossible && !meta.err ? readGain(meta, mint, address) : null;
  if (gain === null) {
    return own;
  }
  if (gain === 0n && own.from === own.to) {
    // It only moved them between its own accounts, without a fee.
    return own;
  }
  const amount = BigInt(own.amount);
  if (gain >= (own.to === address ? amount : -amount)) {
    return own;
  }
  if (gain >= 0n) {
    return {...own, amount: gain.toString()};
  }
  // It sent more than arrived after the fee.
  const sent = sumOwnTransfers(
    parts.filter(({to}) => to !== address),
    address,
  );
  // Nobody else was paid: the fee of a move between its own accounts, or
  // another step took them. From and to this wallet would read as received.
  return {
    ...(sent ?? {from: address, to: address, paymentType: SENT}),
    amount: (-gain).toString(),
  };
};
