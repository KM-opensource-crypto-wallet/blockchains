import {ethers} from 'ethers';
import {
  buildEvmWalletConnectTx,
  classifyEvmTxRisk,
  EvmWalletConnectTxError,
  getEvmTxMaxFeeWei,
  getEvmWalletConnectTxDigest,
  getKnownTokenContracts,
  isEvmFeeSetBySite,
  reviewEvmFeeEstimate,
  withEvmFeeEstimate,
  parseEip155ChainId,
  buildWalletSendCallsBatch,
  getWalletSendCallsDigest,
  BATCH_MAX_CALLS,
  reviewEvmWalletConnectTx,
  reviewWalletSendCalls,
  toEthersTransactionRequest,
} from 'dok-wallet-blockchain-networks/helper/evmTxReview';
import {decodeEvmCalldata} from 'dok-wallet-blockchain-networks/helper/evmCalldata';
import erc20Abi from 'dok-wallet-blockchain-networks/abis/erc20.json';
import erc721Abi from 'dok-wallet-blockchain-networks/abis/erc721.json';
import erc1155Abi from 'dok-wallet-blockchain-networks/abis/erc1155.json';
import batchAbi from 'dok-wallet-blockchain-networks/abis/contractABI.json';

const FROM = '0x2222222222222222222222222222222222222222';
const TO = '0x1111111111111111111111111111111111111111';
const SPENDER = '0x3333333333333333333333333333333333333333';
const CHAIN = 'eip155:137';

const erc20 = new ethers.Interface(erc20Abi);
const erc721 = new ethers.Interface(erc721Abi);
const erc1155 = new ethers.Interface(erc1155Abi);

const baseParams = overrides => ({from: FROM, to: TO, ...overrides});

const classify = (params0, {chainId = CHAIN, knownTokens} = {}) => {
  const tx = buildEvmWalletConnectTx(params0, {chainId});
  return classifyEvmTxRisk({
    tx,
    decoded: decodeEvmCalldata(tx.data),
    knownTokens,
  });
};
// TO is one of the wallet's own tokens.
const KNOWN = {knownTokens: [TO.toLowerCase()]};

describe('parseEip155ChainId', () => {
  it('accepts CAIP-2, hex, decimal string, number and bigint forms', () => {
    expect(parseEip155ChainId('eip155:1')).toBe(1);
    expect(parseEip155ChainId('0x89')).toBe(137);
    expect(parseEip155ChainId('137')).toBe(137);
    expect(parseEip155ChainId(137)).toBe(137);
    expect(parseEip155ChainId(137n)).toBe(137);
  });

  it('returns null for non-EVM or malformed ids', () => {
    expect(parseEip155ChainId('solana:mainnet')).toBeNull();
    expect(parseEip155ChainId('eip155:')).toBeNull();
    expect(parseEip155ChainId(undefined)).toBeNull();
    expect(parseEip155ChainId('')).toBeNull();
  });
});

