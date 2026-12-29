/**
 * Simulation parsers: raw node answers (recorded from mainnet on 15 Dec 2026,
 * see __fixtures__/simulation) → net balance changes of the signing account.
 */
import {AbiCoder} from 'ethers';
import {
  parseEvmSimulation,
  parseSolanaSimulation,
  parseTronSimulation,
} from 'dok-wallet-blockchain-networks/helper/walletConnectAssetChanges';
import bscUsdt from 'dok-wallet-blockchain-networks/helper/__fixtures__/simulation/evm-bsc-usdt-transfer.json';
import bscRevert from 'dok-wallet-blockchain-networks/helper/__fixtures__/simulation/evm-bsc-usdt-revert.json';
import ethNft from 'dok-wallet-blockchain-networks/helper/__fixtures__/simulation/evm-native-and-erc721.json';
import solUsdc from 'dok-wallet-blockchain-networks/helper/__fixtures__/simulation/solana-usdc-transfer.json';
import solAta from 'dok-wallet-blockchain-networks/helper/__fixtures__/simulation/solana-ata-create-close.json';
import tronUsdt from 'dok-wallet-blockchain-networks/helper/__fixtures__/simulation/tron-usdt-transfer.json';
import tronUsdtHex from 'dok-wallet-blockchain-networks/helper/__fixtures__/simulation/tron-usdt-transfer-hex.json';
import tronUnwrap from 'dok-wallet-blockchain-networks/helper/__fixtures__/simulation/tron-internal-trx.json';
import tronRevert from 'dok-wallet-blockchain-networks/helper/__fixtures__/simulation/tron-revert-rejected.json';

const BSC_USDT = '0x55d398326f99059ff775485246999027b3197955';
const BSC_SENDER = '0x8894E0a0c962CB723c1976a4421c95949bE2D4E3';
const BSC_RECEIVER = '0x2222222222222222222222222222222222222222';
const BAYC = '0xbc4ca0eda7647a8ab7c2061c2e118a18a936f13d';
const NFT_OWNER = '0x46efbaedc92067e6d60e84ed6395099723252496';
const TRANSFER_TOPIC =
  '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const word = hex => `0x${hex.replace(/^0x/, '').padStart(64, '0')}`;

const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const SOL_SENDER = '5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9';
const SOL_RECEIVER = 'H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS';
const SOL_FRESH_OWNER = 'CJnMogN8G7zUGxdVfEpyn53i1m7UqsTdCTgfZGwpKmSx';

const TRON_USDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const TRON_WTRX = 'TNUC9Qb1rRpS5CbWLmNMxXBjyFoydXjWFR';
const TRON_SENDER = 'TJCo98saj6WND61g1uuKwJ9GMWMT9WkJFo';
const TRON_UNWRAPPER = 'TVNLtx5mRE9VoKybXCAW17oS3qpoN6yPW5';

// What the simulation service hands the Solana parser for one transaction.
const solanaItem = fx => ({
  addresses: fx.request.addresses,
  pre: fx.preAnswer.result.value,
  post: fx.simulateAnswer.result.value.accounts,
  err: fx.simulateAnswer.result.value.err,
  feeLamports: String(fx.feeAnswer.result.value),
  feePayer: fx.request.payer,
});

// A dApp's Tron TriggerSmartContract transaction for a recorded request.
const tronTrigger = request => ({
  visible: request.visible,
  raw_data: {
    contract: [
      {
        type: 'TriggerSmartContract',
        parameter: {
          value: {
            owner_address: request.owner_address,
            contract_address: request.contract_address,
            data: request.data,
            call_value: request.call_value,
            call_token_value: request.call_token_value,
            token_id: request.token_id,
          },
        },
      },
    ],
  },
});

