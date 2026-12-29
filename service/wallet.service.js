import {getChain, getCoin} from 'dok-wallet-blockchain-networks/cryptoChain';
import {stripCoinKeyMaterial} from 'dok-wallet-blockchain-networks/helper/catalogCoin';
import {getTransferDataEstimateFee} from 'dok-wallet-blockchain-networks/redux/currentTransfer/currentTransferSelector';
import {
  getPrice,
  NO_PRICES,
} from 'dok-wallet-blockchain-networks/service/coinMarketCap';
import {
  loadStaking,
  loadStakingBalance,
  NO_STAKING_BALANCE,
} from 'dok-wallet-blockchain-networks/service/coinStaking';
import {
  getPendingTransactions,
  getPendingTransactionsWithKey,
  selectCurrentCoin,
  selectCurrentWallet,
} from 'dok-wallet-blockchain-networks/redux/wallets/walletsSelector';
import {
  selectAllActiveCurrencies,
  selectListedCoins,
} from 'dok-wallet-blockchain-networks/redux/currency/currencySelectors';
import {selectCustomRpcUrlByChainAndWallet} from 'dok-wallet-blockchain-networks/redux/customRpc/customRpcSelectors';
import {
  calculatePrice,
  convertToSmallAmount,
  createBalanceKey,
  createPendingTransactionKey,
  getStakignKey,
  isBitcoinChain,
  isEip7702SupportedChain,
  isEVMChain,
  isPendingTransactionSupportedChain,
  isStakingChain,
  isUnclaimDepositSupportedChain,
  parseBalance,
  validateSupportedChain,
} from 'dok-wallet-blockchain-networks/helper';
import {
  getPrivateKeyForCoinAddress,
  isPrivateKeyForAddress,
} from 'dok-wallet-blockchain-networks/helper/coinKeyPair';
import BigNumber from 'bignumber.js';
import {APP_VERSION} from 'utils/common';
import {isTickerTakenByListedCoin} from 'dok-wallet-blockchain-networks/helper/tokenTicker';
import {isPendingPaymentOfCoin} from 'dok-wallet-blockchain-networks/helper/pendingPayment';
import {notSentError} from 'dok-wallet-blockchain-networks/helper/sendErrors';
import {isSettledStatus} from 'dok-wallet-blockchain-networks/helper/transactionDetails';

// The history that stays when the new one could not be read. `saved`: the EVM
// payments of this wallet as they are now, when the chain could still tell. A
// waiting one that no node gave an answer for (`unreadHashes`) keeps its row:
// without it, it would look as if nothing was sent.
const withSavedPayments = (known, saved, unreadHashes = []) => {
  if (!Array.isArray(saved)) {
    return known;
  }
  const savedHashes = new Set(saved.map(item => item?.link));
  return [
    ...saved,
    ...known.filter(
      item =>
        !savedHashes.has(item?.link) &&
        (isSettledStatus(item?.status) || unreadHashes.includes(item?.link)),
    ),
  ].sort((a, b) => new Date(b?.date) - new Date(a?.date));
};

/**
 * The coin with what its network says now. What nobody answers stays as it was
 * known last and is marked: `isBalanceUnread`, `isHistoryUnread`,
 * `isPriceUnread`. Never read such a balance as 0.
 */
