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
import {
  getTonNetworkReason,
  getTonRefusalReason,
  readTonExpiry,
  TON_TEST_ADDRESS_MESSAGE,
} from 'dok-wallet-blockchain-networks/helper/tonTxReview';
import {IS_SANDBOX} from 'dok-wallet-blockchain-networks/config/config';
import {
  broadcastStep,
  TOKEN_DECIMALS_CHANGED_MESSAGE,
  TOKEN_NOT_MOVED_MESSAGE,
} from 'dok-wallet-blockchain-networks/helper/sendErrors';
import {requireHistory} from 'dok-wallet-blockchain-networks/helper/requireHistory';
import {isAllZero} from 'dok-wallet-blockchain-networks/helper/zeroAddress';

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

const JETTON_WALLET_METHOD = 'get_wallet_data';
const parseJettonWallet = ({stack}) => ({
  balance: stack.readBigNumber(),
  owner: stack.readAddress(),
  token: stack.readAddress(),
});
const readJettonWallet = async (client, address) =>
  parseJettonWallet(await client.runMethod(address, JETTON_WALLET_METHOD));

// The same question, asked once more when the node did not answer. A contract
// without that method, and an address nobody used yet, do answer: with an exit
// code. Null: such an answer, or none the second time either.
const NODE_RETRY_DELAY_MS = 1000;
const askJettonWalletTwice = async (client, address, isRetry = false) => {
  try {
    return await client.runMethod(address, JETTON_WALLET_METHOD);
  } catch (e) {
    if (isRetry || /exit_code/.test(e?.message ?? '')) {
      return null;
    }
    await new Promise(resolve => setTimeout(resolve, NODE_RETRY_DELAY_MS));
    return askJettonWalletTwice(client, address, true);
  }
};

// A payment waits for this check. As long as the client waits for one answer:
// the proxy asks its next node only after 7 s, so a good answer can come late.
const RECEIVER_CHECK_MS = 30000;
const isJettonWallet = async (client, address) => {
  let timer;
  try {
    const answer = await Promise.race([
      askJettonWalletTwice(client, address),
      new Promise(resolve => {
        timer = setTimeout(() => resolve(null), RECEIVER_CHECK_MS);
      }),
    ]);
    return !!answer && !!parseJettonWallet(answer);
  } finally {
    clearTimeout(timer);
  }
};

// One TON address has several spellings (TEP-2, raw).
const isSameTonAddress = (first, second) => {
  try {
    return Address.parse(first).equals(Address.parse(second));
  } catch (e) {
    return false;
  }
};

// toncenter v3 writes a transaction hash in base64; the explorer and our own
// lookup by hash take hex.
const toHexHash = hash =>
  // eslint-disable-next-line no-undef
  hash ? Buffer.from(hash, 'base64').toString('hex') : undefined;

// The screens compare a row's address with the wallet's as text, and the phone
// writes the wallet's address in another form (UQ…) than the rows (EQ…).
const withOwnSpelling = (address, ownAddress) =>
  isSameTonAddress(address, ownAddress) ? ownAddress : address;

// The money went back to the sender. "aborted" does not say that: it is also
// set for the first payment to a new wallet, which stays there. `bounce` is
// the bounce phase of the transaction.
const isReturned = bounce => bounce?.type === 'ok';

const srcOf = item => item?.inMessage?.info?.src;
const nanoOf = info => info?.value?.coins ?? 0n;
// A request of a site can pay several at once: the row shows the first one
// and all the money that left.
const sumNano = amounts =>
  (amounts ?? [])
    .reduce((sum, amount) => sum + BigInt(amount ?? 0), 0n)
    .toString();

