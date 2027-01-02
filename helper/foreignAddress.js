/*
 * Finds coins of a wallet that hold the address or a key of another wallet on
 * this device, or an EVM or Tron address its phrase does not lead to, and works
 * out the wallet's own ones from its phrase or key.
 *
 * `deriveCoin(phrase, coinDefinition, walletData)` is cryptoChain's getCoin,
 * `derivePath(chain_name, phrase, path)` gives {account: {address, privateKey}}.
 */
import {
  DERIVATION_CONFIG,
  isEVMChain,
} from 'dok-wallet-blockchain-networks/helper';
import {pickDerivedFields} from 'dok-wallet-blockchain-networks/helper/restoreRebuild';
import {
  getDeriveFamily,
  isSameAddress,
} from 'dok-wallet-blockchain-networks/redux/wallets/walletSecrets';

const addressKey = (chain_name, address) =>
  `${getDeriveFamily(chain_name)} ${
    isEVMChain(chain_name) ? address.toLowerCase() : address
  }`;

const isSameSecret = (first, second) =>
  first.phrase
    ? first.phrase === second.phrase
    : first.privateKey === second.privateKey;

const coinsOf = wallet =>
  (wallet.coins || []).filter(coin => coin?.chain_name && coin.address);

// What a coin added later gets its address from, in the shape of a coin.
const recordsOf = wallet =>
  Object.entries(wallet.chain_existing_coin || {})
    .filter(([, record]) => record?.address)
    .map(([chain_name, record]) => ({...record, chain_name, isRecord: true}));

// The list is null when the extra addresses are switched off.
const listOf = coin =>
  (coin.deriveAddresses || []).filter(entry => entry?.address);

const entriesOf = coin => [coin, ...listOf(coin)];

// Which wallets have an address or a key, and which entries of coins a key is
// in. A record does not count: its key can be replaced with that of the coin.
const createIndex = wallets => {
  const owners = new Map();
  const places = new Map();
  const add = (index, key, value) =>
    index.set(key, (index.get(key) || new Set()).add(value));
  wallets.forEach(wallet =>
    [...coinsOf(wallet), ...recordsOf(wallet)].forEach(
      ({chain_name, isRecord, ...coin}) =>
        entriesOf(coin).forEach(entry => {
          const {address, privateKey} = entry;
          const key = addressKey(chain_name, address);
          add(owners, key, wallet);
          if (privateKey) {
            add(owners, privateKey, wallet);
            if (!isRecord) {
              add(places, privateKey, {wallet, chain_name, entry});
            }
          }
        }),
    ),
  );
  return {
    findOthers: (wallet, key) =>
      [...(owners.get(key) || [])].filter(
        other => !isSameSecret(wallet, other),
      ),
    findOtherPlaces: (chain_name, {address, privateKey}) =>
      [...(places.get(privateKey) || [])].filter(
        place =>
          addressKey(place.chain_name, place.entry.address) !==
          addressKey(chain_name, address),
      ),
  };
};

// The coins that share their addresses with the chain.
const familyOf = (coins, chain_name) =>
  coins.filter(
    coin => getDeriveFamily(coin.chain_name) === getDeriveFamily(chain_name),
  );

const listedEntries = (wallet, chain_name) =>
  familyOf(coinsOf(wallet), chain_name).flatMap(listOf);

const findPath = (wallet, chain_name, address) =>
  listedEntries(wallet, chain_name).find(
    entry =>
      entry.derivePath && isSameAddress(chain_name, entry.address, address),
  )?.derivePath;