describe('parseEvmSimulation', () => {
  it('reads an ERC-20 transfer as a token leaving the sender', () => {
    expect(
      parseEvmSimulation(bscUsdt.answer.result, {account: BSC_SENDER}),
    ).toEqual({
      status: 'success',
      error: null,
      changes: [
        {
          asset: {type: 'erc20', contract: BSC_USDT},
          delta: '-1000000000000000000',
        },
      ],
    });
  });

  it('reads the same transfer as incoming for the receiver', () => {
    const {changes} = parseEvmSimulation(bscUsdt.answer.result, {
      account: BSC_RECEIVER,
    });
    expect(changes).toEqual([
      {
        asset: {type: 'erc20', contract: BSC_USDT},
        delta: '1000000000000000000',
      },
    ]);
  });

  it('reads the traced native transfer and the ERC-721 transfer, skipping the Approval log', () => {
    const {status, changes} = parseEvmSimulation(ethNft.answer.result, {
      account: NFT_OWNER,
    });
    expect(status).toBe('success');
    expect(changes).toEqual([
      {asset: {type: 'native', contract: null}, delta: '-1'},
      {asset: {type: 'erc721', contract: BAYC, tokenId: '1'}, delta: '-1'},
    ]);
  });

  it('reports a reverted call with its message and no changes', () => {
    expect(
      parseEvmSimulation(bscRevert.answer.result, {
        account: bscRevert.request.from,
      }),
    ).toEqual({
      status: 'reverted',
      error: 'execution reverted: BEP20: transfer amount exceeds balance',
      changes: [],
    });
  });

  // Arc writes a real log for every coin transfer (EIP-7708).
  describe('coin transfers a network logs itself', () => {
    const coinLog = address => ({
      address,
      topics: [TRANSFER_TOPIC, word(BSC_SENDER), word(BSC_RECEIVER)],
      data: word('0x64'),
    });
    const REAL = coinLog('0xfffffffffffffffffffffffffffffffffffffffe');
    const TRACED = coinLog('0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee');
    it.each([
      ['only the real log', [REAL]],
      ['only the traced one', [TRACED]],
      ['both, which are one transfer', [REAL, TRACED]],
    ])('are read as the coin, with %s', (_, logs) => {
      expect(
        parseEvmSimulation([{calls: [{status: '0x1', logs}]}], {
          account: BSC_SENDER,
        }),
      ).toEqual({
        status: 'success',
        error: null,
        changes: [{asset: {type: 'native', contract: null}, delta: '-100'}],
      });
    });
  });

  it('nets several movements of one token and drops a zero net', () => {
    const log = (from, to, value) => ({
      address: BSC_USDT,
      topics: [TRANSFER_TOPIC, word(from), word(to)],
      data: word(value.toString(16)),
    });
    const result = [
      {
        calls: [
          {
            status: '0x1',
            logs: [
              log(BSC_SENDER, BSC_RECEIVER, 5n),
              log(BSC_RECEIVER, BSC_SENDER, 5n),
            ],
          },
        ],
      },
    ];
    expect(parseEvmSimulation(result, {account: BSC_SENDER}).changes).toEqual(
      [],
    );
  });

  it('reads ERC-1155 single and batch transfers', () => {
    const SINGLE =
      '0xc3d59130b0d0dfe1d8d6f9c3e4c6f9b4c1b2a5e3f0c8d5a6b7c8d9e0f1a2b3c4';
    const coder = AbiCoder.defaultAbiCoder();
    const ERC1155 = '0x76be3b62873462d2142405439777e971754e8e77';
    const result = [
      {
        calls: [
          {
            status: '0x1',
            logs: [
              {
                address: ERC1155,
                topics: [
                  '0xc3d58168c5ae7397731d063d5bbf3d657854427343f4c083240f7aacaa2d0f62',
                  word(BSC_SENDER),
                  word(BSC_SENDER),
                  word(BSC_RECEIVER),
                ],
                data: coder.encode(['uint256', 'uint256'], [7n, 3n]),
              },
              {
                address: ERC1155,
                topics: [
                  '0x4a39dc06d4c0dbc64b70af90fd698a233a518aa5d07e595d983b8c0526c8f7fb',
                  word(BSC_SENDER),
                  word(BSC_RECEIVER),
                  word(BSC_SENDER),
                ],
                data: coder.encode(
                  ['uint256[]', 'uint256[]'],
                  [
                    [7n, 8n],
                    [1n, 2n],
                  ],
                ),
              },
              // An unrelated event is ignored.
              {address: ERC1155, topics: [SINGLE], data: '0x'},
            ],
          },
        ],
      },
    ];
    expect(parseEvmSimulation(result, {account: BSC_SENDER}).changes).toEqual([
      {asset: {type: 'erc1155', contract: ERC1155, tokenId: '7'}, delta: '-2'},
      {asset: {type: 'erc1155', contract: ERC1155, tokenId: '8'}, delta: '2'},
    ]);
  });

  it('reads a wrapped-coin deposit and withdrawal paired with the coin moving', () => {
    const WETH = '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2';
    const native = (from, to, value) => ({
      address: '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
      topics: [TRANSFER_TOPIC, word(from), word(to)],
      data: word(value),
    });
    const result = [
      {
        calls: [
          {
            status: '0x1',
            logs: [
              native(BSC_SENDER, WETH, '0a'),
              native(WETH, BSC_SENDER, '03'),
              {
                address: WETH,
                topics: [
                  '0xe1fffcc4923d04b559f4d29a8bfc6cda04eb5b0d3c460751c2402c5c5cc9109c',
                  word(BSC_SENDER),
                ],
                data: word('0a'),
              },
              {
                address: WETH,
                topics: [
                  '0x7fcf532c15f0a6db0bd6d0e038bea71d30d808c7d98cb3bf7268a95bf5081b65',
                  word(BSC_SENDER),
                ],
                data: word('03'),
              },
            ],
          },
        ],
      },
    ];
    expect(parseEvmSimulation(result, {account: BSC_SENDER}).changes).toEqual([
      {asset: {type: 'native', contract: null}, delta: '-7'},
      {asset: {type: 'erc20', contract: WETH}, delta: '7'},
    ]);
  });

  it('ignores a Deposit event with no matching coin movement (staking vaults use the same event)', () => {
    const VAULT = '0x1111111111111111111111111111111111111111';
    const result = [
      {
        calls: [
          {
            status: '0x1',
            logs: [
              {
                address: VAULT,
                topics: [
                  '0xe1fffcc4923d04b559f4d29a8bfc6cda04eb5b0d3c460751c2402c5c5cc9109c',
                  word(BSC_SENDER),
                ],
                data: word('0a'),
              },
            ],
          },
        ],
      },
    ];
    expect(parseEvmSimulation(result, {account: BSC_SENDER}).changes).toEqual(
      [],
    );
  });

  it('never throws on garbage, and never calls it "nothing moved"', () => {
    const empty = {status: 'success', error: null, changes: []};
    const unreadable = {status: 'unreadable', error: 'unreadable', changes: []};
    expect(parseEvmSimulation(undefined, {account: BSC_SENDER})).toEqual(
      unreadable,
    );
    expect(parseEvmSimulation('x', {account: BSC_SENDER})).toEqual(unreadable);
    // A log without topics is an anonymous event: not ours to read.
    expect(
      parseEvmSimulation([{calls: [{status: '0x1', logs: [{topics: 'x'}]}]}], {
        account: BSC_SENDER,
      }),
    ).toEqual(empty);
  });
});