// The payments of `transactions` (all of one account) that came back. The
// bounce is written at the receiver; here it is a payment of its own, marked
// as bounced, from the same address and never of more money. It belongs to the
// latest message to that address before it that asked to come back. A request
// of a site can send several messages at once: its row shows all the money, so
// it is returned only when every one of them came back.
const findReturnedPayments = transactions => {
  const sent = transactions
    .filter(item => !srcOf(item))
    .flatMap(item =>
      (item?.outMessages?.values?.() ?? []).map(message => ({
        item,
        info: message?.info,
      })),
    )
    .filter(({info}) => info?.dest && info.bounce !== false);
  const cameBack = new Set();
  transactions
    .filter(item => item?.inMessage?.info?.bounced && srcOf(item))
    .sort((a, b) => (a.lt < b.lt ? -1 : 1))
    .forEach(back => {
      const [message] = sent
        .filter(
          candidate =>
            !cameBack.has(candidate) &&
            candidate.item.lt < back.lt &&
            isSameTonAddress(
              candidate.info.dest.toString(),
              srcOf(back).toString(),
            ) &&
            nanoOf(candidate.info) >= nanoOf(back.inMessage.info),
        )
        // The latest payment; in one payment the message closest in amount.
        .sort((a, b) =>
          a.item === b.item
            ? Number(nanoOf(a.info) - nanoOf(b.info))
            : a.item.lt < b.item.lt
            ? 1
            : -1,
        );
      if (message) {
        cameBack.add(message);
      }
    });
  return new Set(
    transactions.filter(item => {
      const messages = sent.filter(message => message.item === item);
      return (
        messages.length > 0 &&
        messages.length === item.outMessages.values().length &&
        messages.every(message => cameBack.has(message))
      );
    }),
  );
};

const getOwnJettonWallet = async (client, masterAddress, ownerAddress) => {
  const master = client.open(JettonMaster.create(masterAddress));
  const address = await master.getWalletAddress(ownerAddress);
  const {balance, owner, token} = await readJettonWallet(client, address);
  if (!owner.equals(ownerAddress) || !token.equals(masterAddress)) {
    throw Object.assign(new Error(JETTON_WALLET_MISMATCH_MESSAGE), {
      userTitle: 'Transaction not sent',
    });
  }
  return {address, balance};
};

const notSent = message =>
  Object.assign(new Error(message), {userTitle: 'Transaction not sent'});

// A wallet contract that turns a message down names its exit code in the
// node's answer ("… External message was not accepted … exitcode=35, …").
// Exit code 33 is a seqno already used: a node that answered late may have
// taken this very message, and the next node then sees its seqno used. With
// no readable exit code it may be the same, so only another exit code is a
// refusal.
const TON_NOT_ACCEPTED = /external message was not accepted/i;
const TON_SEQNO_USED_EXIT_CODE = 33;
const tonAnswerText = e =>
  `${e?.message ?? ''} ${JSON.stringify(e?.response?.data ?? '')}`;
const isTonContractRefusal = text => {
  const exitCode = /exitcode=(-?\d+)/i.exec(text)?.[1];
  return (
    exitCode !== undefined && Number(exitCode) !== TON_SEQNO_USED_EXIT_CODE
  );
};

// The node answers a message it will not take with an error ("Received
// error: …" or an HTTP error). No answer, a gateway error, a rate limit
// (the proxy passes a broadcast on to the next node after a timeout and
// relays its answer) or an answer the client could not read may still mean
// the message reached the network.
const TON_RATE_LIMITED = 429;
const isTonNodeRefusal = e => {
  const text = tonAnswerText(e);
  if (TON_NOT_ACCEPTED.test(text)) {
    return isTonContractRefusal(text);
  }
  const status = e?.response?.status;
  return (
    (typeof status === 'number' &&
      status < 502 &&
      status !== TON_RATE_LIMITED) ||
    /^Received error:/.test(e?.message ?? '')
  );
};
// The first payment of a wallet sets its contract up too. The library asks the
// network about that inside its own send; asked here, a lookup that fails is
// not taken for a payment that may be out.
const broadcastTransfer = async (client, {wallet, seqno, transfer, hash}) => {
  const isSetUp =
    seqno > 0 || (await client.isContractDeployed(wallet.address));
  const message = external({
    to: wallet.address,
    init: isSetUp ? undefined : wallet.init,
    body: transfer,
  });
  return broadcastStep(
    () => client.sendMessage(message),
    isTonNodeRefusal,
    hash,
  );
};

