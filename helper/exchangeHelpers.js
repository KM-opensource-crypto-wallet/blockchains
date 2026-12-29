import BigNumber from 'bignumber.js';
import {
  getCustomizePublicAddress,
  isBitcoinChain,
  isBitcoinTypeChain,
  isEVMChain,
} from 'dok-wallet-blockchain-networks/helper';
import {getAvailableAmount} from 'dok-wallet-blockchain-networks/helper/availableAmount';
import {removeInvisibleCharacters} from 'dok-wallet-blockchain-networks/helper/evmSignReview';

// A token's contract for comparing: EVM contracts are hex, any letter case is
// the same one; other chains' addresses are exact. '' for a coin.
const contractKey = contract => {
  const text = String(contract ?? '').trim();
  return /^0x[0-9a-f]{40}$/i.test(text) ? text.toLowerCase() : text;
};

// The coin on its network, whatever its contract.
const tickerKey = coin =>
  `${coin?.chain_name}_${String(coin?.symbol ?? '').toUpperCase()}`;

// Capital letters of other alphabets (Cyrillic, Greek) and the tugrik sign that
// are drawn like a Latin one.
const LOOKALIKES = {
  A: '\u0410\u0391',
  B: '\u0412\u0392',
  C: '\u0421\u03f9',
  D: '\u0500',
  E: '\u0415\u0395',
  G: '\u050c',
  H: '\u041d\u0397\u04ba',
  I: '\u0406\u0399\u04c0',
  J: '\u0408\u037f',
  K: '\u041a\u039a',
  M: '\u041c\u039c',
  N: '\u039d',
  O: '\u041e\u039f',
  P: '\u0420\u03a1',
  Q: '\u051a',
  S: '\u0405',
  T: '\u0422\u03a4\u20ae',
  V: '\u0474',
  W: '\u051c',
  X: '\u0425\u03a7',
  Y: '\u0423\u04ae\u03a5',
  Z: '\u0396',
};
const LATIN_OF = new Map(
  Object.entries(LOOKALIKES).flatMap(([latin, others]) =>
    [...others].map(other => [other, latin]),
  ),
);

// The same for two symbols that read the same on the screen: no spaces, no
// characters that are drawn as nothing, wide and look-alike letters as normal
// ones.
const shownTickerKey = coin =>
  [
    ...removeInvisibleCharacters(tickerKey(coin).normalize('NFKC')).replace(
      /\s/g,
      '',
    ),
  ]
    .map(letter => LATIN_OF.get(letter) ?? letter)
    .join('');

// Other letters can look like Latin ones too, so such a symbol never stands
// alone.
const hasUnusualLetter = coin => /[^\x20-\x7e]/.test(String(coin?.symbol));

// Names one asset. Anyone can create a token with the symbol of another one
// on the same network, so a token is named by its contract too.
export const getSwapCoinKey = coin => {
  const contract = contractKey(coin?.contractAddress);
  return contract ? `${tickerKey(coin)}_${contract}` : tickerKey(coin);
};

// The rows of the swap's coin picker: every asset that is switched on in one
// of the wallets, once. `contract_label` is set only when another row has the
// same symbol (as shown) and network, or may have, so the user can tell the two
// apart.
export const buildSwapCoinOptions = allWallets => {
  const coins = new Map();
  for (const wallet of allWallets ?? []) {
    for (const coin of wallet?.coins ?? []) {
      const key = getSwapCoinKey(coin);
      if (coin?.isInWallet && !coins.has(key)) {
        coins.set(key, coin);
      }
    }
  }
  const tickers = [...coins.values()].map(shownTickerKey);
  return [...coins].map(([value, coin]) => {
    const needsLabel =
      hasUnusualLetter(coin) ||
      tickers.filter(ticker => ticker === shownTickerKey(coin)).length > 1;
    return {
      value,
      options: {
        title: coin.name,
        symbol: coin.symbol,
        decimal: coin.decimal,
        currencyRate: coin.currencyRate,
        chain_symbol: coin.chain_symbol,
        contract_address: coin.contractAddress,
        ...(needsLabel && coin.contractAddress
          ? {contract_label: getCustomizePublicAddress(coin.contractAddress)}
          : {}),
        icon: coin.icon,
        chain_name: coin.chain_name,
        chain_display_name:
          coin.type === 'token' || isBitcoinChain(coin.chain_name)
            ? coin.chain_display_name
            : '',
      },
      label: coin.name,
    };
  });
};