describe('parseEvmSimulation, a log it cannot read', () => {
  // CryptoKitties and other early collections: nothing is indexed.
  it.each([
    [
      'an NFT leaves the account in the form of an early collection',
      {
        topics: [TRANSFER_TOPIC],
        data: `0x${word(BSC_SENDER.slice(2).toLowerCase()).slice(2)}${word(
          BSC_RECEIVER,
        ).slice(2)}${word('0c350').slice(2)}`,
      },
    ],
    [
      'only one address is indexed',
      {
        topics: [TRANSFER_TOPIC, word(BSC_SENDER.slice(2).toLowerCase())],
        data: `0x${word(BSC_RECEIVER).slice(2)}${word('01').slice(2)}`,
      },
    ],
  ])('is unreadable when %s', (_, log) => {
    const result = JSON.parse(JSON.stringify(bscUsdt.answer.result));
    result[0].calls[0].logs.push({
      address: '0x06012c8cf97bead5deae237070f9587f8e7a266d',
      ...log,
    });
    expect(parseEvmSimulation(result, {account: BSC_SENDER}).status).toBe(
      'unreadable',
    );
  });

  it('passes over such an event about other accounts', () => {
    const result = JSON.parse(JSON.stringify(bscUsdt.answer.result));
    const before = parseEvmSimulation(result, {account: BSC_SENDER});
    result[0].calls[0].logs.push({
      address: '0x06012c8cf97bead5deae237070f9587f8e7a266d',
      topics: [TRANSFER_TOPIC],
      data: `0x${word('01').slice(2)}${word('02').slice(2)}${word('03').slice(
        2,
      )}`,
    });
    expect(parseEvmSimulation(result, {account: BSC_SENDER})).toEqual(before);
  });

  it('is unreadable, never the real transfer dropped as "nothing moved"', () => {
    // Any contract the call touches can emit a TransferBatch with junk data.
    const result = JSON.parse(JSON.stringify(bscUsdt.answer.result));
    result[0].calls[0].logs.push({
      address: '0x3333333333333333333333333333333333333333',
      topics: [
        '0x4a39dc06d4c0dbc64b70af90fd698a233a518aa5d07e595d983b8c0526c8f7fb',
        word('01'),
        word(BSC_SENDER.slice(2).toLowerCase()),
        word('02'),
      ],
      data: '0x1234',
    });
    expect(parseEvmSimulation(result, {account: BSC_SENDER})).toEqual({
      status: 'unreadable',
      error: 'unreadable',
      changes: [],
    });
  });
});

