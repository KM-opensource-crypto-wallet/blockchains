/**
 * Stellar WalletConnect transaction review (stellar_signXDR,
 * stellar_signAndSubmitXDR).
 *
 *   npx jest dok-wallet-blockchain-networks/helper/stellarTxReview.test.js
 */
import {Buffer} from 'buffer';
import {
  Account,
  Address,
  Asset,
  Claimant,
  getLiquidityPoolId,
  Keypair,
  LiquidityPoolAsset,
  LiquidityPoolFeeV18,
  Memo,
  nativeToScVal,
  Networks,
  Operation,
  StrKey,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import {
  getStellarTakeoverReason,
  reviewStellarTransaction,
} from 'dok-wallet-blockchain-networks/helper/stellarTxReview';

const wallet = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 7));
const other = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 8)).publicKey();

const buildWith = ({fee = '100', memo} = {}, ...operations) => {
  const builder = new TransactionBuilder(new Account(wallet.publicKey(), '1'), {
    fee,
    networkPassphrase: Networks.TESTNET,
    ...(memo ? {memo} : {}),
  });
  operations.forEach(op => builder.addOperation(op));
  return builder.setTimeout(0).build();
};
const build = (...operations) => buildWith({}, ...operations);
const xdrOf = (...operations) => build(...operations).toXDR();
const row = (r, label) => r.rows.find(x => x.label === label)?.value;

const BALANCE_ID = `00000000${'ab'.repeat(32)}`;
const BEFORE_2027 = Date.UTC(2026, 11, 1);

// Every operation the wallet signs says what it does.
describe('operations with a row of their own', () => {
  const asset = new Asset('USD', wallet.publicKey());
  const own = r =>
    r.rows.filter(
      item =>
        !['Operations', 'Network fee (max)', 'Valid until'].includes(
          item.label,
        ),
    );
  it.each([
    [
      'allowTrust',
      Operation.allowTrust({trustor: other, assetCode: 'USD', authorize: 0}),
      other,
      'none',
    ],
    [
      'allowTrust (authorize)',
      Operation.allowTrust({trustor: other, assetCode: 'USD', authorize: 1}),
      `${other} may hold your USD`,
      'none',
    ],
    [
      'allowTrust (open offers only)',
      Operation.allowTrust({trustor: other, assetCode: 'USD', authorize: 2}),
      `${other} may only keep the open offers for your USD`,
      'none',
    ],
    [
      'revokeOfferSponsorship',
      Operation.revokeOfferSponsorship({seller: other, offerId: '42'}),
      `an offer #42 (${other})`,
      'none',
    ],
    [
      'revokeDataSponsorship',
      Operation.revokeDataSponsorship({account: other, name: 'config'}),
      `a data entry config (${other})`,
      'none',
    ],
    [
      'revokeTrustlineSponsorship',
      Operation.revokeTrustlineSponsorship({account: other, asset}),
      `a trust line USD (issuer ${wallet.publicKey()}) (${other})`,
      'none',
    ],
    [
      'revokeSignerSponsorship',
      Operation.revokeSignerSponsorship({
        account: other,
        signer: {ed25519PublicKey: wallet.publicKey()},
      }),
      `a signer ${wallet.publicKey()} (${other})`,
      'none',
    ],
    [
      'setTrustLineFlags',
      Operation.setTrustLineFlags({
        trustor: other,
        asset,
        flags: {authorized: false},
      }),
      'may not hold or send it',
      'none',
    ],
    [
      'manageData',
      Operation.manageData({name: 'key', value: 'hello'}),
      'key = hello',
      'none',
    ],
    [
      'manageData (bytes)',
      Operation.manageData({name: 'key', value: Buffer.from([1, 255])}),
      'key = 0x01ff',
      'none',
    ],
    [
      'manageData (removal)',
      Operation.manageData({name: 'key', value: null}),
      'key',
      'none',
    ],
    ['bumpSequence', Operation.bumpSequence({bumpTo: '99'}), '99', 'warn'],
    [
      'bumpSequence (to the end)',
      Operation.bumpSequence({bumpTo: '9223372036854775807'}),
      '9223372036854775807',
      'danger',
    ],
    [
      'setOptions (home domain)',
      Operation.setOptions({homeDomain: 'example.com'}),
      'example.com',
      'none',
    ],
    [
      'setOptions (flags)',
      Operation.setOptions({setFlags: 5}),
      'can never change again',
      'warn',
    ],
    [
      'revokeAccountSponsorship',
      Operation.revokeAccountSponsorship({account: other}),
      other,
      'none',
    ],
    [
      'revokeClaimableBalanceSponsorship',
      Operation.revokeClaimableBalanceSponsorship({balanceId: BALANCE_ID}),
      BALANCE_ID,
      'none',
    ],
    [
      'extendFootprintTtl',
      Operation.extendFootprintTtl({extendTo: 100}),
      '100',
      'none',
    ],
    [
      'restoreFootprint',
      Operation.restoreFootprint({}),
      'Restores archived',
      'none',
    ],
    [
      'endSponsoringFutureReserves',
      Operation.endSponsoringFutureReserves({}),
      'Ends here',
      'none',
    ],
    [
      'accountMerge',
      Operation.accountMerge({destination: other}),
      `everything in the account to ${other}`,
      'danger',
    ],
  ])('%s', (_, operation, text, level) => {
    const r = reviewStellarTransaction(xdrOf(operation), wallet.publicKey());
    expect(
      own(r)
        .map(item => item.value)
        .join(' '),
    ).toContain(text);
    expect(own(r).some(item => item.label === 'Acts for')).toBe(false);
    expect(r.level).toBe(level);
    expect(r.blocked).toBe(false);
  });

  it('names the other account an operation acts for', () => {
    const payment = Operation.payment({
      destination: wallet.publicKey(),
      asset: Asset.native(),
      amount: '1',
      source: other,
    });
    const r = reviewStellarTransaction(xdrOf(payment), wallet.publicKey());
    expect(row(r, 'Acts for')).toBe(other);
    expect(r.level).toBe('warn');
  });

  it('shows but does not warn about the second account of a sign-in challenge', () => {
    const r = reviewStellarTransaction(
      xdrOf(
        Operation.manageData({name: 'example.com auth', value: 'abc'}),
        Operation.manageData({
          name: 'web_auth_domain',
          value: 'example.com',
          source: other,
        }),
      ),
      wallet.publicKey(),
    );
    expect(row(r, 'Acts for')).toBe(other);
    expect(r.level).toBe('none');
  });
});