export const getCoinSnapshot = async (
  state,
  _coinDef,
  _wallet,
  priceObj,
  skipData,
  fetchTransactions,
  isFetchStaking,
  fetchUTXOs,
  isFetchUnclaimDeposit,
  txHash,
  isFetchDelegation,
) => {
  try {
    const coinDef = _coinDef ?? selectCurrentCoin(state);
    const wallet = _wallet ?? selectCurrentWallet(state);
    const customRpcUrl = selectCustomRpcUrlByChainAndWallet(
      coinDef?.chain_name,
      wallet?.clientId,
    )(state);
    const nativeCoin = await getCoin(
      wallet.phrase,
      coinDef,
      null,
      wallet,
      customRpcUrl,
    );
    const knownTransactions = Array.isArray(coinDef?.transactions)
      ? coinDef.transactions
      : [];
    // Null: not asked for, or no answer.
    let trxs = null;
    let isHistoryUnread = !!coinDef?.isHistoryUnread;
    let savedPayments;
    let unreadHashes;
    let isBalanceUnread = false;
    let utxos = [];
    let isUTXOsUnread = false;
    // One step without an answer never costs what the others read.
    const readOr = async (known, read) => {
      try {
        return await read();
      } catch (e) {
        console.warn('A step of the refresh got no answer', e);
        return known;
      }
    };
    let balance = 0;
    let deriveAddresses = Array.isArray(nativeCoin?.deriveAddresses)
      ? nativeCoin?.deriveAddresses
      : [];
    let legacyScanDone = false;
    const isBitcoin = isBitcoinChain(coinDef?.chain_name);
    const stakingKey = getStakignKey(coinDef?.chain_name, coinDef?.symbol);
    const isStaking = isStakingChain(stakingKey);
    // Not asked for: the lists of the last time stay.
    let {staking = [], stakingInfo = []} = coinDef;
    // A token that reuses the ticker of a listed coin of its network is not
    // that coin: it gets no price from the ticker and is marked unverified.
    const isUnverifiedTicker = isTickerTakenByListedCoin(
      coinDef,
      selectListedCoins(state),
    );
    // The rate known last is of the user's currency: it is dropped when that
    // changes.
    const areNoPricesRead = priceObj === NO_PRICES;
    const lastPrice = areNoPricesRead
      ? coinDef.currencyRate
      : priceObj[coinDef.symbol];
    const currentPrice = isUnverifiedTicker ? 0 : lastPrice || 0;
    // skipData: a new phrase, with nothing on the network yet.
    const {
      stakingBalance,
      unstakingBalance,
      energyBalance,
      bandwidthBalance,
      isUnread: isStakingUnread,
    } = skipData
      ? NO_STAKING_BALANCE
      : await loadStakingBalance({nativeCoin, coin: coinDef});
    // A part of the total. After an unstaking the last known amount would
    // count twice.
    isBalanceUnread = isStakingUnread;
    const parseStakingBalance = parseBalance(stakingBalance, coinDef?.decimal);
    if (isStaking && isFetchStaking) {
      ({staking, stakingInfo} = await loadStaking({
        nativeCoin,
        coin: coinDef,
        price: currentPrice,
        stakingBalance: parseStakingBalance,
      }));
    }
    if (!skipData) {
      if (fetchTransactions) {
        let pendingTransactions = [];
        let key = null;
        if (isPendingTransactionSupportedChain(coinDef?.chain_name)) {
          const tempTransactions = getPendingTransactions(state);
          key = createPendingTransactionKey({
            chain_name: coinDef?.chain_name,
            symbol: coinDef?.symbol,
            address: coinDef?.address,
          });
          pendingTransactions = getPendingTransactionsWithKey(
            tempTransactions,
            key,
          ).filter(saved => isPendingPaymentOfCoin(saved, coinDef));
        }
        try {
          trxs =
            (await nativeCoin.getTransactions?.({
              pendingTransactions,
              key,
              deriveAddresses: coinDef?.deriveAddresses,
            })) ?? [];
          isHistoryUnread = false;
        } catch (e) {
          isHistoryUnread = true;
          ({savedPayments, unreadHashes} = e ?? {});
        }
      }
      if (fetchUTXOs) {
        utxos = await readOr(null, () => nativeCoin.getUTXOs?.());
        isUTXOsUnread = !utxos;
        utxos ??= coinDef?.UTXOs;
      }
      try {
        const resp = (await nativeCoin.getBalance?.()) || 0;
        if (isBitcoin) {
          balance = resp?.totalBalance || 0;
          if (Array.isArray(resp?.deriveAddresses)) {
            deriveAddresses = resp?.deriveAddresses;
          }
          legacyScanDone = !!resp?.isLegacyScanDone;
        } else {
          balance = resp;
        }
      } catch (e) {
        isBalanceUnread = true;
        balance = convertToSmallAmount(coinDef?.totalAmount, coinDef?.decimal);
      }
    }
    // XRP, Stellar and Polkadot keep a part of the balance back. Without an
    // answer the last known part stays.
    const minimumBalance = skipData
      ? undefined
      : await readOr(undefined, () => nativeCoin.getMinimumBalance?.());
    let listOfUnClaimedDeposits;
    if (
      isFetchUnclaimDeposit &&
      isUnclaimDepositSupportedChain(coinDef?.chain_name)
    ) {
      listOfUnClaimedDeposits = await readOr(
        coinDef?.listOfUnClaimedDeposits,
        async () => (await nativeCoin.unClaimedOnChainDeposit?.()) || [],
      );
    }
    const finalUTXOs = Array.isArray(utxos) ? utxos : [];
    const toShown = transactions =>
      transactions.map(item => {
        const amount = item?.amount;
        return {
          ...item,
          totalCourse: calculatePrice(amount, coinDef?.decimal, currentPrice),
          amount: parseBalance(amount, coinDef?.decimal),
        };
      });
    const finalTransactions = Array.isArray(trxs)
      ? toShown(trxs)
      : withSavedPayments(
          // Kept, but with today's price.
          knownTransactions.map(item => ({
            ...item,
            totalCourse: calculatePrice(
              convertToSmallAmount(item?.amount, coinDef?.decimal),
              coinDef?.decimal,
              currentPrice,
            ),
          })),
          savedPayments && toShown(savedPayments),
          unreadHashes,
        );

    let isDelegationAvailable = !!coinDef?.isDelegationAvailable;
    if (isFetchDelegation && isEip7702SupportedChain(coinDef?.chain_name)) {
      const result = await readOr({error: true}, () =>
        nativeCoin.checkDelegation?.(),
      );
      if (!result?.error) {
        isDelegationAvailable = !!result?.isDelegated;
      }
    }

    const totalBalanceString = new BigNumber(stakingBalance)
      .plus(new BigNumber(unstakingBalance))
      .plus(new BigNumber(balance))
      .toString();
    const newCoin = {
      ...coinDef,
      appVersion: APP_VERSION,
      privateKey: nativeCoin.privateKey,
      address: nativeCoin.address,
      // Hedera only: the ledger account id, kept separate from the address.
      accountId: nativeCoin?.accountId ?? coinDef?.accountId,
      publicKey: nativeCoin?.publicKey,
      extendedPublicKey: nativeCoin?.extendedPublicKey,
      extendedPrivateKey: nativeCoin?.extendedPrivateKey,
      totalCourse: calculatePrice(balance, coinDef?.decimal, currentPrice),
      totalAmount: parseBalance(balance, coinDef?.decimal),
      stakingCourse: calculatePrice(
        stakingBalance,
        coinDef?.decimal,
        currentPrice,
      ),
      stakingBalance: parseStakingBalance,
      unstakingBalance: parseBalance(unstakingBalance, coinDef?.decimal),
      totalBalanceCourse: calculatePrice(
        totalBalanceString,
        coinDef?.decimal,
        currentPrice,
      ),
      totalBalance: parseBalance(totalBalanceString, coinDef?.decimal),
      currencyRate: currentPrice,
      isPriceUnread: areNoPricesRead && !isUnverifiedTicker,
      isUnverifiedTicker,
      isBalanceUnread,
      isHistoryUnread,
      transactions: finalTransactions,
      staking,
      stakingInfo,
      energyBalance: parseBalance(energyBalance, coinDef?.decimal),
      bandwidthBalance: parseBalance(bandwidthBalance, coinDef?.decimal),
      isDelegationAvailable,
    };
    if (isBitcoin) {
      newCoin.deriveAddresses = deriveAddresses;
      newCoin.UTXOs = finalUTXOs;
      newCoin.isUTXOsUnread = isUTXOsUnread;
      // Set-only: a coin created on a fresh in-app mnemonic (wallet flagged
      // isLegacyFree) or one whose legacy usage scan completed never rescans.
      if (legacyScanDone || wallet?.isLegacyFree) {
        newCoin.isLegacyScanDone = true;
      }
    }
    if (minimumBalance !== undefined) {
      newCoin.minimumBalance = minimumBalance;
    }
    if (listOfUnClaimedDeposits !== undefined) {
      newCoin.listOfUnClaimedDeposits = listOfUnClaimedDeposits;
    }
    if (energyBalance !== undefined) {
      newCoin.energyBalance = parseBalance(energyBalance, coinDef?.decimal);
    }
    if (bandwidthBalance !== undefined) {
      newCoin.bandwidthBalance = parseBalance(
        bandwidthBalance,
        coinDef?.decimal,
      );
    }
    if (txHash) {
      const recentTransaction = await readOr(null, () =>
        getSingleTransaction(state, coinDef, wallet, txHash),
      );
      if (recentTransaction) {
        newCoin.recentTransaction = recentTransaction;
      }
    }
    return newCoin;
  } catch (err) {
    console.error('Error in getCoinSnapshot', err);
    throw err;
  }
};