describe('parseSolanaSimulation, accounts handed to someone else', () => {
  const ATTACKER = 'CJnMogN8G7zUGxdVfEpyn53i1m7UqsTdCTgfZGwpKmSx';
  // Nothing transferred; only the fee paid, and one account's owner changed.
  const handOver = change => {
    const item = solanaItem(solUsdc);
    const post = JSON.parse(JSON.stringify(item.pre));
    post[0].lamports = item.pre[0].lamports - 5000;
    change(post);
    return {...item, post, feeLamports: '5000'};
  };

  it('counts a token account given to another owner as its whole balance leaving', () => {
    const item = handOver(post => {
      post[1].data.parsed.info.owner = ATTACKER;
    });
    expect(
      parseSolanaSimulation([item], {account: SOL_SENDER}).changes,
    ).toEqual([
      {
        asset: {type: 'spl', contract: USDC_MINT, decimals: 6},
        delta: '-3573507947',
      },
    ]);
  });

  it('counts the wallet account given to a program as its SOL leaving', () => {
    const item = handOver(post => {
      post[0].owner = ATTACKER;
    });
    const before = BigInt(item.pre[0].lamports);
    expect(
      parseSolanaSimulation([item], {account: SOL_SENDER}).changes,
    ).toEqual([
      {
        asset: {type: 'native', contract: null},
        delta: (-before + 5000n).toString(),
      },
    ]);
  });
});