// Soroban: what the call does, and what the signature allows on top of it.
describe('contract calls', () => {
  const CONTRACT = StrKey.encodeContract(Buffer.alloc(32, 1));
  const TOKEN = StrKey.encodeContract(Buffer.alloc(32, 2));
  const argsOf = (contract, name, ...values) =>
    new xdr.InvokeContractArgs({
      contractAddress: new Address(contract).toScAddress(),
      functionName: name,
      args: values,
    });
  const allow = (args, ...subInvocations) =>
    new xdr.SorobanAuthorizedInvocation({
      function:
        xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          args,
        ),
      subInvocations,
    });
  const review = (func, ...invocations) =>
    reviewStellarTransaction(
      xdrOf(
        Operation.invokeHostFunction({
          func,
          auth: invocations.map(
            rootInvocation =>
              new xdr.SorobanAuthorizationEntry({
                credentials:
                  xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
                rootInvocation,
              }),
          ),
        }),
      ),
      wallet.publicKey(),
    );
  const swap = argsOf(
    CONTRACT,
    'swap',
    new Address(wallet.publicKey()).toScVal(),
    nativeToScVal(25000000n, {type: 'i128'}),
    xdr.ScVal.scvBytes(Buffer.from('beef', 'hex')),
    nativeToScVal({amount: 7n, path: ['a', 'b']}),
  );
  const invoke = args => xdr.HostFunction.hostFunctionTypeInvokeContract(args);

  it('shows the contract, the function and its values', () => {
    const r = review(invoke(swap), allow(swap));
    expect(row(r, 'Contract')).toBe(CONTRACT);
    expect(row(r, 'Function')).toBe('swap');
    expect(row(r, 'Value 1')).toBe(wallet.publicKey());
    expect(row(r, 'Value 2')).toBe('25000000');
    expect(row(r, 'Value 3')).toBe('0xbeef');
    expect(row(r, 'Value 4')).toBe('{amount: 7, path: [a, b]}');
    expect(row(r, 'Also allows')).toBeUndefined();
    expect(r.level).toBe('danger');
  });

  it('shows every other call the signature allows', () => {
    const pay = argsOf(
      TOKEN,
      'transfer',
      new Address(wallet.publicKey()).toScVal(),
      new Address(other).toScVal(),
      nativeToScVal(990000000n, {type: 'i128'}),
    );
    const r = review(invoke(swap), allow(swap, allow(pay)));
    expect(row(r, 'Also allows')).toBe(
      `transfer(${wallet.publicKey()}, ${other}, 990000000) of ${TOKEN}`,
    );
    const many = review(
      invoke(swap),
      allow(swap, ...Array.from({length: 23}, () => allow(pay))),
    );
    expect(many.rows.filter(x => x.label === 'Also allows')).toHaveLength(21);
    expect(many.rows.map(x => x.value)).toContain('3 more calls');
    expect(many.reasons.join(' ')).toMatch(/only 20 of them are shown/);
    // One that moves tokens is never among those left out.
    const checks = Array.from({length: 23}, (_, index) =>
      allow(argsOf(CONTRACT, `check_${index}`)),
    );
    const hidden = review(invoke(swap), allow(swap, ...checks, allow(pay)));
    expect(row(hidden, 'Also allows')).toMatch(/^transfer\(/);
  });

  it('says so when it puts a contract on the network', () => {
    const r = review(
      xdr.HostFunction.hostFunctionTypeUploadContractWasm(Buffer.from([1])),
    );
    expect(row(r, 'Contract')).toMatch(/new contract/);
    expect(r.level).toBe('danger');
  });
});