// TEP-2 address flags. Mainnet software refuses an address marked test-only.
// A bounceable address asks for the payment to come back when the receiving
// contract fails; a raw address carries no flags. Returns the parsed flags.
const readTonDestination = to => {
  const friendly = Address.isFriendly(to) ? Address.parseFriendly(to) : null;
  if (friendly?.isTestOnly && !IS_SANDBOX) {
    throw notSent(TON_TEST_ADDRESS_MESSAGE);
  }
  return friendly ?? {address: Address.parse(to), isBounceable: false};
};

// Bounce only to an active account whose address asks for it: a payment that
// bounces off an account that is not deployed yet comes back instead of
// funding it.
const shouldBounce = async (client, destination) =>
  destination.isBounceable &&
  (await client.getContractState(destination.address))?.state === 'active';

// The text a payment carries: the user's, or none. It is public.
const textOf = memo => (isValidStringWithValue(memo) ? memo : undefined);

// The part of a token payment that is passed on to the receiver.
const storeForwardPayload = memo => builder => {
  const text = textOf(memo);
  if (text === undefined) {
    builder.storeBit(0);
    return;
  }
  builder.storeBit(1).storeRef(
    beginCell()
      .storeUint(0, 32) // 0 opcode means we have a comment
      .storeStringTail(text)
      .endCell(),
  );
};

const getNormalizedExtMessageHash = (walletAddress, transferBody) => {
  const message = external({to: walletAddress, body: transferBody});
  return beginCell()
    .store(storeMessage({...message, init: null}, {forceRef: true}))
    .endCell()
    .hash()
    .toString('hex');
};

// The messages of a ton_sendMessage request, as the wallet sends them.
const buildSiteMessages = (request, bounces = []) =>
  request.messages.map((msg, index) =>
    internal({
      to: msg.address,
      value: BigInt(msg.amount),
      body: msg.payload ? Cell.fromBase64(msg.payload) : undefined,
      init: msg.stateInit
        ? loadStateInit(Cell.fromBase64(msg.stateInit).beginParse())
        : undefined,
      bounce: bounces[index] ?? false,
    }),
  );

// How the wallet contract sends a payment: the fee comes from the wallet, and
// a message it cannot send is left out. Without the second flag the contract
// would keep its seqno then, and the same signed payment could run later.
const SEND_MODE = SendMode.PAY_GAS_SEPARATELY + SendMode.IGNORE_ERRORS;

// The network's figure in nanotons for a payment, with a little room.
const sumTonFees = fees => {
  const {fwd_fee, in_fwd_fee, gas_fee, storage_fee} = fees.source_fees;
  return fwd_fee + in_fwd_fee + gas_fee + storage_fee + 15000;
};

// What the network takes for `transfer`, signed with the key above. The first
// payment of a wallet (`isFirst`) also sets its contract up, which costs more.
// Only then: with a contract of its own the network would price the payment
// against this data. The key in it changes no fee.
const estimateTransferFee = async (client, address, {transfer, isFirst}) => {
  const {init} = WalletContractV4.create({
    publicKey: ESTIMATE_SECRET_KEY.subarray(32),
    workchain: 0,
  });
  const fees = await client.estimateExternalMessageFee(address, {
    body: transfer,
    ignoreSignature: true,
    ...(isFirst && {initCode: init.code, initData: init.data}),
  });
  return sumTonFees(fees);
};

// Until when a site's payment is valid (unix seconds): as long as the site
// says, but no longer than this. Undefined keeps the library's 60 s.
const MAX_VALID_SECONDS = 300;
const getTransferTimeout = validUntil => {
  const expiry = readTonExpiry(validUntil);
  return expiry === undefined
    ? undefined
    : Math.min(expiry, Math.floor(Date.now() / 1000) + MAX_VALID_SECONDS);
};

