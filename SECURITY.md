# Security

How the shared chain code of DOK Wallet and KIML Wallet protects keys and transactions, and how to report a security problem.

## Reporting a vulnerability

Do not open a public issue, discussion or pull request for a security problem. Report it privately in either of these ways:

- Open a [private vulnerability report](https://github.com/KM-opensource-crypto-wallet/blockchains/security/advisories/new) (the **Security** tab of this repository, then **Report a vulnerability**). Only you and our maintainers can see it.
- Email support@dokwallet.com with the subject **Security report**.

Describe what you found, which app, version or service it affects, the steps to reproduce it or a proof of concept, and what an attacker could do with it. We reply within 3 business days, keep you updated while we work on a fix, and tell you when it is released.

Valid reports are rewarded under our bug bounty. Its scope, rules, rewards and safe harbor are in the [README](./README.md#bug-bounty).

## Security architecture

This repository is the shared chain code of the DOK Wallet and KIML Wallet apps. Both the mobile app and the web app include it, so the protections below apply to both. Platform-specific code, such as the device keychain, stays in each app.

### Vault format

- `security/vaultCore.js` defines the encrypted vault: AES-256-GCM under a random data key, with each ciphertext bound to its purpose so one kind of encrypted item cannot be passed off as another.
- The data key is encrypted with a key derived from the wallet password using PBKDF2-HMAC-SHA256 with 600,000 iterations. When a vault was created with older parameters, its data key is re-encrypted with the current ones at the next unlock.
- `security/vault.js` keeps the data key in memory only while the wallet is unlocked. A shared test fixture proves that both apps read and write the same format.

### Keeping keys out of stored state

- `redux/wallets/walletSecrets.js` lists every field that holds a key or recovery phrase. Those fields are stripped from wallet state before it is persisted and are filled in from the vault only after unlock; the one-time migration of older stored state checks that no key material is left.

### Approving transactions

- `helper/evmTxReview.js` turns a WalletConnect request into the one transaction the wallet will sign, classifies its risk (for example unlimited token approvals, `setApprovalForAll`, contract creation and unknown calls) and produces a digest of what the user reviewed. The signing code refuses a request that no longer matches that digest.
- WalletConnect requests are checked against the methods allowed for their chain, and sign-message requests on non-EVM chains get the same review as EVM ones.

### Batch sending (EIP-7702)

- `EVMChain.createAuthorization` is the only place that signs EIP-7702 authorizations. It always binds them to one chain and refuses any target except our `BatchExecutor` contract or the zero address, which revokes the delegation.

### Limits

- Balances, history and fees come from blockchain RPC providers and our RPC proxy. The wallet does not run a light client, so it trusts what those providers return; a dishonest provider could show wrong data, although it cannot sign anything.
- Recovery phrases written down or stored outside the wallet are outside its protection.
- The protections of each app (device storage, biometrics, locking, error-report scrubbing) are described in the [mobile_app](https://github.com/KM-opensource-crypto-wallet/mobile_app/blob/main/SECURITY.md) and [web_wallet](https://github.com/KM-opensource-crypto-wallet/web_wallet/blob/main/SECURITY.md) security policies.
