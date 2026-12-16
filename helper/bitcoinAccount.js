/*
 * The addresses one WalletConnect Bitcoin session can use (pure). bip122 has
 * one account per address type: the connected address plus the wallet's other
 * addresses of that type (`deriveAddresses`, balances in satoshis). The
 * request screen gets them without keys; the signer gets the same ones with
 * keys, so both work from the same list.
 */

// bip122 has one chain id for every Bitcoin address type, so the type is the
// user's choice in the connect screen rather than the dApp's.
export const BTC_VARIANT_CHAIN_NAMES = [
  'bitcoin',
  'bitcoin_segwit',
  'bitcoin_legacy',
  'bitcoin_taproot',
];

// The account key derives standard paths only, never a custom one.
const canSign = (item, extendedPrivateKey) =>
  !!item?.address &&
  (!!item.privateKey || (!!extendedPrivateKey && !item.isCustom));

/**
 * {addresses, extendedPrivateKey}: the connected address first, then the
 * coin's other addresses the wallet can sign for. null when none of `coins`
 * (the session's own wallet) has the connected address.
 */
export const getBitcoinAccount = ({coins, chain_name, address}) => {
  const chain = chain_name?.toLowerCase?.();
  if (!address || !BTC_VARIANT_CHAIN_NAMES.includes(chain)) {
    return null;
  }
  for (const coin of Array.isArray(coins) ? coins : []) {
    if (coin?.type !== 'coin' || coin.chain_name?.toLowerCase?.() !== chain) {
      continue;
    }
    const {extendedPrivateKey} = coin;
    const items = (
      Array.isArray(coin.deriveAddresses) ? coin.deriveAddresses : []
    ).filter(item => canSign(item, extendedPrivateKey));
    const connected =
      items.find(item => item.address === address) ||
      (coin.address === address && coin.privateKey
        ? {address, privateKey: coin.privateKey}
        : null);
    if (connected) {
      return {
        addresses: [
          connected,
          ...items.filter(item => item.address !== address),
        ],
        extendedPrivateKey,
      };
    }
  }
  return null;
};

/** The same addresses for the screen: {address, derivePath, balance}, no keys. */
export const getBitcoinAccountAddresses = ({coins, chain_name, address}) => {
  const account = getBitcoinAccount({coins, chain_name, address});
  if (!account) {
    return address &&
      BTC_VARIANT_CHAIN_NAMES.includes(chain_name?.toLowerCase?.())
      ? [{address}]
      : [];
  }
  return account.addresses.map(({address: own, derivePath, balance}) => ({
    address: own,
    derivePath,
    balance,
  }));
};

/** The connected address (first) and the others that hold a balance. */
export const withBitcoinBalance = addresses =>
  addresses.filter((item, index) => index === 0 || Number(item.balance) > 0);

const BECH32 = /^(bc|tb|bcrt)1/i;

/** Bech32 addresses read the same in either case; base58 ones do not. */
export const isSameBitcoinAddress = (a, b) =>
  typeof a === 'string' &&
  typeof b === 'string' &&
  (a === b ||
    (BECH32.test(a) && BECH32.test(b) && a.toLowerCase() === b.toLowerCase()));

/**
 * Review of a bip122 getAccountAddresses request: exactly the addresses
 * BitcoinChain.getAccounts returns, so the user sees them before the site.
 */
export const reviewBitcoinAddressRequest = addresses => {
  const shared = withBitcoinBalance(addresses);
  return {
    level: shared.length > 1 ? 'warn' : 'none',
    blocked: false,
    reasons:
      shared.length > 1
        ? [
            `The site will see these ${shared.length} addresses, their balances and their payment history, and that they belong to one wallet.`,
          ]
        : [],
    rows: shared.map(({address}, index) => ({
      label: `Address ${index + 1}`,
      value: address,
    })),
  };
};

/**
 * Review of a bip122 signMessage request: null for the connected address, a
 * row for another address of the wallet, blocked for any other.
 */
export const reviewBitcoinSignMessage = (signTypeData, addresses) => {
  const data = Array.isArray(signTypeData) ? signTypeData[0] : signTypeData;
  const named = data?.address;
  if (
    !named ||
    !addresses.length ||
    isSameBitcoinAddress(named, addresses[0].address)
  ) {
    return null;
  }
  const own = addresses.find(item => isSameBitcoinAddress(item.address, named));
  return own
    ? {
        level: 'none',
        blocked: false,
        reasons: [],
        rows: [{label: 'Signs with', value: own.address}],
      }
    : {
        level: 'danger',
        blocked: true,
        reasons: [
          'The site asks to sign with an address that does not belong to this wallet. It cannot be signed.',
        ],
        rows: [],
      };
};
