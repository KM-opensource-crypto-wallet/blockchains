/**
 * TON WalletConnect review: ton_sendMessage (what each message sends) and
 * ton_signData (which site the signature is for).
 *
 *   npx jest dok-wallet-blockchain-networks/helper/tonTxReview.test.js
 */
import {Address, beginCell} from '@ton/core';
import {Buffer} from 'buffer';
import {
  getTonSignDataOrigin,
  reviewTonSignData,
  reviewTonTransaction,
  TON_TEST_ADDRESS_MESSAGE,
} from 'dok-wallet-blockchain-networks/helper/tonTxReview';

jest.mock('dok-wallet-blockchain-networks/config/config', () => ({
  ...jest.requireActual('dok-wallet-blockchain-networks/config/config'),
  IS_SANDBOX: false,
}));

const addressOf = byte => new Address(0, Buffer.alloc(32, byte));
const RECIPIENT = addressOf(1).toString();
const JETTON_WALLET = addressOf(2).toString();
const DESTINATION = addressOf(3);
const boc = cell => cell.toBoc().toString('base64');
const row = (r, label) => r.rows.find(x => x.label === label)?.value;
const send = (...messages) => reviewTonTransaction([{messages}]);

const jettonTransfer = amount =>
  boc(
    beginCell()
      .storeUint(0x0f8a7ea5, 32)
      .storeUint(0, 64)
      .storeCoins(amount)
      .storeAddress(DESTINATION)
      .storeAddress(addressOf(4))
      .storeBit(0)
      .storeCoins(1n)
      .storeBit(0)
      .endCell(),
  );

describe('reviewTonTransaction', () => {
  it('shows a plain TON transfer without a warning', () => {
    const r = send({address: RECIPIENT, amount: '1500000000'});
    expect(row(r, 'Sends')).toBe(`1.5 TON to ${RECIPIENT}`);
    expect(r.level).toBe('none');
    expect(r.blocked).toBe(false);
  });

  // The app's own payments refuse such an address too.
  it('blocks an address of the test network', () => {
    const address = addressOf(1).toString({testOnly: true});
    const r = send({address: RECIPIENT, amount: '1'}, {address, amount: '1'});
    expect(r.blocked).toBe(true);
    expect(r.level).toBe('danger');
    expect(r.reasons).toContain(TON_TEST_ADDRESS_MESSAGE);
  });

  it('reads a bare request object as well as the list form', () => {
    const r = reviewTonTransaction({
      messages: [{address: RECIPIENT, amount: 1}],
    });
    expect(row(r, 'Sends')).toBe(`0.000000001 TON to ${RECIPIENT}`);
  });

  it('shows a comment', () => {
    const r = send({
      address: RECIPIENT,
      amount: '1',
      payload: boc(
        beginCell().storeUint(0, 32).storeStringTail('order 42').endCell(),
      ),
    });
    expect(row(r, 'Comment')).toBe('order 42');
    expect(r.level).toBe('none');
  });

  it('shows the amount and destination of a token transfer', () => {
    const r = send({
      address: JETTON_WALLET,
      amount: '50000000',
      payload: jettonTransfer(2500000n),
    });
    expect(row(r, 'Sends')).toBe(`0.05 TON to ${JETTON_WALLET}`);
    expect(row(r, 'Sends tokens')).toBe(
      `2500000 (smallest unit) to ${DESTINATION.toString()}`,
    );
    expect(r.level).toBe('none');
  });

  it('shows an NFT transfer and warns on a token burn', () => {
    const nft = send({
      address: JETTON_WALLET,
      amount: '50000000',
      payload: boc(
        beginCell()
          .storeUint(0x5fcc3d14, 32)
          .storeUint(0, 64)
          .storeAddress(DESTINATION)
          .endCell(),
      ),
    });
    expect(row(nft, 'Sends NFT to')).toBe(DESTINATION.toString());
    const burn = send({
      address: JETTON_WALLET,
      amount: '50000000',
      payload: boc(
        beginCell()
          .storeUint(0x595f07bc, 32)
          .storeUint(0, 64)
          .storeCoins(7n)
          .endCell(),
      ),
    });
    expect(row(burn, 'Burns tokens')).toBe('7 (smallest unit)');
    expect(burn.level).toBe('warn');
  });

  it('marks a payload it does not know as danger, with its operation', () => {
    const r = send({
      address: RECIPIENT,
      amount: '1',
      payload: boc(beginCell().storeUint(0xea06185d, 32).endCell()),
    });
    expect(row(r, 'Operation')).toBe('0xea06185d');
    expect(r.level).toBe('danger');
    expect(r.blocked).toBe(false);
  });

  it('marks a payload that is not a cell, or a cut-off token transfer, as danger', () => {
    const notACell = send({address: RECIPIENT, amount: '1', payload: '%%%'});
    expect(row(notACell, 'Payload')).toBe('Could not be read');
    expect(notACell.level).toBe('danger');
    const cutOff = send({
      address: RECIPIENT,
      amount: '1',
      payload: boc(beginCell().storeUint(0x0f8a7ea5, 32).endCell()),
    });
    expect(cutOff.level).toBe('danger');
    expect(row(cutOff, 'Sends tokens')).toBeUndefined();
  });

  it('marks a message that deploys a contract as danger', () => {
    const r = send({
      address: RECIPIENT,
      amount: '1',
      stateInit: boc(beginCell().endCell()),
    });
    expect(row(r, 'Deploys')).toBeDefined();
    expect(r.level).toBe('danger');
  });

  it('numbers several messages and shows the total', () => {
    const r = send(
      {address: RECIPIENT, amount: '1000000000'},
      {address: JETTON_WALLET, amount: '500000000'},
    );
    expect(row(r, '#1 Sends')).toBe(`1 TON to ${RECIPIENT}`);
    expect(row(r, '#2 Sends')).toBe(`0.5 TON to ${JETTON_WALLET}`);
    expect(row(r, 'Total')).toBe('1.5 TON');
  });

  it('marks an amount or address it cannot read, and an empty request, as danger', () => {
    for (const message of [
      {address: RECIPIENT, amount: 'lots'},
      {address: RECIPIENT, amount: '-5'},
      {address: 'not-an-address', amount: '1'},
      {amount: '1'},
    ]) {
      expect(send(message).level).toBe('danger');
    }
    for (const request of [undefined, {}, [{messages: []}], 'x']) {
      expect(reviewTonTransaction(request).level).toBe('danger');
    }
  });
});

