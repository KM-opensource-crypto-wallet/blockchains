/**
 * Histories of Cosmos, Cardano and Filecoin: the answers of the explorers, cut
 * down. A transaction can hold payments of many people and in other coins;
 * only what moved for the asked address, in the coin of the page, may show.
 *
 *   npx jest dok-wallet-blockchain-networks/service/history.test.js
 */
import {CosmosScan} from 'dok-wallet-blockchain-networks/service/mintscan';
import {CardanoChainService} from 'dok-wallet-blockchain-networks/service/cardanoChain';
import {FilScan} from 'dok-wallet-blockchain-networks/service/filScan';
import {COSMOS_REST_API} from 'dok-wallet-blockchain-networks/config/mintscan';
import {BlockChairAPI} from 'dok-wallet-blockchain-networks/config/bitcoinFork/blockChair';
import {FilScanApi} from 'dok-wallet-blockchain-networks/config/filScan';

jest.mock('dok-wallet-blockchain-networks/config/mintscan', () => ({
  COSMOS_REST_API: {get: jest.fn()},
}));
jest.mock(
  'dok-wallet-blockchain-networks/config/bitcoinFork/blockChair',
  () => ({BlockChairAPI: {get: jest.fn()}}),
);
jest.mock('dok-wallet-blockchain-networks/config/filScan', () => ({
  FilScanApi: {post: jest.fn()},
}));

const ME = 'me';

describe('Cosmos', () => {
  const coin = (amount, denom = 'uatom') => ({denom, amount});
  const send = (from_address, to_address, ...amount) => ({
    from_address,
    to_address,
    amount,
  });
  const transferEvent = (sender, recipient, amount, msg_index = '0') => ({
    type: 'transfer',
    attributes: Object.entries({sender, recipient, amount, msg_index})
      .filter(([, value]) => value !== null)
      .map(([key, value]) => ({key, value})),
  });
  const transaction = (messages, events, code = 0) => ({
    tx: {body: {messages}},
    tx_response: {
      txhash: 'H',
      code,
      height: '9',
      timestamp: '2026-12-26T00:00:00Z',
      events,
    },
  });
  // As the list answers: transactions of the address, then those it got.
  const list = async (signed, received = []) => {
    COSMOS_REST_API.get.mockImplementation(async (_, {params}) => {
      const items = params.query.startsWith('message.sender')
        ? signed
        : received;
      return {
        data: {
          txs: items.map(({tx}) => tx),
          tx_responses: items.map(({tx_response}) => tx_response),
        },
      };
    });
    return (await CosmosScan.getTransactions(ME)).data;
  };
  const single = async item => {
    COSMOS_REST_API.get.mockResolvedValue({data: item});
    return (await CosmosScan.getTransaction({txHash: 'H', address: ME})).data;
  };

  it('finds the own payment among many, on the list and on its page', async () => {
    const item = transaction(
      [send('a', 'b', coin('900')), send('a', ME, coin('5'))],
      [
        // A part of the fee: it has no number of a message.
        transferEvent('a', 'fees', '3uatom', null),
        transferEvent('a', 'b', '900uatom'),
        transferEvent('a', ME, '5uatom', '1'),
      ],
    );
    const expected = {from: 'a', to: ME, amount: '5', success: true};
    await expect(list([], [item])).resolves.toMatchObject([expected]);
    await expect(single(item)).resolves.toMatchObject(expected);
  });

  it('reads a payment to many (MsgMultiSend)', async () => {
    const item = transaction(
      [
        {
          inputs: [{address: 'a'}],
          outputs: [
            {address: 'b', coins: [coin('900')]},
            {address: ME, coins: [coin('7')]},
          ],
        },
      ],
      [],
    );
    await expect(list([], [item])).resolves.toMatchObject([
      {from: 'a', to: ME, amount: '7'},
    ]);
  });

  it('counts ATOM that came in from another network, not its tokens', async () => {
    const [atom, token] = ['8uatom', '12ibc/DA8A15'].map(amount =>
      transaction([{packet: {}}], [transferEvent('a', ME, amount, '1')]),
    );
    await expect(list([], [atom])).resolves.toMatchObject([
      {from: 'a', to: ME, amount: '8'},
    ]);
    await expect(list([], [token])).resolves.toEqual([]);
    await expect(single(token)).resolves.toMatchObject({
      amount: '0',
      from: null,
      to: null,
    });
  });

  // The reward is paid out by itself; the stake is written as `delegate`.
  it('shows ATOM that was staked as sent', async () => {
    const stake = transaction(
      [{delegator_address: ME, validator_address: 'validator'}],
      [
        transferEvent('module', ME, '4uatom'),
        {
          type: 'delegate',
          attributes: Object.entries({
            validator: 'validator',
            delegator: ME,
            amount: '549uatom',
            msg_index: '0',
          }).map(([key, value]) => ({key, value})),
        },
      ],
    );
    const expected = {from: ME, to: 'validator', amount: '545'};
    await expect(list([stake])).resolves.toMatchObject([expected]);
    await expect(single(stake)).resolves.toMatchObject(expected);
  });

  it('keeps what the wallet signed without sending ATOM', async () => {
    const vote = transaction([{proposal_id: '1'}], []);
    await expect(list([vote], [vote])).resolves.toMatchObject([
      {from: ME, to: null, amount: '0'},
    ]);
  });

  it('shows what a failed payment tried to send', async () => {
    const item = transaction([send(ME, 'b', coin('4'))], [], 5);
    await expect(list([item])).resolves.toMatchObject([
      {from: ME, to: 'b', amount: '4', success: false},
    ]);
  });
});