export const getSingleTransaction = async (state, coinDef, wallet, txHash) => {
  const customRpcUrl = selectCustomRpcUrlByChainAndWallet(
    coinDef?.chain_name,
    wallet?.clientId,
  )(state);
  const nativeCoin = await getCoin(
    wallet.phrase,
    coinDef,
    null,
    wallet,
    customRpcUrl,
  );
  const currentPrice = coinDef?.currencyRate || 0;
  let trx = await nativeCoin.getTransaction?.({
    txHash,
    contractAddress:
      coinDef?.type === 'token' ? coinDef?.contractAddress : null,
  });
  // `{data: null}` or `isStatusOnly`: not a transfer of this coin, so there is
  // no amount to work out; passed on as it is.
  if (trx?.data && !trx.data.isStatusOnly) {
    const amount = trx?.data?.amount;
    trx = {
      ...trx,
      data: {
        ...trx.data,
        totalCourse: calculatePrice(amount, coinDef?.decimal, currentPrice),
        amount: parseBalance(amount, coinDef?.decimal),
      },
    };
  }
  return trx;
};

export const getNativeCoin = async (state, coinSnapshot, walletSnapshot) => {
  const wallet = walletSnapshot || selectCurrentWallet(state);
  const coin = coinSnapshot || selectCurrentCoin(state);
  let transactionFee = null;
  const validatedChainName = validateSupportedChain(coin?.chain_name);
  if (!validatedChainName) {
    console.error('chain not supported');
    return null;
  }
  if (coin?.type === 'token') {
    transactionFee = getTransferDataEstimateFee(state);
  }
  const customRpcUrl = selectCustomRpcUrlByChainAndWallet(
    coin?.chain_name,
    wallet?.clientId,
  )(state);
  return getCoin(wallet.phrase, coin, transactionFee, wallet, customRpcUrl);
};
export const createCoins = async (
  wallet,
  state,
  skipData,
  customCoinList = null,
) => {
  const coins = [];
  // Use custom coin list if provided, otherwise use selectAllActiveCurrencies
  const allActiveCurrency = customCoinList || selectAllActiveCurrencies(state);
  const allSymbols = allActiveCurrency?.map(item => item.symbol)?.join(',');
  const localCurrency = state.settings.localCurrency || 'USD';
  let priceObj = {};
  if (!skipData) {
    priceObj = await getPrice(allSymbols, localCurrency);
  }

  for (const coinDef of allActiveCurrency) {
    // A coin definition never brings its own address or keys: they are
    // derived for this wallet.
    const coin = stripCoinKeyMaterial(coinDef);
    const validatedChainName = validateSupportedChain(coin?.chain_name);
    if (!validatedChainName) {
      continue;
    }
    const newCoin = await getCoinSnapshot(
      state,
      coin,
      wallet,
      priceObj,
      skipData,
    );
    coins.push(newCoin);
  }
  return coins;
};

