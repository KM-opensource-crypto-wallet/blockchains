import {
  isRequestFromStoredSession,
  selectWalletConnectCustomRpcUrl,
} from './walletConnectSessionOwner';

const state = {
  wallets: {
    allWallets: [
      {
        clientId: 'a',
        session: {'pairing-1': {topic: 'old-topic'}},
        walletData: {},
      },
      {
        clientId: 'b',
        session: {'pairing-1': {topic: 'new-topic'}},
        walletData: {'pairing-1': [{key: 'eip155:1', address: '0xb'}]},
      },
    ],
  },
};

describe('selectWalletConnectCustomRpcUrl', () => {
  const withNodes = {
    wallets: {...state.wallets, currentWalletClientId: 'a'},
    customRpc: {
      customRpcList: {
        ethereum_a: {customRpcUrl: 'https://node-of-a.test'},
        ethereum_b: {customRpcUrl: 'https://node-of-b.test'},
      },
    },
  };
  const urlOf = (sessionId, chainName) =>
    selectWalletConnectCustomRpcUrl(sessionId, chainName)(withNodes);

  it("gives the node of the session's wallet, not of the open one", () => {
    expect(urlOf('pairing-1', 'ethereum')).toBe('https://node-of-b.test');
  });

  it('gives none for another network, or a session no wallet holds', () => {
    expect(urlOf('pairing-1', 'polygon')).toBeNull();
    expect(urlOf('pairing-2', 'ethereum')).toBeNull();
    expect(urlOf(undefined, 'ethereum')).toBeNull();
  });
});

describe('isRequestFromStoredSession', () => {
  it('accepts a request from the session stored for its pairing', () => {
    expect(isRequestFromStoredSession(state, 'pairing-1', 'new-topic')).toBe(
      true,
    );
  });

  it('refuses a request from another session on the same pairing', () => {
    expect(isRequestFromStoredSession(state, 'pairing-1', 'old-topic')).toBe(
      false,
    );
  });

  it('checks the session of the wallet that signs, not of any holder', () => {
    // Before one session per pairing: wallets A (older-topic) and B
    // (newer-topic) both hold the pairing, and B's data is what signs.
    const twoHolders = {
      wallets: {
        allWallets: [
          {
            clientId: 'a',
            session: {'pairing-1': {topic: 'older-topic'}},
            walletData: {'pairing-1': [{key: 'eip155:1', address: '0xa'}]},
          },
          {
            clientId: 'b',
            session: {'pairing-1': {topic: 'newer-topic'}},
            walletData: {'pairing-1': [{key: 'eip155:1', address: '0xb'}]},
          },
        ],
      },
    };
    expect(
      isRequestFromStoredSession(twoHolders, 'pairing-1', 'older-topic'),
    ).toBe(false);
    expect(
      isRequestFromStoredSession(twoHolders, 'pairing-1', 'newer-topic'),
    ).toBe(true);
  });

  it('refuses a request for a pairing no wallet holds, or without ids', () => {
    expect(isRequestFromStoredSession(state, 'pairing-2', 'new-topic')).toBe(
      false,
    );
    expect(isRequestFromStoredSession(state, '', 'new-topic')).toBe(false);
    expect(isRequestFromStoredSession(state, 'pairing-1', undefined)).toBe(
      false,
    );
    expect(isRequestFromStoredSession({}, 'pairing-1', 'new-topic')).toBe(
      false,
    );
  });
});