// The coin of the open wallet that the picked row of the sale form stands for.
export const getCoinToSell = (option, wallet) =>
  wallet?.coins?.find(
    coin =>
      coin?.isInWallet &&
      getSwapCoinKey(coin) === getSwapCoinKey(option?.options),
  );

// The wallets that can take part in a swap of the picked option, and the one
// selected at first: the current wallet when it has the asset switched on.
// `chosen` ({walletClientId} or {address}): the wallet picked before. It stays
// picked while it has the asset, so coming back to the screen or turning the
// swap around never pays from, or into, another wallet.
export const getSwapCoinDetails = ({
  option,
  allWallets,
  currentWalletClientId,
  chosen,
}) => {
  const wantedKey = getSwapCoinKey({
    chain_name: option?.options?.chain_name,
    symbol: option?.options?.symbol,
    contractAddress: option?.options?.contract_address,
  });
  const possibleCoinDetails = [];
  let kept = null;
  let selected = null;
  for (const walletDetails of allWallets ?? []) {
    const coinDetails = walletDetails?.coins?.find(
      coin => coin?.isInWallet && getSwapCoinKey(coin) === wantedKey,
    );
    if (!coinDetails) {
      continue;
    }
    const entry = {
      label: `${walletDetails?.walletName}: ${getCustomizePublicAddress(
        coinDetails.address,
      )}`,
      value: coinDetails.address,
      options: {coinDetails, walletDetails},
    };
    possibleCoinDetails.push(entry);
    const isChosen = chosen?.walletClientId
      ? walletDetails.clientId === chosen.walletClientId
      : !!chosen?.address && coinDetails.address === chosen.address;
    // Two wallets can hold the same address: the open one goes first.
    if (
      isChosen &&
      (!kept || walletDetails.clientId === currentWalletClientId)
    ) {
      kept = entry;
    }
    if (walletDetails.clientId === currentWalletClientId) {
      selected = entry;
    }
  }
  selected = kept ?? selected ?? possibleCoinDetails[0];
  return {
    possibleCoinDetails,
    selectedCoinDetails: selected?.options?.coinDetails ?? {},
    selectedWalletDetails: selected?.options?.walletDetails ?? {},
  };
};

// One canonical key per trading pair, used to store per-provider minimums.
// Returns null when either side is incomplete so callers never write under
// a "null"/"undefined" key. Keyed by chain_name, not chain_symbol — symbols
// collide across chains (ETH on ethereum/arbitrum/base) — and by contract,
// because two tokens of one network can have the same symbol.
export const buildExchangePairKey = (fromAsset, toAsset) => {
  const fromSymbol = fromAsset?.symbol;
  const fromNetwork = fromAsset?.chain_name;
  const toSymbol = toAsset?.symbol;
  const toNetwork = toAsset?.chain_name;
  if (!fromSymbol || !fromNetwork || !toSymbol || !toNetwork) {
    return null;
  }
  return `${getSwapCoinKey(fromAsset)}__${getSwapCoinKey(toAsset)}`;
};

const toPositiveBN = value => {
  const bn = new BigNumber(value ?? NaN);
  return bn.isFinite() && bn.gt(0) ? bn : null;
};

// The digits an amount of the swap form is cut to.
const cutToFormDecimals = (amountBN, asset) =>
  amountBN
    .decimalPlaces(
      Math.min(Number(asset?.decimal ?? 8), 8),
      BigNumber.ROUND_DOWN,
    )
    .toFixed();

// What a swap by contract can cost: on EVM networks about 25 times a payment.
const CONTRACT_SWAP_TIMES = 25;
const CONTRACT_SWAP_COST = {tron: '50', solana: '0.01'};
// Kept back for it only while that is a small part of the balance: other
// providers take a plain payment.
const CONTRACT_SWAP_SHARE = 0.1;
// Room for a fee that rises until the user confirms. A memo can almost double
// the size of a Bitcoin payment.
const PAYMENT_FEE_MARGIN = 1.2;
const BITCOIN_FEE_MARGIN = 2;
// What a payment of almost everything needs beside the fee: SOL and ADA accept
// no smaller rest, and TRX takes it for a deposit address that is new.
const PAYMENT_EXTRA = {solana: '0.0009', cardano: '1.2', tron: '1.1'};