export const createCoin = async (wallet, coinDef, state) => {
  // A coin definition never brings its own address or keys: they are
  // derived for this wallet.
  const coin = stripCoinKeyMaterial(coinDef);
  const symbol = coin?.symbol;
  const localCurrency = state.settings.localCurrency || 'USD';
  const priceObj = await getPrice(symbol, localCurrency);
  const validatedChainName = validateSupportedChain(coin?.chain_name);
  if (!validatedChainName) {
    return null;
  }
  return await getCoinSnapshot(
    state,
    coin,
    wallet,
    priceObj,
    false,
    false,
    false,
  );
};

const updateDeriveAddressesInCoin = (parentCoin, newCoin) => {
  const deriveAddresses = parentCoin?.deriveAddresses;
  const address = parentCoin?.address;
  if (Array.isArray(deriveAddresses) && deriveAddresses?.length) {
    // The new coin takes the parent's selected address, so it must take the
    // key for that address too: its own key came from chain_existing_coin or
    // the default derivation and signs for a different account whenever the
    // parent sits on another derive address ("transaction from mismatch").
    let privateKey = getPrivateKeyForCoinAddress({
      chain_name: parentCoin?.chain_name,
      address,
      deriveAddresses,
      privateKey: parentCoin?.privateKey,
    });
    // EVM: that is only the parent's unchecked key when the derive entry has
    // none, so copy a key only once ethers proves it signs for the address;
    // otherwise the new coin keeps its own key. Other chains can't be checked
    // here and take the parent's key.
    if (isEVMChain(parentCoin?.chain_name)) {
      privateKey = [privateKey, newCoin?.privateKey].find(key =>
        isPrivateKeyForAddress(key, address),
      );
    }
    return {
      ...newCoin,
      deriveAddresses,
      address,
      ...(privateKey ? {privateKey} : {}),
      // The parent's list is already legacy-resolved; carry the marker so
      // the re-added coin doesn't regenerate/rescan the legacy window.
      ...(parentCoin?.isLegacyScanDone ? {isLegacyScanDone: true} : {}),
    };
  }
  console.warn('derive address not found while adding coin');
  return newCoin;
};