describe('reviewTonSignData', () => {
  const verified = origin => ({verified: {validation: 'VALID', origin}});
  const text = {type: 'text', text: 'Confirm action'};

  it('names the confirmed site the signature is made for', () => {
    const r = reviewTonSignData([text], {
      verifyContext: verified('https://app.example.com'),
      peerUrl: 'https://claimed.example',
    });
    expect(row(r, 'Signed for')).toBe('app.example.com');
    expect(row(r, 'Text')).toBe('Confirm action');
    expect(r.level).toBe('none');
  });

  it('warns when the site is only what the request claims', () => {
    const r = reviewTonSignData(text, {
      verifyContext: {verified: {validation: 'UNKNOWN', origin: ''}},
      peerUrl: 'https://claimed.example/app',
    });
    expect(row(r, 'Signed for')).toBe('claimed.example (not verified)');
    expect(r.level).toBe('warn');
  });

  it('uses the real origin of a request sent from another domain', () => {
    const context = {
      verified: {validation: 'INVALID', origin: 'https://other.example'},
    };
    expect(
      getTonSignDataOrigin({
        verifyContext: context,
        peerUrl: 'https://claimed.example',
      }),
    ).toEqual({origin: 'https://other.example', verified: false});
    const r = reviewTonSignData(text, {
      verifyContext: context,
      peerUrl: 'https://claimed.example',
    });
    expect(row(r, 'Signed for')).toBe('other.example (not verified)');
  });

  it('marks data that is not text as danger', () => {
    const context = {verifyContext: verified('https://app.example.com')};
    const bytes = reviewTonSignData({type: 'binary', bytes: 'AQID'}, context);
    expect(bytes.level).toBe('danger');
    expect(row(bytes, 'Data (bytes)')).toBe('AQID');
    const cell = reviewTonSignData(
      {type: 'cell', schema: 'message#_ text:string = Message;', cell: 'x'},
      context,
    );
    expect(cell.level).toBe('danger');
    expect(reviewTonSignData({type: 'json'}, context).level).toBe('danger');
    expect(reviewTonSignData(undefined).level).toBe('danger');
  });
});