// What a ton_sendMessage request costs, in nanotons: `problem` is 'balance'
// when the wallet does not have that much. The network prices every payment of
// the request, also those the balance is too low for. No keys here.
const readSiteCost = async (client, address, request) => {
  const {state, balance} = await client.getContractState(address);
  const amount = request.messages.reduce(
    (sum, message) => sum + BigInt(message.amount),
    0n,
  );
  const costOf = fee => ({
    feeUnits: fee === null ? null : String(fee),
    totalUnits: String(amount + BigInt(fee ?? 0)),
    balanceUnits: String(balance),
    // Without the fee the amount alone has to leave something for it.
    problem: amount + BigInt(fee ?? 1) > balance ? 'balance' : null,
  });
  if (costOf(null).problem) {
    return costOf(null);
  }
  const isFirst = state !== 'active';
  const seqno = isFirst
    ? 0
    : (await client.runMethod(address, 'seqno')).stack.readNumber();
  const transfer = WalletContractV4.create({
    publicKey: ESTIMATE_SECRET_KEY.subarray(32),
    workchain: 0,
  }).createTransfer({
    sendMode: SEND_MODE,
    secretKey: ESTIMATE_SECRET_KEY,
    seqno,
    messages: buildSiteMessages(request),
  });
  return costOf(
    await estimateTransferFee(client, address, {transfer, isFirst}),
  );
};

const SITE_BALANCE_MESSAGE =
  'The wallet does not have enough TON for this request and its network fee.';

const SITE_UNCHECKED_MESSAGE =
  'The request has several payments, and it could not be checked whether the wallet can pay all of them. Try again.';