describe('parseSolanaSimulation', () => {
  it('reads SOL and USDC leaving the sender, with the fee added back', () => {
    expect(
      parseSolanaSimulation([solanaItem(solUsdc)], {account: SOL_SENDER}),
    ).toEqual({
      status: 'success',
      error: null,
      changes: [
        {asset: {type: 'native', contract: null}, delta: '-1'},
        {
          asset: {type: 'spl', contract: USDC_MINT, decimals: 6},
          delta: '-1000000',
        },
      ],
    });
  });

  it('reads the same transaction as incoming for the receiver', () => {
    expect(
      parseSolanaSimulation([solanaItem(solUsdc)], {account: SOL_RECEIVER})
        .changes,
    ).toEqual([
      {asset: {type: 'native', contract: null}, delta: '1'},
      {
        asset: {type: 'spl', contract: USDC_MINT, decimals: 6},
        delta: '1000000',
      },
    ]);
  });

  it('counts a token account that did not exist before as starting at zero', () => {
    expect(
      parseSolanaSimulation([solanaItem(solAta)], {account: SOL_FRESH_OWNER})
        .changes,
    ).toEqual([
      {
        asset: {type: 'spl', contract: USDC_MINT, decimals: 6},
        delta: '1000000',
      },
    ]);
  });

  it('shows the rent the sender pays for the new token account', () => {
    const {changes} = parseSolanaSimulation([solanaItem(solAta)], {
      account: SOL_SENDER,
    });
    // The new token account's balance after the transaction is its rent.
    const rent = solAta.simulateAnswer.result.value.accounts[2].lamports;
    expect(changes[0]).toEqual({
      asset: {type: 'native', contract: null},
      delta: String(-rent),
    });
    expect(changes[1].delta).toBe('-1000000');
  });

  it('counts a token account closed by the transaction as ending at zero', () => {
    const item = solanaItem(solUsdc);
    const post = [...item.post];
    post[1] = null;
    const {changes} = parseSolanaSimulation([{...item, post}], {
      account: SOL_SENDER,
    });
    const pre = BigInt(item.pre[1].data.parsed.info.tokenAmount.amount);
    expect(changes[1].delta).toBe((-pre).toString());
  });

  it('keeps the changes of the transactions that work beside one that fails', () => {
    const ok = solanaItem(solUsdc);
    const failed = {...ok, err: {InstructionError: [1, {Custom: 1}]}};
    expect(
      parseSolanaSimulation([ok, ok], {account: SOL_SENDER}).changes[1].delta,
    ).toBe('-2000000');
    const alone = parseSolanaSimulation([ok], {account: SOL_SENDER});
    expect(parseSolanaSimulation([ok, failed], {account: SOL_SENDER})).toEqual({
      ...alone,
      failed: [2],
      lossesOnly: true,
    });
    expect(parseSolanaSimulation([failed, ok], {account: SOL_SENDER})).toEqual({
      ...alone,
      failed: [1],
      lossesOnly: true,
    });
  });

  // The site can send any of several signed transactions on its own.
  it('adds up what each transaction takes and never nets it against another one', () => {
    const out = solanaItem(solUsdc);
    const back = {...out, pre: out.post, post: out.pre, feePayer: SOL_RECEIVER};
    const alone = parseSolanaSimulation([out], {account: SOL_SENDER});
    expect(alone.lossesOnly).toBeUndefined();
    expect(parseSolanaSimulation([out, back], {account: SOL_SENDER})).toEqual({
      ...alone,
      lossesOnly: true,
    });
    expect(
      parseSolanaSimulation([back, back], {account: SOL_SENDER}).changes,
    ).toEqual([]);
  });

  it('is reverted only when every transaction fails', () => {
    const failed = {
      ...solanaItem(solUsdc),
      err: {InstructionError: [1, {Custom: 1}]},
    };
    expect(
      parseSolanaSimulation([failed, failed], {account: SOL_SENDER}),
    ).toEqual({
      status: 'reverted',
      error: '{"InstructionError":[1,{"Custom":1}]}',
      changes: [],
    });
  });

  describe('staked SOL', () => {
    const OTHER = '5zePrh5CYemC3TrpkvELrfPhG96V5d5mmRcivRkDUrSb';
    const wallet = lamports => ({lamports, owner: '1'.repeat(32), data: ['']});
    const stake = (lamports, withdrawer = SOL_SENDER) => ({
      lamports,
      owner: 'Stake11111111111111111111111111111111111111',
      data: {
        program: 'stake',
        parsed: {
          type: 'delegated',
          info: {meta: {authorized: {staker: withdrawer, withdrawer}}},
        },
      },
    });
    const changesOf = (pre, post) =>
      parseSolanaSimulation(
        [{addresses: [SOL_SENDER, OTHER], pre, post, err: null}],
        {account: SOL_SENDER},
      ).changes;
    const STAKED = {type: 'stake', contract: null, decimals: 9};
    const NATIVE = {type: 'native', contract: null};

    it('counts stake withdrawn to someone else as leaving', () => {
      expect(changesOf([wallet(10), stake(700)], [wallet(10), null])).toEqual([
        {asset: STAKED, delta: '-700'},
      ]);
    });

    it('counts the right to withdraw given away as the whole stake leaving', () => {
      expect(
        changesOf([wallet(10), stake(700)], [wallet(10), stake(700, OTHER)]),
      ).toEqual([{asset: STAKED, delta: '-700'}]);
    });

    it('shows SOL that is staked as moved, not lost', () => {
      expect(changesOf([wallet(710), null], [wallet(10), stake(700)])).toEqual([
        {asset: NATIVE, delta: '-700'},
        {asset: STAKED, delta: '700'},
      ]);
    });

    it('ignores a stake account of another wallet', () => {
      expect(
        changesOf([wallet(10), stake(700, OTHER)], [wallet(10), null]),
      ).toEqual([]);
    });
  });

  it('keeps the fee in the SOL change when the fee is unknown', () => {
    const item = {...solanaItem(solUsdc), feeLamports: null};
    expect(
      parseSolanaSimulation([item], {account: SOL_SENDER}).changes[0].delta,
    ).toBe('-5001');
  });

  it('never throws on garbage', () => {
    expect(parseSolanaSimulation(null, {account: SOL_SENDER})).toEqual({
      status: 'unreadable',
      error: 'unreadable',
      changes: [],
    });
    expect(
      parseSolanaSimulation([{addresses: ['x'], pre: 'x', post: [1]}], {
        account: SOL_SENDER,
      }).changes,
    ).toEqual([]);
  });
});