describe('Cardano', () => {
  const side = (ctaAddress, getCoin) => ({ctaAddress, ctaAmount: {getCoin}});
  const read = async (inputs, outputs) => {
    BlockChairAPI.get.mockImplementation(async url => ({
      data: {
        data: url.includes('/raw/address/')
          ? {
              [ME]: {
                address: {
                  caTxList: [
                    {ctbId: 'H', ctbInputs: inputs, ctbOutputs: outputs},
                  ],
                },
              },
            }
          : {
              H: {
                transaction: {
                  ctsId: 'H',
                  ctsInputs: inputs,
                  ctsOutputs: outputs,
                },
              },
            },
      },
    }));
    const [row] = await CardanoChainService.getCardanoTransactions(ME);
    const page = await CardanoChainService.getCardanoTransaction({
      txHash: 'H',
      address: ME,
    });
    return [row, page];
  };

  it.each([
    [
      'received as the second of several',
      [side('a', '1000')],
      [side('b', '900'), side(ME, '60'), side('a', '30')],
      {from: 'a', to: ME, amount: '60'},
    ],
    [
      'sent, with the change first',
      [side(ME, '1000')],
      [side(ME, '700'), side('b', '290')],
      {from: ME, to: 'b', amount: '290'},
    ],
    [
      'to the own address',
      [side(ME, '1000')],
      [side(ME, '300'), side(ME, '690')],
      {from: ME, to: ME, amount: '300'},
    ],
    [
      'of a staking reward',
      [side(ME, '1000')],
      [side(ME, '99000')],
      {from: null, to: ME, amount: '98000'},
    ],
    [
      'out of a contract, beside an own coin',
      [side(ME, '5'), side('contract', '100')],
      [side(ME, '2'), side(ME, '103')],
      {from: 'contract', to: ME, amount: '100'},
    ],
    [
      'of nothing but a fee',
      [side(ME, '100')],
      [side(ME, '97')],
      {from: ME, to: ME, amount: '0'},
    ],
  ])('shows a payment %s', async (_, inputs, outputs, expected) => {
    const [row, page] = await read(inputs, outputs);
    expect(row).toMatchObject(expected);
    expect(page).toMatchObject(expected);
  });
});

describe('Filecoin', () => {
  it('gives the block as it is', async () => {
    FilScanApi.post.mockResolvedValue({
      data: {
        result: {
          messages_by_account_id_list: [
            {cid: 'c', height: 5607000, exit_code: 'Ok', block_time: 1},
          ],
        },
      },
    });
    await expect(FilScan.getTransactions({address: ME})).resolves.toMatchObject(
      [{blockNumber: 5607000, timestamp: 1000}],
    );
  });
});

// The wallet keeps the history it knows; an empty one would look as if nothing
// was ever sent.
describe('without an answer', () => {
  const lists = [
    ['Cosmos', COSMOS_REST_API.get, () => CosmosScan.getTransactions(ME)],
    [
      'Cardano',
      BlockChairAPI.get,
      () => CardanoChainService.getCardanoTransactions(ME),
    ],
    [
      'the Cardano balance',
      BlockChairAPI.get,
      () => CardanoChainService.getCardanoBalance(ME),
    ],
    ['Filecoin', FilScanApi.post, () => FilScan.getTransactions({address: ME})],
  ];

  it.each(lists)(
    '%s fails when the request fails',
    async (_, request, read) => {
      request.mockRejectedValue(new Error('timeout'));
      await expect(read()).rejects.toThrow('timeout');
    },
  );

  it.each(lists.filter(([name]) => !name.includes('balance')))(
    '%s fails when the answer is no list',
    async (_, request, read) => {
      request.mockResolvedValue({status: 200, data: {error: 'busy'}});
      await expect(read()).rejects.toThrow('The history could not be read');
    },
  );
});