export const addExistingDeriveAddress = (currentWallet, coin) => {
  const coinType = coin?.type;
  const chainName = coin?.chain_name;
  const allCoins = Array.isArray(currentWallet?.coins)
    ? currentWallet?.coins
    : [];
  if (allCoins?.length) {
    if (coinType === 'token') {
      const parentCoin = allCoins.find(
        item => item.type === 'coin' && item?.chain_name === chainName,
      );
      if (parentCoin) {
        return updateDeriveAddressesInCoin(parentCoin, coin);
      }
    }
    if (isEVMChain(chainName)) {
      const ethereumCoin = allCoins.find(
        item => item.type === 'coin' && item?.chain_name === 'ethereum',
      );
      return updateDeriveAddressesInCoin(ethereumCoin, coin);
    }
  }
  return coin;
};

export const BALANCES_UNKNOWN_MESSAGE =
  'The balances could not be read. Check your connection and open the batch again.';

export const fetchBatchTransactionBalances = async (
  transactions,
  currentState,
  validateSufficientBalance = false,
) => {
  const uniqueCoins = {};
  const uniqueCoinDetails = [];
  const walletIds = []; // The wallet of each entry in uniqueCoinDetails
  const transactionAmounts = {}; // Track total amounts needed per coin using BigNumber

  // Process transactions and collect unique coins + required amounts
  transactions?.forEach(transaction => {
    const key = createBalanceKey(transaction?.coinInfo);

    if (!uniqueCoins[key]) {
      uniqueCoins[key] = true;
      uniqueCoinDetails.push(transaction?.coinInfo);
      walletIds.push(transaction?.wallet_id);
      transactionAmounts[key] = new BigNumber(0);
    }

    // Add transaction amount to total needed for this coin using BigNumber
    const amount = new BigNumber(transaction?.transferData?.amount || 0);
    transactionAmounts[key] = transactionAmounts[key].plus(amount);
  });

  // Fetch current balances. Asked by address: the account need not be the
  // wallet's first one, and a payment of a batch holds no key to find it by.
  const tPromises = uniqueCoinDetails.map(async (item, index) => {
    const {chain_name, address, contractAddress, decimal, symbol} = item || {};
    const customRpcUrl = selectCustomRpcUrlByChainAndWallet(
      chain_name,
      walletIds[index],
    )(currentState);
    const chain = getChain(chain_name, undefined, customRpcUrl);
    const balance =
      item?.type === 'token' && contractAddress
        ? await chain?.getTokenBalance({
            address,
            contractAddress,
            decimal,
            symbol,
          })
        : await chain?.getBalance({address, chain_name});
    return parseBalance(balance, decimal);
  });

  let balances;
  try {
    balances = await Promise.all(tPromises);
  } catch (e) {
    console.error('Error in the balances of a batch', e);
    throw notSentError(BALANCES_UNKNOWN_MESSAGE);
  }
  const balanceObj = {};

  // Create balance object and validate if requested
  for (let i = 0; i < balances.length; i++) {
    const coinInfo = uniqueCoinDetails?.[i];
    const balance = balances[i];
    const key = createBalanceKey(coinInfo);
    balanceObj[key] = balance;

    // Balance validation using BigNumber for precise comparison
    if (validateSufficientBalance) {
      const transactionKey = createBalanceKey(coinInfo);
      const requiredAmount = transactionAmounts[transactionKey];
      const availableBalance = new BigNumber(balance || 0);

      if (availableBalance.isLessThan(requiredAmount)) {
        throw new Error(
          `Insufficient balance for ${coinInfo?.symbol || 'token'} on ${
            coinInfo?.chain_display_name || coinInfo?.chain_name
          }. ` +
            `Required: ${requiredAmount.toString()}, Available: ${availableBalance.toString()}`,
        );
      }
    }
  }

  return balanceObj;
};