const isZeroAddress = ({address}) => isAllZero(Address.parse(address).hash);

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
        return !isZeroAddress({address});
      } catch (e) {
        return false;
      }
    },
    isZeroAddress,
    isSameAddress: isSameTonAddress,
    // Whether the address is a token account (jetton wallet) of anybody and
    // any token: only such a contract answers get_wallet_data. Without an
    // answer in time, also to a second try, it counts as a wallet: this catches
    // a mistake, and a node that is down must not stop payments.
    isTokenAccount: async ({address}) => {
      try {
        return await isJettonWallet(tonClient(), Address.parse(address));
      } catch (e) {
        return false;
      }
    },
    // Which token each of the token accounts holds: {[account]: token}. An
    // account can claim any token, so it counts only when the token itself
    // names it as the account of its owner; the others are left out.
    readTokensOfAccounts: async ({accounts}) => {
      const tokens = {};
      await Promise.all(
        accounts.map(async account => {
          try {
            const address = Address.parse(account);
            const {owner, token} = await readJettonWallet(tonClient(), address);
            const own = await getOwnJettonWallet(tonClient(), token, owner);
            if (own.address.equals(address)) {
              tokens[account] = token.toString();
            }
          } catch (e) {
            console.warn('token of a TON account not available', e?.message);
          }
        }),
      );
      return tokens;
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
    // What a ton_sendMessage request costs (readSiteCost), null for one without
    // messages.
    estimateWalletConnectFee: async ({signTypeData, account}) => {
      const request = Array.isArray(signTypeData)
        ? signTypeData[0]
        : signTypeData;
      return request?.messages?.length
        ? readSiteCost(tonClient(), Address.parse(account), request)
        : null;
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
        // Before touching the network or seqno.
        const refusal = getTonRefusalReason(request);
        if (refusal) {
          throw notSent(refusal);
        }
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
        // The rules of our own payments: no test address, and money for a
        // contract that fails comes back when its address asks for that.
        const destinations = request.messages.map(msg =>
          readTonDestination(msg.address),
        );
        // Before the balance: when another payment of this wallet comes in
        // between, the network refuses this one, whose balance is not known.
        const walletContract = tonClient().open(wallet);
        const seqno = await walletContract.getSeqno();
        const [bounces, cost] = await Promise.all([
          Promise.all(
            destinations.map(destination =>
              shouldBounce(tonClient(), destination),
            ),
          ),
          readSiteCost(tonClient(), wallet.address, request).catch(
            () => undefined,
          ),
        ]);
        if (cost?.problem) {
          throw notSent(SITE_BALANCE_MESSAGE);
        }
        // No answer about the balance or the fee does not stop one payment. Of
        // several, the wallet contract would leave out those it cannot pay and
        // make the others (SEND_MODE).
        if (cost === undefined && request.messages.length > 1) {
          throw notSent(SITE_UNCHECKED_MESSAGE);
        }
        const messages = buildSiteMessages(request, bounces);
        const transfer = walletContract.createTransfer({
          sendMode: SEND_MODE,
          secretKey: keyPair.secretKey,
          seqno,
          messages,
          // undefined keeps the SDK default (now + 60s).
          timeout,
        });
        await broadcastTransfer(tonClient(), {
          wallet,
          seqno,
          transfer,
          hash: getNormalizedExtMessageHash(wallet.address, transfer),
        });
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
        const refusal = getTonNetworkReason(data);
        if (refusal) {
          throw new Error(refusal);
        }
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
        return balance.toString();
      } catch (e) {
        console.error('error in get balance from ton', e);
        throw e;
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
        // An exit code is an answer: the wallet never had this token, so its
        // account for it does not exist yet.
        if (
          /exit_code/.test(e?.message ?? '') ||
          e?.message === JETTON_WALLET_MISMATCH_MESSAGE
        ) {
          return '0';
        }
        console.error(`error getting token balance for ton ${e}`);
        throw e;
      }
    },
    getEstimateFee: async ({toAddress, amount, privateKey, memo}) => {
      try {
        readTonDestination(toAddress);
        // eslint-disable-next-line no-undef
        const keyPair = keyPairFromSeed(Buffer.from(privateKey, 'hex'));

        const wallet = WalletContractV4.create({
          publicKey: keyPair.publicKey,
          workchain: 0,
        });

        const walletContract = tonClient().open(wallet);
        const seqno = await walletContract.getSeqno();
        const transfer = walletContract.createTransfer({
          sendMode: SEND_MODE,
          secretKey: ESTIMATE_SECRET_KEY,
          seqno,
          messages: [
            internal({
              to: toAddress,
              value: BigInt(convertToSmallAmount(amount, 9)),
              body: textOf(memo),
              bounce: false,
            }),
          ],
        });
        const total = await estimateTransferFee(tonClient(), wallet.address, {
          transfer,
          isFirst: seqno === 0,
        });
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
        const toParseAddress = readTonDestination(toAddress).address;
        const jettonMaster = tonClient().open(
          JettonMaster.create(jettonWalletAddress),
        );
        const myJettonWalletAddr = await jettonMaster.getWalletAddress(
          wallet.address,
        );
        let seqno = await walletContract.getSeqno();
        const messageBody = beginCell()
          .storeUint(0x0f8a7ea5, 32) // opcode for jetton transfer
          .storeUint(0, 64) // query id
          .storeCoins(convertToSmallAmount(amount, decimals)) // jetton amount, amount * 10^9
          .storeAddress(toParseAddress)
          .storeAddress(wallet.address) // response destination
          .storeBit(0) // no custom payload
          .storeCoins(toNano('0.000000001')) // forward amount - if >0, will send notification message
          .store(storeForwardPayload(memo))
          .endCell();

        // Send it
        const transfer = walletContract.createTransfer({
          sendMode: SEND_MODE,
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
        const fee = await estimateTransferFee(tonClient(), wallet.address, {
          transfer,
          isFirst: seqno === 0,
        });
        const total = fee + 200000000;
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
          const returned = findReturnedPayments(transactions);
          return transactions?.map(item => {
            const txHash = item.hash()?.toString('hex');
            let date, to, from, amount;
            from = item?.inMessage?.info?.src?.toString();
            if (from) {
              date = new Date(item?.inMessage?.info?.createdAt * 1000);
              to = item?.inMessage?.info.dest?.toString();
              amount = item?.inMessage?.info?.value?.coins?.toString() || '0';
            } else {
              const messages = item.outMessages.values().map(({info}) => info);
              // A payment that never left the wallet has no message.
              date = new Date((messages[0]?.createdAt ?? item.now) * 1000);
              to = messages[0]?.dest?.toString();
              from = messages[0]?.src?.toString();
              amount = sumNano(messages.map(nanoOf));
            }
            const status = from && to ? 'SUCCESS' : 'FAILED';
            return {
              amount: amount,
              link: txHash,
              url: getExplorerTxUrl('ton', txHash),
              status:
                returned.has(item) || isReturned(item?.description?.bouncePhase)
                  ? 'RETURNED'
                  : status,
              date: date,
              from: withOwnSpelling(from, address),
              to: withOwnSpelling(to, address),
              totalCourse: '0$',
              transactionType: 'regular',
            };
          });
        }
        throw new Error('The history could not be read');
      } catch (e) {
        console.error('error getting transactions for tonchain', e);
        throw e;
      }
    },
    getTransaction: async ({txHash, address, contractAddress}) => {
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
        const executionFailed =
          item?.description?.compute_ph?.success === false ||
          item?.description?.action?.success === false ||
          // A payment that never left the wallet.
          (!item?.in_msg?.source && item?.out_msgs?.length === 0);
        const outcome = executionFailed ? 'FAILED' : 'SUCCESS';
        // A payment of ours that came back: the bounce is written at the
        // receiver, so our own list is asked for the money. The same for a
        // token payment the wallet's own token account did not take.
        const cameBack =
          !item?.in_msg?.source &&
          !executionFailed &&
          (await TonScan.hasReturned({transaction: item}));
        const status =
          cameBack || isReturned(item?.description?.bounce)
            ? 'RETURNED'
            : outcome;
        const blockNumber = item?.mc_block_seqno ?? null;
        // A token payment: this transaction moves only the TON for its fee, to
        // the wallet's own token account. The page keeps the amount and the
        // receiver it was opened with (helper/transactionDetails.js).
        if (contractAddress) {
          return {
            data: {isStatusOnly: true, link: txHash, status, blockNumber},
          };
        }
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
          const [outMsg] = item?.out_msgs ?? [];
          date = new Date(item?.now * 1000);
          to = outMsg?.destination
            ? Address.parse(outMsg?.destination).toString()
            : undefined;
          from = outMsg?.source
            ? Address.parse(outMsg?.source).toString()
            : undefined;
          amount = sumNano(item?.out_msgs?.map(({value}) => value));
        }
        const txHashHex = toHexHash(item?.hash) ?? txHash;

        return {
          data: {
            amount: amount || '0',
            // The input identifier, so the details screen's
            // `data?.link === txHash` check matches.
            link: txHash,
            url: getExplorerTxUrl('ton', txHashHex),
            status,
            date: date,
            from: withOwnSpelling(from, address),
            to: withOwnSpelling(to, address),
            totalCourse: '0$',
            blockNumber,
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
        const data = requireHistory(res?.data);
        return data.map(transaction => {
          const txHash = toHexHash(transaction?.transaction_hash);
          // `source` is who paid, `source_wallet` only their token account.
          const source = transaction?.source ?? transaction?.source_wallet;
          return {
            amount: transaction?.amount,
            link: txHash,
            url: getExplorerTxUrl('ton', txHash),
            status: transaction?.transaction_aborted ? 'FAILED' : 'SUCCESS',
            date: new Date(transaction?.transaction_now * 1000), //new Date(transaction.raw_data.timestamp),
            from: source
              ? withOwnSpelling(Address.parse(source).toString(), address)
              : undefined,
            to: transaction?.destination
              ? withOwnSpelling(
                  Address.parse(transaction.destination).toString(),
                  address,
                )
              : undefined,
            totalCourse: '0$',
          };
        });
      } catch (e) {
        console.error(`error getting getTokenTransactions for ton ${e}`);
        throw e;
      }
    },
    send: async ({to, amount, privateKey, memo, isMax, transactionFee}) => {
      try {
        const destination = readTonDestination(to);
        // eslint-disable-next-line no-undef
        const keyPair = keyPairFromSeed(Buffer.from(privateKey, 'hex'));

        const wallet = WalletContractV4.create({
          publicKey: keyPair.publicKey,
          workchain: 0,
        });
        // `isMax` also marks a typed amount that was lowered to leave the fee,
        // so the balance decides whether everything may go.
        let sendsAll = false;
        if (isMax) {
          const balance = await tonClient().getBalance(wallet.address);
          const fee = BigInt(convertToSmallAmount(transactionFee, 9));
          const shown = BigInt(convertToSmallAmount(amount, 9)) + fee;
          // A balance that dropped since the screen read it would send less
          // than the user confirmed.
          if (balance < shown) {
            throw notSent(
              'Your balance changed. Check the amount and try again.',
            );
          }
          // Everything goes only while the balance is still what was shown.
          // Once more has arrived, the exact amount goes and the rest stays.
          // Less than one more fee is not enough to be sure of paying a fee
          // that went up, so the payment still takes the whole balance then.
          sendsAll = balance - shown < fee;
        }
        const bounce = await shouldBounce(tonClient(), destination);
        const walletContract = tonClient().open(wallet);
        const seqno = await walletContract.getSeqno();

        const transfer = walletContract.createTransfer({
          sendMode: sendsAll ? SendMode.CARRY_ALL_REMAINING_BALANCE : SEND_MODE,
          secretKey: keyPair.secretKey,
          seqno,
          messages: [
            internal({
              to: to,
              value: BigInt(convertToSmallAmount(amount, 9)),
              body: textOf(memo),
              bounce,
            }),
          ],
        });

        const hash = getNormalizedExtMessageHash(wallet.address, transfer);
        await broadcastTransfer(tonClient(), {wallet, seqno, transfer, hash});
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
        const toParseAddress = readTonDestination(to).address;
        const [{address: myJettonWalletAddr}, networkDecimals] =
          await Promise.all([
            getOwnJettonWallet(
              tonClient(),
              Address.parse(contractAddress),
              wallet.address,
            ),
            TonScan.getTokenDecimals({contractAddress}),
          ]);
        // The amount is scaled by the decimals the wallet shows the token
        // with. Only the index knows the real ones: without its answer the
        // payment goes on.
        if (networkDecimals !== null && networkDecimals !== Number(decimal)) {
          throw notSent(TOKEN_DECIMALS_CHANGED_MESSAGE);
        }
        let seqno = await walletContract.getSeqno();
        const messageBody = beginCell()
          .storeUint(0x0f8a7ea5, 32) // opcode for jetton transfer
          .storeUint(0, 64) // query id
          .storeCoins(convertToSmallAmount(amount, decimal)) // jetton amount, amount * 10^9
          .storeAddress(toParseAddress)
          .storeAddress(wallet.address) // response destination
          .storeBit(0) // no custom payload
          .storeCoins(toNano('0.000000001')) // forward amount - if >0, will send notification message
          .store(storeForwardPayload(memo))
          .endCell();

        // Send it
        const transfer = walletContract.createTransfer({
          sendMode: SEND_MODE,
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
        await broadcastTransfer(tonClient(), {wallet, seqno, transfer, hash});
        return {hash, seqno, walletContract, isToken: true};
      } catch (e) {
        console.error('Error in send ton transaction', e);
        throw e;
      }
    },
    // `transaction.seqno` is the seqno the send was signed with (0 for the
    // first send of a new wallet). The wallet keeps it until the network has
    // processed the transfer, then moves to the next one, also when the money
    // could not be sent. Whether it was is what the index says; without its
    // answer the payment stays pending.
    waitForConfirmation: async ({transaction}) => {
      if (
        typeof transaction?.seqno !== 'number' ||
        !transaction?.walletContract
      ) {
        console.error('No transaction id found for ton');
        return null;
      }
      return new Promise(resolve => {
        let numberOfRetries = 0;
        let timer = setInterval(async () => {
          try {
            numberOfRetries += 1;
            const currentSeqno = await transaction?.walletContract?.getSeqno();

            if (currentSeqno > transaction?.seqno) {
              const outcome = transaction.hash
                ? await TonScan.getPaymentOutcome({
                    msgHash: transaction.hash,
                    isToken: !!transaction.isToken,
                  }).catch(() => null)
                : 'sent';
              if (outcome || numberOfRetries >= 5) {
                clearInterval(timer);
                resolve(
                  outcome === 'refused'
                    ? {status: 'failed', message: TOKEN_NOT_MOVED_MESSAGE}
                    : outcome === 'failed'
                    ? {status: 'failed'}
                    : outcome
                    ? true
                    : 'pending',
                );
              }
            } else if (numberOfRetries >= 5) {
              // At least: a slow answer can come back after the next check
              // has already counted itself.
              clearInterval(timer);
              resolve('pending');
            }
          } catch (e) {
            // The payment is out: one lost answer is asked for again.
            console.error('Error in get tranaction', e);
            if (numberOfRetries >= 5) {
              clearInterval(timer);
              resolve('pending');
            }
          }
        }, 10000);
      });
    },
  };
};