describe('buildEvmWalletConnectTx', () => {
  it('keeps only allow-listed fields and maps gas to gasLimit', () => {
    const tx = buildEvmWalletConnectTx(
      baseParams({
        gas: '0x5208',
        gasPrice: '0x3b9aca00',
        accessList: [],
        foo: 'bar',
      }),
      {chainId: CHAIN},
    );
    expect(tx).toEqual({
      from: FROM,
      to: TO,
      data: '0x',
      value: '0x0',
      gasLimit: '0x5208',
      gasPrice: '0x3b9aca00',
      chainId: 137,
    });
  });

  it('normalises hex, decimal-string and number quantities to the same form', () => {
    const hex = buildEvmWalletConnectTx(
      baseParams({value: '0x0a', gas: '0x5208', nonce: '0x1'}),
      {chainId: CHAIN},
    );
    const dec = buildEvmWalletConnectTx(
      baseParams({value: '10', gas: 21000, nonce: 1}),
      {chainId: CHAIN},
    );
    expect(hex).toEqual(dec);
    expect(hex.value).toBe('0xa');
  });

  it('checksums and lowercases addresses', () => {
    const tx = buildEvmWalletConnectTx(
      {from: FROM.toUpperCase().replace('0X', '0x'), to: TO},
      {chainId: CHAIN},
    );
    expect(tx.from).toBe(FROM);
  });

  it('throws a typed error naming the field for a missing or invalid from', () => {
    expect(() => buildEvmWalletConnectTx({to: TO}, {chainId: CHAIN})).toThrow(
      EvmWalletConnectTxError,
    );
    try {
      buildEvmWalletConnectTx({from: 'nope', to: TO}, {chainId: CHAIN});
    } catch (e) {
      expect(e.field).toBe('from');
    }
  });

  it('throws on non-hex calldata and unparsable quantities', () => {
    expect(() =>
      buildEvmWalletConnectTx(baseParams({data: 'not hex'}), {chainId: CHAIN}),
    ).toThrow(/data/);
    expect(() =>
      buildEvmWalletConnectTx(baseParams({value: 'abc'}), {chainId: CHAIN}),
    ).toThrow(/value/);
  });

  it('treats an absent to as contract creation (null)', () => {
    const tx = buildEvmWalletConnectTx(
      {from: FROM, data: '0x6080'},
      {chainId: CHAIN},
    );
    expect(tx.to).toBeNull();
    expect(tx.data).toBe('0x6080');
  });

  it('drops gasPrice when EIP-1559 fees are present', () => {
    const tx = buildEvmWalletConnectTx(
      baseParams({
        gasPrice: '0x1',
        maxFeePerGas: '0x2',
        maxPriorityFeePerGas: '0x1',
      }),
      {chainId: CHAIN},
    );
    expect(tx.gasPrice).toBeUndefined();
    expect(tx.maxFeePerGas).toBe('0x2');
    expect(tx.maxPriorityFeePerGas).toBe('0x1');
  });

  it('refuses blob and set-code transaction types instead of silently dropping their lists', () => {
    expect(() =>
      buildEvmWalletConnectTx(
        baseParams({type: '0x4', authorizationList: []}),
        {chainId: CHAIN},
      ),
    ).toThrow(/Unsupported transaction type/);
    expect(() =>
      buildEvmWalletConnectTx(baseParams({authorizationList: [{}]}), {
        chainId: CHAIN,
      }),
    ).toThrow(/Unsupported transaction type/);
    expect(() =>
      buildEvmWalletConnectTx(baseParams({blobVersionedHashes: ['0x01']}), {
        chainId: CHAIN,
      }),
    ).toThrow(/Unsupported transaction type/);
    expect(
      buildEvmWalletConnectTx(baseParams({type: '0x2'}), {chainId: CHAIN}).type,
    ).toBe(2);
  });

  it('rejects a malformed type with a typed error instead of a raw BigInt SyntaxError', () => {
    for (const type of ['abc', '1.5', '0x', {}]) {
      let caught;
      try {
        buildEvmWalletConnectTx(baseParams({type}), {chainId: CHAIN});
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(EvmWalletConnectTxError);
      expect(caught.field).toBe('type');
      expect(caught.message).toBe('Invalid transaction type');
    }
  });

  it('throws when the request chainId disagrees with the session chain', () => {
    expect(() =>
      buildEvmWalletConnectTx(baseParams({chainId: '0x1'}), {chainId: CHAIN}),
    ).toThrow(/chainId/);
    expect(
      buildEvmWalletConnectTx(baseParams({chainId: '0x89'}), {chainId: CHAIN})
        .chainId,
    ).toBe(137);
    expect(() =>
      buildEvmWalletConnectTx(baseParams(), {chainId: 'solana:x'}),
    ).toThrow(/chainId/);
  });
});

describe('call data given as "input"', () => {
  const approve = erc20.encodeFunctionData('approve', [SPENDER, 5n]);
  const other = erc20.encodeFunctionData('transfer', [SPENDER, 5n]);
  const dataOf = params =>
    buildEvmWalletConnectTx(baseParams(params), {chainId: CHAIN}).data;

  it('is read like "data"', () => {
    expect(dataOf({input: approve})).toBe(approve);
    expect(
      dataOf({data: approve, input: approve.toUpperCase().replace('0X', '0x')}),
    ).toBe(approve);
    for (const empty of [undefined, null, '']) {
      expect(dataOf({data: empty, input: approve})).toBe(approve);
      expect(dataOf({data: approve, input: empty})).toBe(approve);
      expect(dataOf({data: empty, input: empty})).toBe('0x');
    }
  });

  it('is refused when it says something else than "data"', () => {
    for (const params of [
      {data: approve, input: other},
      {data: '0x', input: other},
      {data: approve, input: '0x'},
    ]) {
      expect(() => dataOf(params)).toThrow(EvmWalletConnectTxError);
      const review = reviewEvmWalletConnectTx(baseParams(params), {
        chainId: CHAIN,
      });
      expect(review.tx).toBeNull();
      expect(review.risk.reasons.join(' ')).toMatch(/different/);
    }
  });

  it('is read in every call of a batch', () => {
    const batch = buildWalletSendCallsBatch(
      {
        from: FROM,
        chainId: '0x89',
        version: '2.0.0',
        atomicRequired: true,
        calls: [{to: TO, input: approve}],
      },
      {chainId: CHAIN},
    );
    expect(batch.calls[0].data).toBe(approve);
  });
});

describe('getEvmWalletConnectTxDigest', () => {
  it('is stable across key order and quantity spelling', () => {
    const a = buildEvmWalletConnectTx(
      {from: FROM, to: TO, value: '0x0a'},
      {chainId: CHAIN},
    );
    const b = buildEvmWalletConnectTx(
      {value: '10', to: TO, from: FROM},
      {chainId: CHAIN},
    );
    expect(getEvmWalletConnectTxDigest(a)).toBe(getEvmWalletConnectTxDigest(b));
    expect(getEvmWalletConnectTxDigest(a)).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it('changes when to or data changes', () => {
    const base = buildEvmWalletConnectTx(baseParams({data: '0x01'}), {
      chainId: CHAIN,
    });
    const otherTo = buildEvmWalletConnectTx(
      baseParams({to: TO.slice(0, -1) + '2', data: '0x01'}),
      {chainId: CHAIN},
    );
    const otherData = buildEvmWalletConnectTx(baseParams({data: '0x02'}), {
      chainId: CHAIN,
    });
    expect(getEvmWalletConnectTxDigest(otherTo)).not.toBe(
      getEvmWalletConnectTxDigest(base),
    );
    expect(getEvmWalletConnectTxDigest(otherData)).not.toBe(
      getEvmWalletConnectTxDigest(base),
    );
  });

  it('works when nonce and gas are absent', () => {
    const tx = buildEvmWalletConnectTx(baseParams(), {chainId: CHAIN});
    expect(() => getEvmWalletConnectTxDigest(tx)).not.toThrow();
  });
});

describe('toEthersTransactionRequest', () => {
  it('maps a null to to undefined and carries every signed field', () => {
    const tx = buildEvmWalletConnectTx(
      {
        from: FROM,
        data: '0x60',
        maxFeePerGas: '0x2',
        maxPriorityFeePerGas: '0x1',
        type: 2,
        gas: '0x5208',
        nonce: 3,
      },
      {chainId: CHAIN},
    );
    expect(toEthersTransactionRequest(tx)).toEqual({
      from: FROM,
      to: undefined,
      data: '0x60',
      value: '0x0',
      nonce: '0x3',
      gasLimit: '0x5208',
      maxFeePerGas: '0x2',
      maxPriorityFeePerGas: '0x1',
      type: 2,
      chainId: 137,
    });
  });
});

describe('getEvmTxMaxFeeWei', () => {
  it('multiplies gasLimit by gasPrice or maxFeePerGas and is null without a limit', () => {
    expect(getEvmTxMaxFeeWei({gasLimit: '0x5208', gasPrice: '0x2'})).toBe(
      42000n,
    );
    expect(getEvmTxMaxFeeWei({gasLimit: '0x5208', maxFeePerGas: '0x3'})).toBe(
      63000n,
    );
    expect(getEvmTxMaxFeeWei({gasPrice: '0x2'})).toBeNull();
    expect(getEvmTxMaxFeeWei({gasLimit: '0x5208'})).toBeNull();
  });
});

describe('allowances that are not a plain approve', () => {
  const PERMIT2 = '0x000000000022D473030F116dDEE9F6B43aC78BA3';
  const more = new ethers.Interface([
    'function increaseAllowance(address,uint256)',
    'function increaseApproval(address,uint256)',
    'function approve(address,address,uint160,uint48)',
  ]);
  const rowOf = (risk, label) =>
    risk.rows.find(row => row.label === label)?.value;
  const permit2 = (amount, expires, to = PERMIT2) =>
    classify(
      baseParams({
        to,
        data: more.encodeFunctionData('approve', [
          TO,
          SPENDER,
          amount,
          expires,
        ]),
      }),
      KNOWN,
    );

  it.each(['increaseAllowance', 'increaseApproval'])(
    'shows who may spend how much more: %s',
    name => {
      const call = (amount, options) =>
        classify(
          baseParams({data: more.encodeFunctionData(name, [SPENDER, amount])}),
          options,
        );
      const some = call(5000000n, KNOWN);
      expect(some.kind).toBe('approve');
      expect(some.level).toBe('warn');
      expect(rowOf(some, 'Spender')).toBe(SPENDER);
      expect(rowOf(some, 'Added amount')).toBe('5000000');
      expect(some.reasons.join(' ')).toMatch(/on top of what it may spend/);
      expect(some.reasons.join(' ')).not.toMatch(/does not know this token/);
      expect(call(5000000n).reasons.join(' ')).toMatch(
        /does not know this token/,
      );
      // Adding nothing removes nothing.
      const none = call(0n);
      expect(none.kind).toBe('approve');
      expect(none.level).toBe('warn');
      expect(none.reasons.join(' ')).toMatch(/does not know this token/);
      const all = call(ethers.MaxUint256, KNOWN);
      expect(all.level).toBe('danger');
      expect(rowOf(all, 'Added amount')).toBe('Unlimited');
    },
  );

  it('shows the token, the spender, the amount and the end of a Permit2 approval', () => {
    const some = permit2(7000000n, 1893456000);
    expect(some.kind).toBe('approve');
    expect(some.level).toBe('warn');
    expect(some.grant.token).toBe(TO);
    expect(rowOf(some, 'Spender')).toBe(SPENDER);
    expect(rowOf(some, 'Amount')).toBe('7000000');
    expect(rowOf(some, 'Valid until')).toBe('2030-01-01 00:00 UTC');
    expect(permit2(2n ** 160n - 1n, 0).level).toBe('danger');
    expect(rowOf(permit2(1n, 0), 'Valid until')).toMatch(/same block/);
    const end = permit2(0n, 0);
    expect(end.kind).toBe('revoke');
    expect(end.level).toBe('none');
  });

  it('does not trust the same call on another contract', () => {
    const fake = permit2(1n, 0, SPENDER);
    expect(fake.level).toBe('danger');
    expect(fake.grant).toBeUndefined();
    expect(fake.kind).toBe('contractCall');
    expect(rowOf(fake, 'Function')).toBe('approve');
  });
});

describe('classifyEvmTxRisk', () => {
  it('treats a plain native transfer as safe with no rows', () => {
    const risk = classify(baseParams({value: '0x1'}));
    expect(risk).toEqual({
      level: 'none',
      kind: 'nativeTransfer',
      reasons: [],
      rows: [],
    });
  });

  it('flags an unlimited ERC-20 approval as danger with an Unlimited row', () => {
    const data = erc20.encodeFunctionData('approve', [
      SPENDER,
      ethers.MaxUint256,
    ]);
    const risk = classify(baseParams({data}));
    expect(risk.level).toBe('danger');
    expect(risk.kind).toBe('approve');
    expect(risk.rows).toEqual([
      {label: 'Spender', value: SPENDER},
      {label: 'Amount / Token ID', value: 'Unlimited'},
    ]);
    expect(risk.reasons[0]).toMatch(/unlimited/i);
  });

  it('flags a very large approval as danger too', () => {
    const data = erc20.encodeFunctionData('approve', [SPENDER, 2n ** 130n]);
    const risk = classify(baseParams({data}));
    expect(risk.level).toBe('danger');
    expect(risk.rows[1].value).toMatch(/very large/);
  });

  it('warns on a bounded approval, which may be an ERC-721 token approval', () => {
    const data = erc721.encodeFunctionData('approve', [SPENDER, 100n]);
    const risk = classify(baseParams({data}));
    expect(risk.level).toBe('warn');
    expect(risk.kind).toBe('approve');
    expect(risk.rows).toEqual([
      {label: 'Spender', value: SPENDER},
      {label: 'Amount / Token ID', value: '100'},
    ]);
  });

  it("treats a zero approval of the wallet's own token as a revoke", () => {
    const data = erc20.encodeFunctionData('approve', [SPENDER, 0n]);
    const risk = classify(baseParams({data}), KNOWN);
    expect(risk.level).toBe('none');
    expect(risk.kind).toBe('revoke');
  });

  it('shows a zero approval of any other contract as a possible NFT 0', () => {
    const data = erc20.encodeFunctionData('approve', [SPENDER, 0n]);
    const risk = classify(baseParams({data}));
    expect(risk.level).toBe('warn');
    expect(risk.kind).toBe('approve');
    expect(risk.rows).toEqual([
      {label: 'Spender', value: SPENDER},
      {label: 'Amount / Token ID', value: '0'},
    ]);
    expect(risk.reasons.join(' ')).toMatch(/NFT number 0/);
  });

  it('says "amount" only for the wallet\'s own token', () => {
    const data = erc20.encodeFunctionData('approve', [SPENDER, 7n]);
    const own = classify(baseParams({data}), KNOWN);
    expect(own.level).toBe('warn');
    expect(own.rows[1]).toEqual({label: 'Amount', value: '7'});
    expect(own.reasons.join(' ')).not.toMatch(/NFT/);
    const other = classify(baseParams({data}));
    expect(other.rows[1]).toEqual({label: 'Amount / Token ID', value: '7'});
    expect(other.reasons.join(' ')).toMatch(/NFT/);
  });

  it('flags setApprovalForAll(true) as danger and (false) as a revoke', () => {
    const grant = erc721.encodeFunctionData('setApprovalForAll', [
      SPENDER,
      true,
    ]);
    const revoke = erc1155.encodeFunctionData('setApprovalForAll', [
      SPENDER,
      false,
    ]);
    const granted = classify(baseParams({data: grant}));
    expect(granted.level).toBe('danger');
    expect(granted.kind).toBe('approveForAll');
    expect(granted.rows).toEqual([{label: 'Operator', value: SPENDER}]);
    const revoked = classify(baseParams({data: revoke}));
    expect(revoked.level).toBe('none');
    expect(revoked.kind).toBe('revoke');
  });

  it('flags an unknown selector as danger with the selector row', () => {
    const risk = classify(baseParams({data: '0xdeadbeef0000'}));
    expect(risk.level).toBe('danger');
    expect(risk.kind).toBe('unknown');
    expect(risk.rows).toEqual([{label: 'Selector', value: '0xdeadbeef'}]);
  });

  it('flags contract creation as danger', () => {
    const risk = classify({from: FROM, data: '0x6080'});
    expect(risk.level).toBe('danger');
    expect(risk.kind).toBe('contractCreation');
  });

  it('keeps ERC-20 transfer safe and warns on transferFrom', () => {
    const transfer = erc20.encodeFunctionData('transfer', [TO, 5n]);
    const transferFrom = erc20.encodeFunctionData('transferFrom', [
      FROM,
      TO,
      5n,
    ]);
    const t = classify(baseParams({data: transfer}), KNOWN);
    expect(t.level).toBe('none');
    expect(t.kind).toBe('erc20Transfer');
    expect(t.rows).toEqual([
      {label: 'To', value: TO},
      {label: 'Amount', value: '5'},
    ]);
    const tf = classify(baseParams({data: transferFrom}), KNOWN);
    expect(tf.level).toBe('warn');
    expect(tf.kind).toBe('tokenTransfer');
    expect(tf.rows[2]).toEqual({label: 'Amount', value: '5'});
  });

  it('warns that a transfer on another contract can move an NFT', () => {
    for (const [method, args, amountIndex] of [
      ['transfer', [TO, 5n], 1],
      ['transferFrom', [FROM, TO, 5n], 2],
    ]) {
      const data = erc20.encodeFunctionData(method, args);
      const risk = classify(baseParams({data}));
      expect(risk.level).toBe('warn');
      expect(risk.rows[amountIndex]).toEqual({
        label: 'Amount / Token ID',
        value: '5',
      });
      expect(risk.reasons.join(' ')).toMatch(/ID of an NFT/);
    }
  });

  it('shows the function and values of a call it only knows by name', () => {
    const data = erc1155.encodeFunctionData('balanceOfBatch', [[FROM], [5n]]);
    for (const options of [undefined, KNOWN]) {
      const risk = classify(baseParams({data}), options);
      expect(risk.level).toBe('danger');
      expect(risk.kind).toBe('contractCall');
      expect(risk.rows).toEqual([
        {label: 'Function', value: 'balanceOfBatch'},
        {label: 'accounts', value: JSON.stringify([FROM])},
        {label: 'ids', value: JSON.stringify(['5'])},
      ]);
      expect(risk.reasons.join(' ')).toMatch(/balanceOfBatch/);
    }
  });

  it('raises a decoded call that also sends native value to at least warn', () => {
    const data = erc20.encodeFunctionData('transfer', [TO, 5n]);
    const risk = classify(baseParams({data, value: '0x1'}));
    expect(risk.level).toBe('warn');
    expect(risk.reasons).toContain('Also sends native value to the contract.');
  });
});

describe('getKnownTokenContracts', () => {
  it('lists the token contracts of one chain, in lower case', () => {
    const contractAddress = '0xABCDEFabcdefABCDEFabcdefABCDEFabcdefABCD';
    expect(
      getKnownTokenContracts(
        [
          {type: 'coin', chain_name: 'polygon', contractAddress: TO},
          {type: 'token', chain_name: 'polygon', contractAddress},
          {type: 'token', chain_name: 'ethereum', contractAddress: SPENDER},
          {type: 'token', chain_name: 'polygon'},
          null,
        ],
        'polygon',
      ),
    ).toEqual([contractAddress.toLowerCase()]);
    expect(getKnownTokenContracts(undefined, 'polygon')).toEqual([]);
  });
});

describe("a batch on the wallet's own account", () => {
  const batch = new ethers.Interface(batchAbi);
  const execute = (...calls) =>
    batch.encodeFunctionData('execute', [
      calls.map(({to, value = 0n, data = '0x'}) => [to, value, data]),
    ]);

  it('opens up the calls and reviews each one', () => {
    const data = execute(
      {to: SPENDER, value: 5n},
      {
        to: TO,
        data: erc20.encodeFunctionData('approve', [SPENDER, ethers.MaxUint256]),
      },
    );
    const review = reviewEvmWalletConnectTx(baseParams({to: FROM, data}), {
      chainId: CHAIN,
    });
    expect(review.error).toBeNull();
    expect(review.risk.level).toBe('danger');
    expect(review.risk.kind).toBe('ownBatch');
    expect(review.risk.reasons[0]).toMatch(/2 actions/);
    expect(review.risk.reasons.join(' ')).toMatch(
      /unlimited access to this token/,
    );
    expect(review.calls.map(call => call.risk.kind)).toEqual([
      'nativeTransfer',
      'approve',
    ]);
    expect(review.calls[0].tx).toEqual({
      from: FROM,
      to: SPENDER,
      value: '0x5',
      data: '0x',
    });
    // What is signed stays the request itself.
    expect(review.tx.data).toBe(data);
  });

  it('needs the tick even when every call is a plain payment', () => {
    const review = reviewEvmWalletConnectTx(
      baseParams({to: FROM, data: execute({to: SPENDER, value: 5n})}),
      {chainId: CHAIN},
    );
    expect(review.risk.level).toBe('danger');
    expect(review.risk.reasons[0]).toMatch(/1 action /);
  });

  it('leaves the same call to another contract undecoded', () => {
    const review = reviewEvmWalletConnectTx(
      baseParams({to: SPENDER, data: execute({to: TO, value: 5n})}),
      {chainId: CHAIN},
    );
    expect(review.calls).toBeUndefined();
    expect(review.risk.kind).toBe('unknown');
    expect(review.risk.level).toBe('danger');
  });
});

describe('reviewEvmWalletConnectTx', () => {
  it('returns the canonical tx, digest, decoded call and risk', () => {
    const data = erc20.encodeFunctionData('approve', [
      SPENDER,
      ethers.MaxUint256,
    ]);
    const review = reviewEvmWalletConnectTx(baseParams({data, gas: '0x5208'}), {
      chainId: CHAIN,
    });
    expect(review.error).toBeNull();
    expect(review.tx.to).toBe(TO);
    expect(review.digest).toMatch(/^0x[0-9a-f]{64}$/);
    expect(review.decoded.method).toBe('approve');
    expect(review.risk.level).toBe('danger');
  });

  const feeRows = review =>
    review.risk.rows.filter(r =>
      ['Gas limit', 'Network fee'].includes(r.label),
    );

  it('shows the gas limit and that the wallet sets the fee, without a warning', () => {
    const review = reviewEvmWalletConnectTx(baseParams({gas: '0x5208'}), {
      chainId: CHAIN,
    });
    expect(review.risk.kind).toBe('nativeTransfer');
    expect(review.risk.level).toBe('none');
    expect(review.risk.reasons).toEqual([]);
    expect(feeRows(review)).toEqual([
      {label: 'Gas limit', value: '21000'},
      {label: 'Network fee', value: 'Set by the wallet when signing'},
    ]);
  });

  it('warns about a gas limit far above what transactions need', () => {
    const review = reviewEvmWalletConnectTx(baseParams({gas: '0x1312d00'}), {
      chainId: CHAIN,
    });
    expect(review.risk.level).toBe('warn');
    expect(review.risk.reasons.join(' ')).toMatch(/up to 20000000 gas/);
    expect(feeRows(review)).toEqual([
      {label: 'Gas limit', value: '20000000'},
      {label: 'Network fee', value: 'Set by the wallet when signing'},
    ]);
  });

  it('shows the gas limit and the price the site set', () => {
    const review = reviewEvmWalletConnectTx(
      baseParams({gas: '0x5208', maxFeePerGas: '0x3b9aca00'}),
      {chainId: CHAIN},
    );
    expect(review.risk.level).toBe('none');
    expect(feeRows(review)).toEqual([{label: 'Gas limit', value: '21000'}]);
    expect(review.risk.rows).toContainEqual({
      label: 'Max gas price (set by the site)',
      value: '1 gwei',
    });
  });

  it('shows a site-set gas price and tip even when the site gives no gas limit', () => {
    const legacy = reviewEvmWalletConnectTx(
      baseParams({gasPrice: '0x2540be400'}),
      {chainId: CHAIN},
    );
    expect(legacy.risk.rows).toContainEqual({
      label: 'Gas price (set by the site)',
      value: '10 gwei',
    });
    const typed = reviewEvmWalletConnectTx(
      baseParams({
        maxFeePerGas: '0x9502f900',
        maxPriorityFeePerGas: '0x59682f00',
      }),
      {chainId: CHAIN},
    );
    expect(typed.risk.rows).toContainEqual({
      label: 'Max gas price (set by the site)',
      value: '2.5 gwei',
    });
    expect(typed.risk.rows).toContainEqual({
      label: 'Priority fee (set by the site)',
      value: '1.5 gwei',
    });
  });

  it('adds the fee rows to a dangerous call without changing its level', () => {
    const data = erc20.encodeFunctionData('approve', [
      SPENDER,
      ethers.MaxUint256,
    ]);
    const review = reviewEvmWalletConnectTx(baseParams({data}), {
      chainId: CHAIN,
    });
    expect(review.risk.level).toBe('danger');
    expect(feeRows(review)[0]).toEqual({
      label: 'Gas limit',
      value: 'Set by the wallet when signing',
    });
  });

  it('returns a malformed danger risk instead of throwing', () => {
    const review = reviewEvmWalletConnectTx(
      {to: TO, data: 'zzz'},
      {chainId: CHAIN},
    );
    expect(review.tx).toBeNull();
    expect(review.digest).toBeNull();
    expect(review.error).toBeInstanceOf(EvmWalletConnectTxError);
    expect(review.risk.level).toBe('danger');
    expect(review.risk.kind).toBe('malformed');
    expect(review.risk.reasons).toEqual([review.error.message]);
  });
});

// A site-set gas price is compared with what the network charges, and the
// fee is worked out even when the site leaves the gas limit out.
describe('reviewEvmFeeEstimate', () => {
  const GWEI = 1000000000n;
  const txOf = overrides =>
    buildEvmWalletConnectTx(baseParams(overrides), {chainId: CHAIN});
  const hex = value => `0x${value.toString(16)}`;
  const network = {
    gasLimit: '21000',
    gasPrice: (30n * GWEI).toString(),
    maxFeePerGas: (62n * GWEI).toString(), // 2 x 30 base + 2 tip
    maxPriorityFeePerGas: (2n * GWEI).toString(),
    baseFeePerGas: (30n * GWEI).toString(),
  };

  it('says nothing when the site leaves the price to the wallet', () => {
    const tx = txOf({gas: '0x5208'});
    expect(isEvmFeeSetBySite(tx)).toBe(false);
    expect(reviewEvmFeeEstimate(tx, network)).toEqual({
      maxFeeWei: null,
      estimated: false,
      level: 'none',
      reasons: [],
    });
  });

  it('works the fee out from the node estimate when the site gives no gas limit', () => {
    const tx = txOf({gasPrice: hex(40n * GWEI)});
    expect(isEvmFeeSetBySite(tx)).toBe(true);
    const fee = reviewEvmFeeEstimate(tx, network);
    expect(fee.maxFeeWei).toBe(21000n * 40n * GWEI);
    expect(fee.estimated).toBe(true);
    expect(fee.level).toBe('none');
  });

  it('needs an acknowledgement for a price many times the network price', () => {
    // 5,000,000 gwei x 21,000 gas = 105 of the native coin.
    const tx = txOf({gasPrice: hex(5000000n * GWEI)});
    const fee = reviewEvmFeeEstimate(tx, network);
    expect(fee.level).toBe('danger');
    expect(fee.maxFeeWei).toBe(21000n * 5000000n * GWEI);
    expect(fee.reasons[0]).toMatch(/about 166666 times the network/);
    // The same price with a gas limit from the site is flagged as well.
    const withLimit = reviewEvmFeeEstimate(
      txOf({gas: '0x5208', gasPrice: hex(5000000n * GWEI)}),
      network,
    );
    expect(withLimit.level).toBe('danger');
    expect(withLimit.estimated).toBe(false);
  });

  it('only warns for a price a few times the network price', () => {
    const fee = reviewEvmFeeEstimate(
      txOf({gasPrice: hex(150n * GWEI)}),
      network,
    );
    expect(fee.level).toBe('warn');
    expect(fee.reasons[0]).toMatch(/about 5 times/);
    expect(
      reviewEvmFeeEstimate(txOf({gasPrice: hex(60n * GWEI)}), network).level,
    ).toBe('none');
  });

  it('judges EIP-1559 fees by base fee plus tip, not by the cap alone', () => {
    // A high cap with a normal tip costs nothing extra.
    const highCap = reviewEvmFeeEstimate(
      txOf({
        maxFeePerGas: hex(5000n * GWEI),
        maxPriorityFeePerGas: hex(2n * GWEI),
      }),
      network,
    );
    expect(highCap.level).toBe('none');
    // A high tip is paid in full, up to the cap.
    const highTip = reviewEvmFeeEstimate(
      txOf({
        maxFeePerGas: hex(5000n * GWEI),
        maxPriorityFeePerGas: hex(5000n * GWEI),
      }),
      network,
    );
    expect(highTip.level).toBe('danger');
    // Only a cap: the wallet fills the tip in, so there is nothing to flag.
    const capOnly = reviewEvmFeeEstimate(
      txOf({maxFeePerGas: hex(5000n * GWEI)}),
      network,
    );
    expect(capOnly.level).toBe('none');
    expect(capOnly.maxFeeWei).toBe(21000n * 5000n * GWEI);
  });

  it('warns when the site set a price and no fee can be worked out', () => {
    const tx = txOf({gasPrice: hex(40n * GWEI)});
    for (const estimate of [null, undefined, {}, {gasLimit: null}]) {
      const fee = reviewEvmFeeEstimate(tx, estimate);
      expect(fee.maxFeeWei).toBeNull();
      expect(fee.level).toBe('warn');
      expect(fee.reasons[0]).toMatch(/could not work out the network fee/);
    }
    // With the site's own gas limit the fee is known, so there is no warning.
    const known = reviewEvmFeeEstimate(
      txOf({gas: '0x5208', gasPrice: hex(40n * GWEI)}),
      null,
    );
    expect(known.level).toBe('none');
    expect(known.maxFeeWei).toBe(21000n * 40n * GWEI);
  });

  it('never throws on values it cannot read', () => {
    expect(() =>
      reviewEvmFeeEstimate({gasPrice: 'x'}, {gasPrice: 'y', gasLimit: {}}),
    ).not.toThrow();
    expect(reviewEvmFeeEstimate(null, network).level).toBe('none');
  });

  it('folds the fee check into the review without touching the tx or digest', () => {
    const review = reviewEvmWalletConnectTx(
      baseParams({gasPrice: hex(5000000n * GWEI)}),
      {chainId: CHAIN},
    );
    const checked = withEvmFeeEstimate(review, network);
    expect(checked.tx).toBe(review.tx);
    expect(checked.digest).toBe(review.digest);
    expect(checked.risk.level).toBe('danger');
    expect(checked.risk.reasons.join(' ')).toMatch(/times the network/);
    expect(checked.fee.maxFeeWei).toBe(21000n * 5000000n * GWEI);
    // A danger from the call itself is kept when the fee is fine.
    const approve = reviewEvmWalletConnectTx(
      baseParams({
        data: erc20.encodeFunctionData('approve', [SPENDER, ethers.MaxUint256]),
        gasPrice: hex(40n * GWEI),
      }),
      {chainId: CHAIN},
    );
    expect(withEvmFeeEstimate(approve, network).risk.level).toBe('danger');
    // A malformed request is returned as it is.
    const malformed = reviewEvmWalletConnectTx({to: TO, data: 'zzz'}, {});
    expect(withEvmFeeEstimate(malformed, network)).toBe(malformed);
  });
});

describe('wallet_sendCalls batch review', () => {
  const sendCalls = overrides => ({
    version: '2.0.0',
    chainId: '0x89',
    from: FROM,
    calls: [
      {to: TO, value: '0x10', data: '0x'},
      {
        to: SPENDER,
        data: erc20.encodeFunctionData('transfer', [TO, 5n]),
      },
    ],
    ...overrides,
  });
  const codeOf = fn => {
    try {
      fn();
    } catch (e) {
      return e.code;
    }
    return null;
  };

  it('builds the canonical batch from the request', () => {
    expect(buildWalletSendCallsBatch(sendCalls(), {chainId: CHAIN})).toEqual({
      from: FROM,
      chainId: 137,
      calls: [
        {to: TO, value: '0x10', data: '0x'},
        {
          to: SPENDER,
          value: '0x0',
          data: erc20.encodeFunctionData('transfer', [TO, 5n]),
        },
      ],
    });
  });

  it('uses the account when the request has no from', () => {
    const batch = buildWalletSendCallsBatch(sendCalls({from: undefined}), {
      chainId: CHAIN,
      account: FROM,
    });
    expect(batch.from).toBe(FROM);
  });

  it('answers with the EIP-5792 error codes', () => {
    const build = params0 => () =>
      buildWalletSendCallsBatch(params0, {chainId: CHAIN});
    expect(codeOf(build(sendCalls({chainId: '0x1'})))).toBe(5710);
    expect(codeOf(build(sendCalls({chainId: undefined})))).toBe(5710);
    expect(
      codeOf(build(sendCalls({capabilities: {paymasterService: {url: 'x'}}}))),
    ).toBe(5700);
    expect(
      codeOf(
        build(
          sendCalls({calls: [{to: TO, capabilities: {auxiliaryFunds: {}}}]}),
        ),
      ),
    ).toBe(5700);
    const tooMany = Array.from({length: BATCH_MAX_CALLS + 1}, () => ({
      to: TO,
    }));
    expect(codeOf(build(sendCalls({calls: tooMany})))).toBe(5740);
    const atLimit = Array.from({length: BATCH_MAX_CALLS}, () => ({to: TO}));
    expect(build(sendCalls({calls: atLimit}))().calls).toHaveLength(32);
    expect(codeOf(build(sendCalls({calls: []})))).toBe(-32602);
    expect(codeOf(build(sendCalls({calls: [{value: '0x1'}]})))).toBe(-32602);
    expect(codeOf(build(sendCalls({calls: [{to: TO, value: '-1'}]})))).toBe(
      -32602,
    );
    expect(codeOf(build(sendCalls({calls: [{to: TO, data: 'zz'}]})))).toBe(
      -32602,
    );
  });

  it('accepts optional capabilities', () => {
    const batch = buildWalletSendCallsBatch(
      sendCalls({capabilities: {paymasterService: {optional: true}}}),
      {chainId: CHAIN},
    );
    expect(batch.calls).toHaveLength(2);
  });

  it('digest covers every call field and the call order', () => {
    const batch = buildWalletSendCallsBatch(sendCalls(), {chainId: CHAIN});
    const digest = getWalletSendCallsDigest(batch);
    const changedValue = {
      ...batch,
      calls: [{...batch.calls[0], value: '0x11'}, batch.calls[1]],
    };
    const reordered = {...batch, calls: [batch.calls[1], batch.calls[0]]};
    expect(getWalletSendCallsDigest(changedValue)).not.toBe(digest);
    expect(getWalletSendCallsDigest(reordered)).not.toBe(digest);
    expect(
      getWalletSendCallsDigest(
        buildWalletSendCallsBatch(sendCalls(), {chainId: CHAIN}),
      ),
    ).toBe(digest);
  });

  it('reviews every call and takes the highest level', () => {
    const plain = reviewWalletSendCalls(sendCalls(), {
      chainId: CHAIN,
      knownTokens: sendCalls().calls.map(call => call.to.toLowerCase()),
    });
    expect(plain.error).toBeNull();
    expect(plain.level).toBe('none');
    expect(plain.calls.map(c => c.risk.kind)).toEqual([
      'nativeTransfer',
      'erc20Transfer',
    ]);

    const unlimited = reviewWalletSendCalls(
      sendCalls({
        calls: [
          {to: TO, value: '0x1'},
          {
            to: SPENDER,
            data: erc20.encodeFunctionData('approve', [
              SPENDER,
              ethers.MaxUint256,
            ]),
          },
        ],
      }),
      {chainId: CHAIN},
    );
    expect(unlimited.level).toBe('danger');
  });

  it('rejects a call to the account itself or the zero address', () => {
    for (const to of [FROM, ethers.ZeroAddress]) {
      const review = reviewWalletSendCalls(
        sendCalls({calls: [{to, data: '0x3f707e6b'}]}),
        {chainId: CHAIN},
      );
      expect(review.error?.code).toBe(-32602);
      expect(review.batch).toBeNull();
    }
  });

  it('never throws on a malformed batch', () => {
    const review = reviewWalletSendCalls({chainId: '0x89'}, {chainId: CHAIN});
    expect(review.batch).toBeNull();
    expect(review.level).toBe('danger');
    expect(review.error).toBeInstanceOf(EvmWalletConnectTxError);
  });
});