describe('reviewStellarTransaction', () => {
  it('shows a payment without a warning', () => {
    const r = reviewStellarTransaction(
      xdrOf(
        Operation.payment({
          destination: other,
          asset: Asset.native(),
          amount: '1.5',
        }),
      ),
    );
    expect(r.level).toBe('none');
    expect(row(r, 'Sends')).toBe(`1.5000000 XLM to ${other}`);
  });

  it.each([
    ['adds a signer', {signer: {ed25519PublicKey: other, weight: 1}}],
    ['sets the master weight', {masterWeight: 0}],
    ['changes a threshold', {highThreshold: 10}],
  ])('blocks setOptions that %s', (_l, options) => {
    const xdr = xdrOf(Operation.setOptions(options));
    const r = reviewStellarTransaction(xdr);
    expect(r.blocked).toBe(true);
    expect(r.level).toBe('danger');
    expect(
      getStellarTakeoverReason(
        TransactionBuilder.fromXDR(xdr, Networks.TESTNET),
      ),
    ).toMatch(/who can sign/);
  });

  it('leaves setOptions that only sets a home domain alone', () => {
    const r = reviewStellarTransaction(
      xdrOf(Operation.setOptions({homeDomain: 'example.com'})),
    );
    expect(r.blocked).toBe(false);
    expect(r.level).toBe('none');
  });

  it('marks removing a signer as danger but does not refuse it', () => {
    const transaction = build(
      Operation.setOptions({signer: {ed25519PublicKey: other, weight: 0}}),
    );
    const r = reviewStellarTransaction(transaction.toXDR());
    expect(r.level).toBe('danger');
    expect(r.blocked).toBe(false);
    expect(r.reasons.join(' ')).toMatch(/removes a signer/);
    // The signer's refusal stays limited to adding signers or changing
    // weights and thresholds.
    expect(getStellarTakeoverReason(transaction)).toBeNull();
  });

  it('marks an account merge as danger without blocking it', () => {
    const r = reviewStellarTransaction(
      xdrOf(Operation.accountMerge({destination: other})),
    );
    expect(r.level).toBe('danger');
    expect(r.blocked).toBe(false);
    expect(r.reasons.join(' ')).toMatch(other);
  });

  it('leaves DEX and trustline operations without a warning', () => {
    const r = reviewStellarTransaction(
      xdrOf(
        Operation.changeTrust({asset: new Asset('USDC', other)}),
        Operation.manageSellOffer({
          selling: Asset.native(),
          buying: new Asset('USDC', other),
          amount: '1',
          price: '1',
        }),
      ),
    );
    expect(r.level).toBe('none');
    expect(row(r, 'Operations')).toBe('changeTrust, manageSellOffer');
  });

  it('flags unreadable XDR as danger', () => {
    expect(reviewStellarTransaction('not-xdr').level).toBe('danger');
  });
});

