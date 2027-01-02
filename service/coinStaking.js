import {
  calculatePrice,
  convertToSmallAmount,
  multiplyBNWithFixed,
  parseBalance,
} from 'dok-wallet-blockchain-networks/helper';

const listOf = value => (Array.isArray(value) ? value : []);

// A row of `stakingInfo` that the pages show as a notice, not as a row.
const NOTICE_LABEL = 'staking_not_loaded';

const toNotice = value => ({type: 'hidden', label: NOTICE_LABEL, value});

const NOT_LOADED_NOTICE = toNotice(
  'Your staking could not be loaded. It is not lost, but what is shown here can be out of date. Please try again later.',
);

/** Text for the staking list when a part of it could not be read, else ''. */
export const getStakingNotice = stakingInfo =>
  listOf(stakingInfo).find(item => item?.label === NOTICE_LABEL)?.value || '';

// The others pay in the transaction of the unstaking.
const LATE_PAYOUT_NOTES = {
  Maple:
    'Maple pays this out later: usually within 2 days, but it can take 30 days or longer.',
};

/** Coins on their way back from an unstaking; null: that is not known. */
export const hasWaitingAmount = item =>
  item?.waitingAmount !== undefined && item.waitingAmount !== '0';

const toWaitingRow = ({waitingAmount, validatorInfo}, coin) => ({
  label: `Waiting for payout (${validatorInfo?.name})`,
  value:
    waitingAmount === null
      ? 'Could not be loaded'
      : `${parseBalance(waitingAmount, coin?.decimal)} ${coin?.symbol}`,
});

/** Text for an unstaking whose coins come later, else ''. */
export const getUnstakingNote = stakingProviderName =>
  LATE_PAYOUT_NOTES[stakingProviderName] || '';

/** For a coin that is not asked what it has staked. */
export const NO_STAKING_BALANCE = {
  stakingBalance: 0,
  unstakingBalance: 0,
  energyBalance: 0,
  bandwidthBalance: 0,
  isUnread: false,
};

/**
 * What the network's own coin has staked, in the smallest unit; 0 on chains
 * that cannot tell. `unstakingBalance` is what the network gives back later and
 * is not in `stakingBalance` (Tron only: the others count it there). Both are
 * part of the total. Without an answer (`isUnread`) the last known amounts
 * stay: with 0 the total of the wallet would fall as if the money were gone.
 */
export const loadStakingBalance = async ({nativeCoin, coin}) => {
  if (coin?.type !== 'coin') {
    return NO_STAKING_BALANCE;
  }
  try {
    const answer = await nativeCoin.getStakingBalance?.();
    return {
      stakingBalance: answer?.stakingBalance || 0,
      unstakingBalance: answer?.unstakingBalance || 0,
      energyBalance: answer?.energyBalance || 0,
      bandwidthBalance: answer?.bandwidthBalance || 0,
      isUnread: false,
    };
  } catch (e) {
    console.error('Error in loadStakingBalance', e);
    const lastKnown = field =>
      convertToSmallAmount(coin?.[field], coin?.decimal);
    return {
      stakingBalance: lastKnown('stakingBalance'),
      unstakingBalance: lastKnown('unstakingBalance'),
      energyBalance: lastKnown('energyBalance'),
      bandwidthBalance: lastKnown('bandwidthBalance'),
      isUnread: true,
    };
  }
};

/**
 * What the coin has staked, as the coin stores it. A chain that gives no
 * answer throws: then the last known list stays and says so, because an empty
 * list looks as if the money were gone. A chain with several providers marks
 * those it could not read with `isUnread`.
 */
export const loadStaking = async ({
  nativeCoin,
  coin,
  price,
  stakingBalance,
}) => {
  // The amounts are the last known ones, the price is the one of now.
  let staking = listOf(coin?.staking).map(item => ({
    ...item,
    fiatAmount: multiplyBNWithFixed(item?.amount, price, 2),
  }));
  try {
    const answer = (await nativeCoin.getStaking?.()) || [];
    const unread = answer
      .filter(item => item?.isUnread)
      .map(item => item.validatorInfo?.name);
    const waiting = answer.filter(hasWaitingAmount);
    staking = answer
      .filter(
        item =>
          !item?.isUnread &&
          (Number(item?.amount) > 0 || !waiting.includes(item)),
      )
      .map(item => ({
        ...item,
        fiatAmount: calculatePrice(item?.amount, coin?.decimal, price),
        amount: parseBalance(item?.amount, coin?.decimal),
      }));
    const stakingInfo = [
      ...((await nativeCoin.getStakingInfo?.({staking, stakingBalance})) || []),
      ...waiting.map(item => toWaitingRow(item, coin)),
    ];
    return {
      staking,
      stakingInfo: unread.length
        ? [
            ...stakingInfo,
            toNotice(
              `What you have staked with ${unread.join(
                ', ',
              )} could not be loaded, so it is missing here. It is not lost. Please try again later.`,
            ),
          ]
        : stakingInfo,
    };
  } catch (e) {
    console.error('Error in loadStaking', e);
    return {
      staking,
      stakingInfo: [
        ...listOf(coin?.stakingInfo).filter(
          item => item?.label !== NOTICE_LABEL,
        ),
        NOT_LOADED_NOTICE,
      ],
    };
  }
};

/**
 * The coin of a reward, for the claim screens: COMP or MORPHO for staked
 * USDC. Our rate is the one of the open coin, so a reward in another coin has
 * no value in money.
 */
export const getRewardCoin = (reward, coin) => {
  const symbol = reward?.symbol;
  return symbol && symbol.toUpperCase() !== coin?.symbol?.toUpperCase()
    ? {rewardSymbol: symbol}
    : {
        fiatAmount: multiplyBNWithFixed(reward?.amount, coin?.currencyRate, 2),
      };
};