// Pre-fill for the amount input when a pair is picked: roughly targetUsd
// worth of the from-coin (so most providers clear their minimums), capped at
// what the user can spend; a network's own coin leaves a tenth for the fee.
// Falls back to slightly above the lowest known provider
// minimum when no fiat rate is available, and to '' when nothing sensible
// can be derived. Only ever used when the amount field is empty — a typed
// amount is never overwritten.
export const getSmartDefaultAmount = ({
  fromAsset,
  lowestMinimum,
  targetUsd = 100,
}) => {
  const rate = toPositiveBN(fromAsset?.currencyRate);
  const balance = toPositiveBN(getAvailableAmount(fromAsset))?.multipliedBy(
    fromAsset?.type === 'token' ? 1 : 1 - CONTRACT_SWAP_SHARE,
  );
  let amountBN = rate ? new BigNumber(targetUsd).dividedBy(rate) : null;
  if (!amountBN) {
    const minBN = toPositiveBN(lowestMinimum);
    amountBN = minBN ? minBN.multipliedBy(1.1) : null;
  }
  if (!amountBN) {
    return '';
  }
  if (balance && amountBN.gt(balance)) {
    amountBN = balance;
  }
  return cutToFormDecimals(amountBN, fromAsset);
};

// MAX of a network's own coin: the balance less the fee, so that the swap can
// be paid. `fee`: of a plain payment of everything. Whether the provider takes
// a payment or a contract call is known only once the order is made; one that
// still does not fit is refused then, with the numbers (currentTransferSlice).
export const getSwapMaxAmount = ({asset, fee, spendableBalance}) => {
  // The chain can find less than the balance: coins it cannot sign.
  const available = BigNumber.min(
    getAvailableAmount(asset),
    toPositiveBN(spendableBalance) ?? Infinity,
  );
  const feeBN = toPositiveBN(fee);
  if (asset?.type === 'token' || !feeBN) {
    return cutToFormDecimals(available, asset);
  }
  const contractCost = isEVMChain(asset?.chain_name)
    ? feeBN.multipliedBy(CONTRACT_SWAP_TIMES)
    : new BigNumber(CONTRACT_SWAP_COST[asset?.chain_name] ?? 0);
  const paymentCost = feeBN
    .multipliedBy(
      isBitcoinTypeChain(asset?.chain_name)
        ? BITCOIN_FEE_MARGIN
        : PAYMENT_FEE_MARGIN,
    )
    .plus(PAYMENT_EXTRA[asset?.chain_name] ?? 0);
  const kept = contractCost.gt(available.multipliedBy(CONTRACT_SWAP_SHARE))
    ? paymentCost
    : BigNumber.max(paymentCost, contractCost);
  // Too little for the fee: the whole amount, and the form or the confirm
  // screen says what is missing.
  return cutToFormDecimals(
    available.gt(kept) ? available.minus(kept) : available,
    asset,
  );
};

// The maximum derive addresses a wallet can hold (walletsSlice's own hard
// cap), reused here so the exchange payload can never exceed it.
const MAX_FROM_ADDRESSES = 100;

// Sender address list for BTC-origin exchange payloads. LI.FI gathers UTXOs
// across every address the payload names — HD wallets rotate change
// addresses, so the primary address alone is often empty while the wallet
// holds funds. Only funded addresses are sent (never the xpub — same
// data-minimization stance as dokApi stripping privateKey), primary address
// first so refunds/attribution stay predictable. Returns undefined for
// non-BTC chains so every other payload keeps its exact shape.
export const collectFromAddresses = asset => {
  if (!isBitcoinChain(asset?.chain_name)) {
    return undefined;
  }
  const funded = (asset?.deriveAddresses || [])
    .filter(
      item =>
        typeof item?.address === 'string' &&
        item.address &&
        toPositiveBN(item?.balance),
    )
    .map(item => item.address);
  const list = [asset?.address, ...funded].filter(
    address => typeof address === 'string' && address,
  );
  return [...new Set(list)].slice(0, MAX_FROM_ADDRESSES);
};

// The helper/index.js debounce fires callbacks from a bare setTimeout and
// returns undefined, so callers can neither await nor cancel it. This one
// returns the wrapped function with a .cancel() for unmount cleanup.
export const createDebounced = (fn, waitMs) => {
  let timer = null;
  const debounced = (...args) => {
    if (timer) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      timer = null;
      fn(...args);
    }, waitMs);
  };
  debounced.cancel = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };
  return debounced;
};