describe('how long a transaction can be sent', () => {
  const op = Operation.bumpSequence({bumpTo: '5'});
  const until = r => r.rows.find(x => x.label === 'Valid until');
  const timed = maxTime => {
    const builder = new TransactionBuilder(
      new Account(wallet.publicKey(), '1'),
      {
        fee: '100',
        networkPassphrase: Networks.TESTNET,
        timebounds: {minTime: 0, maxTime},
      },
    );
    return builder.addOperation(op).build();
  };

  it('is shown under Show more', () => {
    expect(until(reviewStellarTransaction(xdrOf(op)))).toEqual({
      label: 'Valid until',
      value: 'No end time',
      isDetail: true,
    });
    expect(
      until(reviewStellarTransaction(timed(1798761600).toXDR())).value,
    ).toBe('2027-01-01 00:00 UTC');
  });

  it('is read from the transaction inside a fee bump', () => {
    const inner = timed(1798761600);
    inner.sign(wallet);
    const bump = TransactionBuilder.buildFeeBumpTransaction(
      wallet,
      '200',
      inner,
      Networks.TESTNET,
    );
    expect(until(reviewStellarTransaction(bump.toXDR()))?.value).toBe(
      '2027-01-01 00:00 UTC',
    );
  });
});

describe('reviewStellarTransaction amounts and fee', () => {
  const USDC = new Asset('USDC', other);
  const payment = Operation.payment({
    destination: other,
    asset: Asset.native(),
    amount: '1',
  });

  const claimable = (...claimants) =>
    Operation.createClaimableBalance({
      asset: Asset.native(),
      amount: '250.5',
      claimants,
    });

  it('shows the amount, the claimants and the reserve of a claimable balance', () => {
    const r = reviewStellarTransaction(xdrOf(claimable(new Claimant(other))));
    expect(row(r, 'Sends (to be claimed)')).toBe(
      `250.5000000 XLM, claimable by ${other} (any time)`,
    );
    expect(row(r, 'Reserve locked')).toBe('0.5 XLM');
    expect(r.level).toBe('warn');
    expect(r.reasons.join(' ')).toMatch(/0\.5 XLM .* reserve/);
  });

  it('says when each claimant may claim', () => {
    const {
      predicateAnd,
      predicateBeforeAbsoluteTime,
      predicateNot,
      predicateOr,
    } = Claimant;
    const within = Claimant.predicateBeforeRelativeTime('86400');
    const r = reviewStellarTransaction(
      xdrOf(
        claimable(
          new Claimant(other, predicateBeforeAbsoluteTime('1798761600')),
          new Claimant(
            wallet.publicKey(),
            predicateOr(
              predicateNot(within),
              predicateAnd(within, Claimant.predicateUnconditional()),
            ),
          ),
        ),
      ),
      undefined,
      BEFORE_2027,
    );
    expect(row(r, 'Sends (to be claimed)')).toBe(
      `250.5000000 XLM, claimable by ${other} (before 2027-01-01 00:00 UTC), ${wallet.publicKey()} (1 day after sending or (within 1 day of sending and any time))`,
    );
    expect(row(r, 'Reserve locked')).toBe('1 XLM');
    expect(r.level).toBe('warn');
  });

  it('needs an acknowledgement when a claimant can never claim', () => {
    const never = Claimant.predicateNot(Claimant.predicateUnconditional());
    const r = reviewStellarTransaction(
      xdrOf(claimable(new Claimant(other, never))),
    );
    expect(row(r, 'Sends (to be claimed)')).toMatch(/\(never\)$/);
    expect(r.level).toBe('danger');
    expect(r.reasons.join(' ')).toMatch(/can never claim/);
  });

  it('needs an acknowledgement when two time rules leave no time to claim', () => {
    const {
      predicateAnd,
      predicateBeforeAbsoluteTime,
      predicateBeforeRelativeTime,
      predicateNot,
      predicateOr,
    } = Claimant;
    const review = predicate =>
      reviewStellarTransaction(
        xdrOf(claimable(new Claimant(other, predicate))),
        undefined,
        BEFORE_2027,
      );
    // Within 1 minute, and also not within 2 minutes.
    const relative = review(
      predicateAnd(
        predicateBeforeRelativeTime('60'),
        predicateNot(predicateBeforeRelativeTime('120')),
      ),
    );
    expect(relative.level).toBe('danger');
    expect(relative.reasons.join(' ')).toMatch(/can never claim/);
    // Before 1 Jan 2027, and also after 2 Jan 2027.
    const absolute = review(
      predicateAnd(
        predicateBeforeAbsoluteTime('1798761600'),
        predicateNot(predicateBeforeAbsoluteTime('1798848000')),
      ),
    );
    expect(absolute.reasons.join(' ')).toMatch(/can never claim/);
    // Between 1 and 2 minutes after sending, or the same turned around: a
    // time is left.
    const window = predicateAnd(
      predicateNot(predicateBeforeRelativeTime('60')),
      predicateBeforeRelativeTime('120'),
    );
    for (const predicate of [
      window,
      predicateOr(window, predicateNot(window)),
    ]) {
      const r = review(predicate);
      expect(r.level).toBe('warn');
      expect(r.reasons.join(' ')).not.toMatch(/can never claim/);
    }
  });

  it('counts only the reserve the wallet pays', () => {
    const r = reviewStellarTransaction(
      xdrOf(
        Operation.createClaimableBalance({
          asset: Asset.native(),
          amount: '1',
          claimants: [new Claimant(wallet.publicKey())],
          source: other,
        }),
      ),
      wallet.publicKey(),
    );
    expect(row(r, 'Acts for')).toBe(other);
    expect(row(r, 'Reserve locked')).toBeUndefined();
    expect(r.reasons.join(' ')).not.toMatch(/in your account/);
  });

  it('needs an acknowledgement when the claim time has already passed', () => {
    const past = Claimant.predicateBeforeAbsoluteTime('1798761600');
    const r = reviewStellarTransaction(
      xdrOf(claimable(new Claimant(other, past))),
      undefined,
      Date.UTC(2027, 0, 2),
    );
    expect(r.level).toBe('danger');
    expect(r.reasons.join(' ')).toMatch(/can never claim/);
  });

  it('counts the reserve of the trust lines, offers, data entries and pool shares it creates', () => {
    const pool = new LiquidityPoolAsset(
      Asset.native(),
      USDC,
      LiquidityPoolFeeV18,
    );
    const offer = {selling: Asset.native(), buying: USDC, price: '1'};
    const r = reviewStellarTransaction(
      xdrOf(
        Operation.changeTrust({asset: USDC}),
        Operation.changeTrust({asset: pool}),
        Operation.manageData({name: 'key', value: 'hello'}),
        Operation.manageSellOffer({...offer, amount: '1'}),
        Operation.manageBuyOffer({...offer, buyAmount: '1'}),
        Operation.createPassiveSellOffer({...offer, amount: '1'}),
        // Removing or changing an entry locks nothing new.
        Operation.changeTrust({asset: USDC, limit: '0'}),
        Operation.manageData({name: 'old', value: null}),
        Operation.manageSellOffer({...offer, amount: '2', offerId: '77'}),
      ),
      wallet.publicKey(),
    );
    expect(row(r, 'Reserve locked')).toBe('up to 3.5 XLM');
    expect(r.level).toBe('warn');
    expect(r.reasons.join(' ')).toMatch(/up to 3\.5 XLM .* reserve/);
  });

  it('needs an acknowledgement when new entries lock more than 5 XLM', () => {
    const lines = [20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30].map(seed =>
      Operation.changeTrust({
        asset: new Asset(
          'USD',
          Keypair.fromRawEd25519Seed(Buffer.alloc(32, seed)).publicKey(),
        ),
      }),
    );
    const r = reviewStellarTransaction(xdrOf(...lines), wallet.publicKey());
    expect(row(r, 'Reserve locked')).toBe('up to 5.5 XLM');
    expect(r.level).toBe('danger');
  });

  it('needs an acknowledgement when more than 5 XLM of reserve is locked', () => {
    const claimants = [10, 11, 12, 13, 14, 15].map(
      seed =>
        new Claimant(
          Keypair.fromRawEd25519Seed(Buffer.alloc(32, seed)).publicKey(),
        ),
    );
    const r = reviewStellarTransaction(
      xdrOf(claimable(...claimants), claimable(...claimants)),
    );
    expect(row(r, 'Reserve locked')).toBe('6 XLM');
    expect(r.level).toBe('danger');
  });

  // Anyone can issue an asset called USDC: the issuer tells them apart.
  it('names the issuer of an asset', () => {
    const r = reviewStellarTransaction(
      xdrOf(Operation.payment({destination: other, asset: USDC, amount: '5'})),
    );
    expect(row(r, 'Sends')).toBe(
      `5.0000000 USDC (issuer ${other}) to ${other}`,
    );
  });

  it('shows what a swap gives back', () => {
    const own = wallet.publicKey();
    const send = destination =>
      reviewStellarTransaction(
        xdrOf(
          Operation.pathPaymentStrictSend({
            sendAsset: Asset.native(),
            sendAmount: '50000',
            destination,
            destAsset: USDC,
            destMin: '0.0000001',
          }),
        ),
      );
    expect(row(send(own), 'Sends')).toBe(`50000.0000000 XLM to ${own}`);
    expect(row(send(own), 'You get at least')).toBe(
      `0.0000001 USDC (issuer ${other})`,
    );
    expect(row(send(other), 'You get at least')).toBeUndefined();
    expect(row(send(other), 'Receiver gets at least')).toBe(
      `0.0000001 USDC (issuer ${other})`,
    );
    const receive = reviewStellarTransaction(
      xdrOf(
        Operation.pathPaymentStrictReceive({
          sendAsset: Asset.native(),
          sendMax: '50000',
          destination: own,
          destAsset: USDC,
          destAmount: '3',
        }),
      ),
    );
    expect(row(receive, 'Sends up to')).toBe(`50000.0000000 XLM to ${own}`);
    expect(row(receive, 'You get')).toBe(`3.0000000 USDC (issuer ${other})`);
  });

  it('shows what offers sell and buy', () => {
    const r = reviewStellarTransaction(
      xdrOf(
        Operation.manageSellOffer({
          selling: Asset.native(),
          buying: USDC,
          amount: '10',
          price: '0.5',
        }),
      ),
    );
    expect(row(r, 'Offer')).toBe(
      `sells 10.0000000 XLM for USDC (issuer ${other}) at 0.5 each`,
    );
    const buy = reviewStellarTransaction(
      xdrOf(
        Operation.manageBuyOffer({
          selling: Asset.native(),
          buying: USDC,
          buyAmount: '4',
          price: '2',
        }),
      ),
    );
    expect(row(buy, 'Offer')).toBe(
      `buys 4.0000000 USDC (issuer ${other}) with XLM at 2 each`,
    );
    const removed = reviewStellarTransaction(
      xdrOf(
        Operation.manageSellOffer({
          selling: Asset.native(),
          buying: USDC,
          amount: '0',
          price: '1',
          offerId: '77',
        }),
      ),
    );
    expect(row(removed, 'Offer')).toBe('removes offer 77');
  });

  it('shows a trust line limit', () => {
    const r = reviewStellarTransaction(
      xdrOf(Operation.changeTrust({asset: USDC, limit: '1000'})),
    );
    expect(row(r, 'Trust line')).toBe(
      `USDC (issuer ${other}), limit 1000.0000000`,
    );
    expect(r.level).toBe('none');
  });

  describe('liquidity pools', () => {
    const pool = new LiquidityPoolAsset(
      Asset.native(),
      USDC,
      LiquidityPoolFeeV18,
    );
    const liquidityPoolId = getLiquidityPoolId(
      'constant_product',
      pool.getLiquidityPoolParameters(),
    ).toString('hex');
    const shortPool = `${liquidityPoolId.slice(0, 8)}…${liquidityPoolId.slice(
      -8,
    )}`;
    const deposit = Operation.liquidityPoolDeposit({
      liquidityPoolId,
      maxAmountA: '5000',
      maxAmountB: '1',
      minPrice: '0.5',
      maxPrice: '8000',
    });
    const withdraw = Operation.liquidityPoolWithdraw({
      liquidityPoolId,
      amount: '70',
      minAmountA: '4000',
      minAmountB: '0',
    });
    const UNNAMED = /cannot tell which two coins/;

    it('names both coins when the request has the trust line of the pool', () => {
      const r = reviewStellarTransaction(
        xdrOf(Operation.changeTrust({asset: pool, limit: '100'}), deposit),
      );
      expect(row(r, 'Trust line')).toBe(
        `Pool shares of XLM and USDC (issuer ${other}), limit 100.0000000`,
      );
      expect(row(r, 'Deposits into pool')).toBe(
        `up to 5000.0000000 XLM and 1.0000000 USDC (issuer ${other}) (pool ${shortPool})`,
      );
      expect(row(r, 'At a price between')).toBe(
        `0.5 and 8000 XLM for 1 USDC (issuer ${other})`,
      );
      expect(r.level).toBe('none');
    });

    it('names them for a withdrawal that also closes the trust line', () => {
      const r = reviewStellarTransaction(
        xdrOf(withdraw, Operation.changeTrust({asset: pool, limit: '0'})),
      );
      expect(row(r, 'Withdraws from pool')).toBe(
        `70.0000000 pool shares (pool ${shortPool})`,
      );
      expect(row(r, 'Pays out at least')).toBe(
        `4000.0000000 XLM and 0.0000000 USDC (issuer ${other})`,
      );
      expect(r.level).toBe('none');
    });

    it.each([
      ['a deposit', deposit, 'Deposits into pool', 'up to 5000.0000000 and 1'],
      ['a withdrawal', withdraw, 'Pays out at least', '4000.0000000 and 0.0'],
    ])('needs the tick for %s without the coins', (_name, op, label, text) => {
      // The trust line of another pool, or of one coin, does not name them.
      const otherPool = new LiquidityPoolAsset(
        USDC,
        new Asset('ZZZ', other),
        LiquidityPoolFeeV18,
      );
      [
        [op],
        [Operation.changeTrust({asset: otherPool}), op],
        [Operation.changeTrust({asset: USDC}), op],
      ].forEach(operations => {
        const r = reviewStellarTransaction(xdrOf(...operations));
        expect(row(r, label)).toContain(text);
        expect(r.level).toBe('danger');
        expect(r.blocked).toBe(false);
        expect(r.reasons.join(' ')).toMatch(UNNAMED);
      });
    });
  });

  it('warns when the account sponsors another account’s reserves', () => {
    const r = reviewStellarTransaction(
      xdrOf(Operation.beginSponsoringFutureReserves({sponsoredId: other})),
    );
    expect(r.level).toBe('warn');
    expect(row(r, 'Pays reserves for')).toBe(other);
  });

  it('always shows the most the network fee can be', () => {
    const r = reviewStellarTransaction(xdrOf(payment));
    expect(row(r, 'Network fee (max)')).toBe('0.00001 XLM');
    expect(r.level).toBe('none');
  });

  it('warns about a high fee and needs an acknowledgement for a very high one', () => {
    const high = reviewStellarTransaction(
      buildWith({fee: '50000000'}, payment).toXDR(),
    );
    expect(row(high, 'Network fee (max)')).toBe('5 XLM');
    expect(high.level).toBe('warn');
    // A plain transaction's fee field holds at most about 429 XLM.
    const drain = reviewStellarTransaction(
      buildWith({fee: '4000000000'}, payment).toXDR(),
    );
    expect(row(drain, 'Network fee (max)')).toBe('400 XLM');
    expect(drain.level).toBe('danger');
    expect(drain.blocked).toBe(false);
  });

  it('shows the outer fee of a fee bump', () => {
    const inner = buildWith({}, payment);
    inner.sign(wallet);
    // buildFeeBumpTransaction takes the fee per operation (plus one for the
    // bump itself); a fee bump can offer far more than a plain transaction.
    const bump = TransactionBuilder.buildFeeBumpTransaction(
      wallet,
      '25000000000',
      inner,
      Networks.TESTNET,
    );
    const r = reviewStellarTransaction(bump.toXDR());
    expect(row(r, 'Network fee (max)')).toBe('5000 XLM');
    expect(r.level).toBe('danger');
    expect(row(r, 'Sends')).toMatch(/^1\.0000000 XLM to /);
  });

  it('shows a memo', () => {
    const r = reviewStellarTransaction(
      buildWith({memo: Memo.text('invoice 42')}, payment).toXDR(),
    );
    expect(row(r, 'Memo')).toBe('invoice 42 (text)');
  });
});
