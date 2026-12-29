/**
 * Routing of the WalletConnect review screen's risk review.
 *
 * Runner: node-env jest config (pulls in the Solana and Hedera reviewers).
 */
import {reviewWalletConnectRequest} from 'dok-wallet-blockchain-networks/helper/walletConnectRequestReview';

describe('reviewWalletConnectRequest', () => {
  it('returns null for methods without a review (personal_sign, messages)', () => {
    expect(
      reviewWalletConnectRequest({method: 'personal_sign', signTypeData: '0x'}),
    ).toBeNull();
    expect(
      reviewWalletConnectRequest({
        method: 'solana_signMessage',
        signTypeData: 'x',
      }),
    ).toBeNull();
    expect(reviewWalletConnectRequest(undefined)).toBeNull();
  });

  it('routes typed data and fills in blocked=false', () => {
    const review = reviewWalletConnectRequest({
      method: 'eth_signTypedData_v4',
      chainId: 'eip155:1',
      signTypeData: JSON.stringify({
        primaryType: 'Login',
        domain: {chainId: 10},
        message: {},
      }),
    });
    expect(review).toMatchObject({level: 'danger', blocked: false});
  });

  it('routes Tron and keeps blocked from the reviewer', () => {
    const review = reviewWalletConnectRequest({
      method: 'tron_signTransaction',
      signTypeData: {
        raw_data: {contract: [{type: 'AccountPermissionUpdateContract'}]},
      },
    });
    expect(review).toMatchObject({level: 'danger', blocked: true});
  });

  it('passes the method to the Solana review (single transaction, not the array)', () => {
    const review = reviewWalletConnectRequest({
      method: 'solana_signAndSendTransaction',
      signTypeData: {transaction: 'not-a-transaction', transactions: []},
      walletAddress: '11111111111111111111111111111111',
    });
    expect(review).toMatchObject({level: 'danger'});
  });

  it('routes XRPL', () => {
    const review = reviewWalletConnectRequest({
      method: 'xrpl_submitTransaction',
      signTypeData: {
        transaction: {TransactionType: 'SetRegularKey', RegularKey: 'rX'},
      },
    });
    expect(review.blocked).toBe(true);
  });

  // The standard form belongs to xrpl_signTransaction: the other method would
  // send what `submit: false` says is only signed.
  it('tells the XRPL review which method it is', () => {
    const blocked = method =>
      reviewWalletConnectRequest({
        method,
        signTypeData: {
          tx_json: {TransactionType: 'OfferCancel', OfferSequence: 1},
          submit: false,
        },
      }).blocked;
    expect(blocked('xrpl_signTransaction')).toBe(false);
    expect(blocked('xrpl_submitTransaction')).toBe(true);
  });

  it('routes TON, Tezos, Aptos and Polkadot requests to their reviews', () => {
    const ton = reviewWalletConnectRequest({
      method: 'ton_sendMessage',
      signTypeData: [{messages: []}],
    });
    expect(ton).toMatchObject({level: 'danger', blocked: false});
    const signData = reviewWalletConnectRequest({
      method: 'ton_signData',
      signTypeData: [{type: 'text', text: 'Hi'}],
      peerUrl: 'https://claimed.example',
      verifyContext: {
        verified: {validation: 'VALID', origin: 'https://app.example'},
      },
    });
    expect(signData.rows[0]).toEqual({
      label: 'Signed for',
      value: 'app.example',
    });
    const tezos = reviewWalletConnectRequest({
      method: 'tezos_send',
      signTypeData: {operations: [{kind: 'delegation'}]},
    });
    expect(tezos.blocked).toBe(true);
    const aptos = reviewWalletConnectRequest({
      method: 'aptos_signAndSubmitTransaction',
      signTypeData: {
        transaction: {
          function: '0x1::account::rotate_authentication_key_call',
          arguments: [],
        },
      },
    });
    expect(aptos.blocked).toBe(true);
    const polkadot = payload =>
      reviewWalletConnectRequest({
        method: 'polkadot_signTransaction',
        signTypeData: {transactionPayload: {method: '0x0a03'}},
        ...payload,
      });
    expect(polkadot({}).level).toBe('danger');
    expect(
      polkadot({
        decoded: {
          section: 'balances',
          method: 'transferKeepAlive',
          args: ['15oF4uVJwmo4TdGW7VfQxNLavjCXviqxT9S1MgbjMNHr6Sp5', '1'],
        },
      }).level,
    ).toBe('none');
  });

  it('reviews a Hedera query, which the signing account pays for', () => {
    const review = reviewWalletConnectRequest({
      method: 'hedera_signAndExecuteQuery',
      signTypeData: {signerAccountId: 'hedera:testnet:0.0.1234', query: 'eA=='},
    });
    expect(review).toMatchObject({level: 'danger', blocked: false});
    expect(review.reasons).toEqual(['This Hedera query could not be read.']);
  });

  it('reviews every Bitcoin request with the addresses of the account', () => {
    const [own, second] = [
      'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu',
      'bc1qp59yckz4ae5c4efgw2s5wfyvrz0ala7rgvuz8z',
    ];
    const bitcoinReview = (method, signTypeData) =>
      reviewWalletConnectRequest({
        method,
        chainId: 'bip122:000000000019d6689c085ae165831e93',
        signTypeData,
        walletAddress: own,
        bitcoinAddresses: [{address: own}, {address: second, balance: '9'}],
      });
    expect(
      bitcoinReview('sendTransfer', {recipientAddress: second, amount: '1500'})
        .transfer,
    ).toEqual({amountSats: '1500', toOwnAddress: true});
    expect(
      bitcoinReview('signMessage', {message: 'hi', address: second}).rows,
    ).toEqual([{label: 'Signs with', value: second}]);
    expect(bitcoinReview('signMessage', {message: 'hi'})).toBeNull();
    expect(bitcoinReview('getAccountAddresses', {}).rows).toHaveLength(2);
  });

  describe('a text that signs in at another site', () => {
    const signInText = [
      'opensea.io wants you to sign in with your Ethereum account:',
      '0x2222222222222222222222222222222222222222',
      '',
      'URI: https://opensea.io',
      'Version: 1',
      'Nonce: 8f3k2j4h',
    ].join('\n');
    const peerUrl = 'https://app.uniswap.org';

    it('is danger for a method without a review of its own', () => {
      expect(
        reviewWalletConnectRequest({
          method: 'personal_sign',
          signTypeData: signInText,
          peerUrl,
        }).level,
      ).toBe('danger');
    });

    it("is added to the method's own review", () => {
      const reviewTonText = text =>
        reviewWalletConnectRequest({
          method: 'ton_signData',
          signTypeData: [{type: 'text', text}],
          peerUrl,
        });
      const signIn = reviewTonText(signInText);
      expect(signIn.level).toBe('danger');
      expect(signIn.reasons.join(' ')).toMatch(/signs you in at/);
      expect(reviewTonText('Hello')?.reasons.join(' ') ?? '').not.toMatch(
        /signs you in at/,
      );
    });
  });

  it('turns a reviewer that throws into danger', () => {
    const review = reviewWalletConnectRequest({
      method: 'signPsbt',
      signTypeData: {
        get psbt() {
          throw new Error('boom');
        },
      },
    });
    expect(review).toMatchObject({level: 'danger', blocked: false});
  });
});