describe('parseTronSimulation', () => {
  it('reads a TRC-20 transfer from a visible (base58) answer', () => {
    expect(
      parseTronSimulation(tronUsdt.answer, {
        account: TRON_SENDER,
        transaction: tronTrigger(tronUsdt.request),
      }),
    ).toEqual({
      status: 'success',
      error: null,
      changes: [
        {asset: {type: 'trc20', contract: TRON_USDT}, delta: '-1000000'},
      ],
    });
  });

  it('reads the same transfer from a hex answer', () => {
    expect(
      parseTronSimulation(tronUsdtHex.answer, {
        account: TRON_SENDER,
        transaction: tronTrigger(tronUsdtHex.request),
      }).changes,
    ).toEqual([
      {asset: {type: 'trc20', contract: TRON_USDT}, delta: '-1000000'},
    ]);
  });

  it('reads TRX received from a contract and the wrapped TRX it burns', () => {
    expect(
      parseTronSimulation(tronUnwrap.answer, {
        account: TRON_UNWRAPPER,
        transaction: tronTrigger(tronUnwrap.request),
      }).changes,
    ).toEqual([
      {asset: {type: 'native', contract: null}, delta: '1000000'},
      {asset: {type: 'trc20', contract: TRON_WTRX}, delta: '-1000000'},
    ]);
  });

  it('reports a revert even though the node says result: true', () => {
    expect(
      parseTronSimulation(tronRevert.answer, {
        account: tronRevert.request.owner_address,
        transaction: tronTrigger(tronRevert.request),
      }),
    ).toEqual({
      status: 'reverted',
      error: 'REVERT opcode executed',
      changes: [],
    });
  });

  it('reads a plain TRX send without a node answer', () => {
    const transaction = {
      visible: true,
      raw_data: {
        contract: [
          {
            type: 'TransferContract',
            parameter: {
              value: {
                owner_address: TRON_SENDER,
                to_address: TRON_UNWRAPPER,
                amount: 5,
              },
            },
          },
        ],
      },
    };
    expect(
      parseTronSimulation(null, {account: TRON_SENDER, transaction}),
    ).toEqual({
      status: 'success',
      error: null,
      changes: [{asset: {type: 'native', contract: null}, delta: '-5'}],
    });
  });

  it('reads a TRC-10 send and TRX sent with a contract call', () => {
    const trc10 = {
      visible: true,
      raw_data: {
        contract: [
          {
            type: 'TransferAssetContract',
            parameter: {
              value: {
                owner_address: TRON_SENDER,
                to_address: TRON_UNWRAPPER,
                asset_name: '1002000',
                amount: 9,
              },
            },
          },
        ],
      },
    };
    expect(
      parseTronSimulation(null, {account: TRON_SENDER, transaction: trc10})
        .changes,
    ).toEqual([{asset: {type: 'trc10', contract: '1002000'}, delta: '-9'}]);
    const paid = tronTrigger({...tronUsdt.request, call_value: 3});
    expect(
      parseTronSimulation(
        {...tronUsdt.answer, logs: []},
        {account: TRON_SENDER, transaction: paid},
      ).changes,
    ).toEqual([{asset: {type: 'native', contract: null}, delta: '-3'}]);
  });

  it('counts TRC-10 tokens sent with a contract call and moved inside it', () => {
    const withToken = tronTrigger({
      ...tronUsdt.request,
      call_token_value: 500,
      token_id: 1002000,
    });
    expect(
      parseTronSimulation(
        {...tronUsdt.answer, logs: []},
        {account: TRON_SENDER, transaction: withToken},
      ).changes,
    ).toEqual([{asset: {type: 'trc10', contract: '1002000'}, delta: '-500'}]);
    const refund = {
      ...tronUsdt.answer,
      logs: [],
      internal_transactions: [
        {
          caller_address: TRON_UNWRAPPER,
          transferTo_address: TRON_SENDER,
          callValueInfo: [{tokenId: '1002000', callValue: 200}, {callValue: 7}],
        },
      ],
    };
    expect(
      parseTronSimulation(refund, {
        account: TRON_SENDER,
        transaction: tronTrigger(tronUsdt.request),
      }).changes,
    ).toEqual([
      {asset: {type: 'native', contract: null}, delta: '7'},
      {asset: {type: 'trc10', contract: '1002000'}, delta: '200'},
    ]);
  });

  it('never throws on garbage', () => {
    expect(
      parseTronSimulation({logs: 'x'}, {account: TRON_SENDER, transaction: 7}),
    ).toEqual({
      status: 'success',
      error: null,
      changes: [],
    });
  });
});