const createAccountReader = ({deriveCoin, derivePath}) => {
  const answers = new Map();
  const readOnce = (key, read) => {
    if (!answers.has(key)) {
      answers.set(
        key,
        read().catch(() => null),
      );
    }
    return answers.get(key);
  };
  // All EVM networks have one address.
  const toReadName = chain_name =>
    isEVMChain(chain_name) ? 'ethereum' : chain_name;
  // A key can have two kinds of address (Litecoin): the one in use counts.
  const readMain = ({clientId, phrase, privateKey}, chain_name, address) => {
    const name = toReadName(chain_name);
    return readOnce(`${clientId} ${name} ${phrase ? '' : address}`, async () =>
      deriveCoin(
        phrase,
        {chain_name: name, type: 'coin'},
        {privateKey, ...(!phrase && {knownAddress: address})},
      ),
    );
  };
  const readPath = ({clientId, phrase}, chain_name, path) => {
    // The iPhone's key code stops the app for a name it does not know.
    const name = toReadName(chain_name);
    return readOnce(`${clientId} ${name} ${path}`, async () => {
      const answer =
        DERIVATION_CONFIG[name] && (await derivePath(name, phrase, path));
      return answer?.account;
    });
  };
  // The wallet's own account with this address; false: it is not its own one,
  // null: that could not be worked out.
  const readOwn = async (wallet, chain_name, entry) => {
    const {address} = entry;
    const main = await readMain(wallet, chain_name, address);
    if (!main?.address) {
      return null;
    }
    const isIt = account =>
      isSameAddress(chain_name, account?.address, address);
    const known = entriesOf(main).find(isIt);
    if (known) {
      return known;
    }
    const path = entry.derivePath || findPath(wallet, chain_name, address);
    const isPathKnown = main.deriveAddresses?.some(
      item => item?.derivePath === path,
    );
    if (!path || !wallet.phrase || isPathKnown) {
      return false;
    }
    const account = await readPath(wallet, chain_name, path);
    return account?.address ? isIt(account) && account : null;
  };
  return {readMain, readOwn};
};

// The account of another wallet with this address, or null. An address made from
// another phrase cannot be this wallet's. A wallet of one key proves that only
// when this one has its own address on record.
const findOtherOwner = async (
  {readOwn, findOthers},
  wallet,
  chain,
  address,
) => {
  const recorded = wallet.chain_existing_coin?.[chain]?.address;
  for (const other of findOthers(wallet, addressKey(chain, address))) {
    const isProof =
      other.phrase || (recorded && !isSameAddress(chain, recorded, address));
    const account = isProof && (await readOwn(other, chain, {address}));
    if (account) {
      return account;
    }
  }
  return null;
};

// The networks whose first address has had the same path in every version: an
// address the phrase does not lead to is not the wallet's.
const hasFixedPath = (wallet, chain_name) =>
  !!wallet.phrase && ['evm', 'tron'].includes(getDeriveFamily(chain_name));

// Coins can name different keys for one address, and the vault keeps one: the
// key that leads to the address.
const findKey = async ({readMain}, wallet, chain_name, entry) => {
  const {address, privateKey} = entry;
  const keys = familyOf([...coinsOf(wallet), ...recordsOf(wallet)], chain_name)
    .flatMap(entriesOf)
    .filter(item => isSameAddress(chain_name, item.address, address))
    .map(item => item.privateKey);
  for (const key of new Set([privateKey, ...keys].filter(Boolean))) {
    const keyWallet = {clientId: key, privateKey: key};
    const account = await readMain(keyWallet, chain_name, address);
    if (isSameAddress(chain_name, account?.address, address)) {
      return key;
    }
  }
  return privateKey;
};

// Whether the repairs leave the key of this entry where it is.
const isKeyLeft = async (reader, {wallet, chain_name, entry}) => {
  const own = await reader.readOwn(wallet, chain_name, entry);
  if (own !== false) {
    return !own?.privateKey || own.privateKey === entry.privateKey;
  }
  if (await findOtherOwner(reader, wallet, chain_name, entry.address)) {
    return false;
  }
  return (
    !hasFixedPath(wallet, chain_name) ||
    (await findKey(reader, wallet, chain_name, entry)) === entry.privateKey
  );
};

// A wrong key that no other entry keeps stays: it may be the only copy.
const canReplaceKey = async (reader, chain_name, entry) => {
  for (const place of reader.findOtherPlaces(chain_name, entry)) {
    if (await isKeyLeft(reader, place)) {
      return true;
    }
  }
  return false;
};

const withOwnKey = async (reader, chain_name, entry, own) =>
  own?.privateKey &&
  own.privateKey !== entry.privateKey &&
  (await canReplaceKey(reader, chain_name, entry))
    ? {...entry, privateKey: own.privateKey}
    : entry;

// The vault keeps one key for each path: an address the path does not lead to
// would name the key of an own one. As a custom one it also stays when the
// extra addresses are switched off.
const withoutPath = (entry, privateKey) =>
  entry.isCustom && !entry.derivePath && entry.privateKey === privateKey
    ? entry
    : {address: entry.address, privateKey, isCustom: true};

// Android, iPhones and the web write one hex key in different ways.
const HEX_KEY = /^(0x)?[0-9a-f]{64}$/i;
const plainKey = key =>
  HEX_KEY.test(key) ? key.replace(/^0x/i, '').toLowerCase() : key;

// Whether the key of an address of another wallet is also somewhere else.
const canDropKey = async (reader, wallet, chain_name, entry, owner) => {
  const main = await reader.readMain(wallet, chain_name, entry.address);
  return (
    !entry.privateKey ||
    [owner, ...entriesOf(main)].some(
      account => plainKey(account.privateKey) === plainKey(entry.privateKey),
    ) ||
    canReplaceKey(reader, chain_name, entry)
  );
};

// The entry with its own key, or null when another wallet here has it. What
// nobody here owns keeps its key.
const repairEntry = async (reader, wallet, chain_name, entry) => {
  const own = await reader.readOwn(wallet, chain_name, entry);
  if (own !== false) {
    return withOwnKey(reader, chain_name, entry, own);
  }
  const owner = await findOtherOwner(reader, wallet, chain_name, entry.address);
  if (owner) {
    return (await canDropKey(reader, wallet, chain_name, entry, owner))
      ? null
      : withoutPath(entry, entry.privateKey);
  }
  if (!hasFixedPath(wallet, chain_name)) {
    return entry;
  }
  const key = await findKey(reader, wallet, chain_name, entry);
  const isReplaced =
    !entry.privateKey ||
    key === entry.privateKey ||
    (await canReplaceKey(reader, chain_name, entry));
  return withoutPath(entry, isReplaced ? key : entry.privateKey);
};

// The first address of the wallet comes first, and each address once.
const withMainEntry = (chain_name, main, entries) => {
  const isMain = entry =>
    isSameAddress(chain_name, entry.address, main.address);
  const {address, privateKey} = main;
  const mainEntry = [...(main.deriveAddresses || []), ...entries].find(
    isMain,
  ) || {address, privateKey};
  const unique = new Map();
  [mainEntry, ...entries].forEach(entry => {
    const key = addressKey(chain_name, entry.address);
    if (!unique.has(key)) {
      unique.set(key, entry);
    }
  });
  return [...unique.values()];
};

// The wallet's first account, and every address its coins list. `rest`: what
// else stays in the list.
const readOwnAccount = async (reader, wallet, chain_name, main, rest) => {
  const listed = await Promise.all(
    listedEntries(wallet, chain_name).map(async entry => {
      const own = await reader.readOwn(wallet, chain_name, entry);
      return own && withOwnKey(reader, chain_name, entry, own);
    }),
  );
  const entries = [
    ...(main.deriveAddresses || []),
    ...listed.filter(Boolean),
    ...rest,
  ];
  return {
    ...pickDerivedFields(main),
    deriveAddresses: entries.length
      ? withMainEntry(chain_name, main, entries)
      : undefined,
  };
};

// What to change in a coin, or null.
const readRepair = async (reader, wallet, coin) => {
  const {chain_name, address} = coin;
  const listed = listOf(coin);
  const repair = entry => repairEntry(reader, wallet, chain_name, entry);
  const main = await reader.readMain(wallet, chain_name, address);
  const shown = await repair(coin);
  const list = (await Promise.all(listed.map(repair))).filter(Boolean);
  if (!shown || shown.isCustom) {
    const rest = shown ? [...list, shown] : list;
    return readOwnAccount(reader, wallet, chain_name, main, rest);
  }
  const isListRight =
    list.length === listed.length &&
    list.every((entry, index) => entry === listed[index]);
  const isAccountKeyWrong =
    coin.extendedPrivateKey &&
    main?.extendedPrivateKey &&
    main.extendedPrivateKey !== coin.extendedPrivateKey &&
    (await reader.readOwn(wallet, chain_name, coin));
  if (shown === coin && isListRight && !isAccountKeyWrong) {
    return null;
  }
  return {
    address,
    privateKey: shown.privateKey,
    ...(isAccountKeyWrong && {
      extendedPrivateKey: main.extendedPrivateKey,
      extendedPublicKey: main.extendedPublicKey,
    }),
    ...(!isListRight && {
      deriveAddresses: withMainEntry(chain_name, main, list),
    }),
  };
};