describe('parseTronSimulation answers that are not a run of the call', () => {
  const request = amount => ({
    visible: true,
    raw_data: {
      contract: [
        {
          type: 'TransferAssetContract',
          parameter: {
            value: {
              owner_address: TRON_SENDER,
              to_address: TRON_UNWRAPPER,
              asset_name: '1002000',
              amount,
            },
          },
        },
      ],
    },
  });

  // The node refused the question (a wrong address form, say), so it says
  // nothing about the transaction.
  it('does not call a refused question a failed transaction', () => {
    expect(
      parseTronSimulation(
        {result: {code: 'OTHER_ERROR', message: '4e6f20636f6e7472616374'}},
        {
          account: TRON_SENDER,
          transaction: tronTrigger(tronUsdt.request),
        },
      ).status,
    ).toBe('unreadable');
  });

  it('never reports an amount it cannot read as nothing moved', () => {
    expect(
      parseTronSimulation(null, {
        account: TRON_SENDER,
        transaction: request('1e9'),
      }).status,
    ).toBe('unreadable');
    expect(
      parseTronSimulation(null, {
        account: TRON_SENDER,
        transaction: request('5'),
      }).changes,
    ).toEqual([{asset: {type: 'trc10', contract: '1002000'}, delta: '-5'}]);
  });
});