// The families with a wrong address or key. Worked out are only what another
// wallet has too, and the shown address where the path is fixed.
const findWrongFamilies = async (reader, wallet, coins) => {
  const families = new Set();
  for (const coin of coins) {
    const {chain_name} = coin;
    const suspects = entriesOf(coin).filter(
      entry =>
        (entry === coin && hasFixedPath(wallet, chain_name)) ||
        [addressKey(chain_name, entry.address), entry.privateKey].some(
          key => reader.findOthers(wallet, key).length,
        ),
    );
    for (const entry of suspects) {
      if (
        !families.has(getDeriveFamily(chain_name)) &&
        (await repairEntry(reader, wallet, chain_name, entry)) !== entry
      ) {
        families.add(getDeriveFamily(chain_name));
      }
    }
  }
  return families;
};

const toRecord = (record, {deriveAddresses, ...account}) =>
  account.address === record.address ? {...record, ...account} : account;

// Nobody here owns the old address: it stays in the list.
const isOldKept = ({address}, account) =>
  account.address !== address &&
  !!account.deriveAddresses?.some(entry => entry.address === address);

// A record may be the only place of such a key.
const isOnlyInRecord = (wallet, record, account) =>
  !!record.privateKey &&
  isOldKept(record, account) &&
  !coinsOf(wallet)
    .flatMap(entriesOf)
    .some(entry => entry.privateKey === record.privateKey);

const repairWallet = async (reader, wallet) => {
  const all = [...coinsOf(wallet), ...recordsOf(wallet)];
  const families = await findWrongFamilies(reader, wallet, all);
  const repair = {
    clientId: wallet.clientId,
    accounts: [],
    records: {},
    hasStranger: false,
  };
  for (const coin of all) {
    const account =
      families.has(getDeriveFamily(coin.chain_name)) &&
      (await readRepair(reader, wallet, coin));
    if (account && !coin.isRecord) {
      repair.accounts.push({
        ...account,
        _id: coin._id,
        replaces: coin.address,
        knownAddresses: coin.deriveAddresses?.length,
      });
      repair.hasStranger ||= isOldKept(coin, account);
    } else if (account && !isOnlyInRecord(wallet, coin, account)) {
      repair.records[coin.chain_name] = toRecord(coin, account);
    }
  }
  return repair;
};

const heldKeysOf = wallet =>
  [...coinsOf(wallet), ...recordsOf(wallet)].flatMap(coin =>
    entriesOf(coin).map(({address, privateKey, extendedPrivateKey}) =>
      JSON.stringify([
        !!coin.isRecord,
        coin.chain_name,
        address,
        privateKey,
        extendedPrivateKey,
      ]),
    ),
  );

/**
 * Whether the wallets still have every address and key they had `before`:
 * repairs count on the other places of a key.
 */
export const areKeysStillHeld = (before, wallets) =>
  before.every(wallet => {
    const now = wallets.find(({clientId}) => clientId === wallet.clientId);
    if (!now || now === wallet) {
      return !!now;
    }
    const held = new Set(heldKeysOf(now));
    return heldKeysOf(wallet).every(key => held.has(key));
  });

/**
 * [{clientId, accounts, records, hasStranger}]: the coins and the `chain_existing_coin`
 * records to correct, with their own address and keys. `replaces` and
 * `knownAddresses` (how many it had) tell whether the coin changed meanwhile.
 * `hasStranger`: nobody here owns the old address, which stays in the list.
 */
export const findForeignAddressRepairs = async (wallets, derivers) => {
  const keyed = wallets.filter(wallet => wallet?.phrase || wallet?.privateKey);
  const reader = {
    ...createAccountReader(derivers),
    ...createIndex(keyed),
  };
  const repairs = [];
  for (const wallet of keyed) {
    const repair = await repairWallet(reader, wallet);
    if (repair.accounts.length || Object.keys(repair.records).length) {
      repairs.push(repair);
    }
  }
  return repairs;
};
