# dok-wallet-blockchain-networks

All Dok wallet blockchain network on 1 repository.

Consumed as a git submodule by both apps:

- `mobile_app` — React Native
- `web_wallet` — Next.js (package `dokwallet-desktop`)

## Platform seams

This repository is **common code**. When something genuinely differs per
platform, it does not belong here — it belongs behind a *seam*: this repo
imports a bare app-level specifier, and **each app ships its own file at that
path** exporting the same names with the same signatures.

```js
// here, in the shared code — no platform knowledge
import {runElectrumQuery} from 'utils/electrumTransport';

// web_wallet/src/utils/electrumTransport.js   -> POSTs to /api/bitcoin
// mobile_app/src/utils/electrumTransport.js   -> react-native-tcp-socket
```

Resolution needs no work on mobile (babel `module-resolver` with
`root: ['./src']`); on web a new top-level namespace must be added to both
`jsconfig.json` `paths` and `jest.config.js` `moduleNameMapper`, so prefer the
namespaces already in use.

Current seams: `utils/toast`, `utils/common`, `utils/wlData`,
`utils/navigation`, `utils/hideWallet`, `utils/localStorageData`, `utils/xmtp`,
`utils/electrumTransport`, `myWallet/wallet.service`,
`myWallet/wallet-lightning.service`, `redux/store`, `data/currency`.

`utils/electrumServer` is *not* a seam, despite the mention in
`config/electrumServers.js`: nothing here imports it, and it exists only in
`web_wallet`, as internal plumbing behind that app's `utils/electrumTransport`.
Mobile ships no counterpart and needs none.

Conventions: `src/utils/<lowerCamelCase>.js` for helpers,
`src/myWallet/<name>.service.js` for key/wallet bridges; named exports only, no
default export; colocated `<name>.test.js`. Keep the two implementations'
signatures identical — where they have drifted (`addCustomDeriveAddressToWallet`
returns `{account}` on web and a bare object on mobile) it is a bug, not a
pattern.

Prefer a runtime flag over a seam only when the difference is a value, not an
implementation — see `isWeb` in `config/config.js`, still used by `dokApi.js`,
`coinMarketCap.js`, `SolanaChain.js` and `TronChain.js`.

## Tests

Colocated `*.test.js`, run by the host apps (this repo has no `package.json`).
Everything under `service/` and `helper/` also runs from the web app's jest;
`cryptoChain/` and `redux/` suites need React Native mocks and run only on
mobile.

## Reporting issues

Open a new issue from the [Issues](https://github.com/KM-opensource-crypto-wallet/blockchains/issues/new/choose) tab and pick the template that fits:

- **Bug report**: a blockchain, token, fee, balance or transaction problem in the shared chain code. Problems with screens or pages belong in the [mobile_app](https://github.com/KM-opensource-crypto-wallet/mobile_app/issues/new/choose) or [web_wallet](https://github.com/KM-opensource-crypto-wallet/web_wallet/issues/new/choose) repository.
- **Feature request**: a new blockchain, token standard or chain feature.
- **General issue**: anything else, such as a question about the code or the documentation.

Fill in every field the template asks for. For a bug, that includes the app (DOK Wallet or KIML Wallet), the platform and version, the steps that lead to the problem, what you expected, and the transaction hash if a transaction is involved.

Never put your recovery phrase, private keys, wallet password or backup file in an issue, a screenshot or a log.

Security problems do not belong in an issue: report them privately as described in [SECURITY.md](./SECURITY.md#reporting-a-vulnerability).

For help with your own wallet, funds or account, contact [DOK Wallet](https://dokwallet.com/contact) or [KIML Wallet](https://kimlwallet.com/contact) support instead.

## Security

How the shared code protects keys and transactions, and how to report a vulnerability privately, is described in [SECURITY.md](./SECURITY.md). Valid reports are rewarded by our [bug bounty](#bug-bounty).

## Bug bounty

DOK Wallet (Moreover4u2 Ltd) and KIML Wallet (KIML View Ltd) pay for valid security reports by severity: see [Rewards](#rewards). Report every security issue privately as described in [SECURITY.md](./SECURITY.md#reporting-a-vulnerability), never in a public issue.

### Scope

Everything that DOK Wallet and KIML Wallet run is in scope:

- The iOS and Android apps ([mobile_app](https://github.com/KM-opensource-crypto-wallet/mobile_app)).
- The web wallets at app.dokwallet.com and app.kimlwallet.com ([web_wallet](https://github.com/KM-opensource-crypto-wallet/web_wallet)).
- The shared chain code ([blockchains](https://github.com/KM-opensource-crypto-wallet/blockchains)).
- Our backend APIs and the RPC proxy the apps call.
- Our smart contracts, including the EIP-7702 batch contract (`BatchExecutor`).

We are most interested in issues that could:

- expose a recovery phrase, private key, password or backup;
- move funds or sign a transaction the user did not approve;
- show the user a different transaction from the one that is signed;
- bypass the app lock, the encrypted vault or biometric unlock;
- link a user's addresses or identity in a way our privacy policy does not describe.

### Out of scope

- Issues in third-party services we do not run (for example wallets, dApps, RPC providers or exchanges), unless our code uses them in an unsafe way.
- Attacks that need a rooted or jailbroken device, or malware on the device.
- Social engineering, phishing of our staff or users, and physical attacks.
- Denial of service, spam and rate-limit findings.
- Reports from automated scanners with no working proof of impact.
- Missing best practices with no security impact (for example headers or cookie flags).
- Issues that need one of the rare conditions listed under [Rewards](#rewards) are in scope, but rated Low and not paid.

### Rules

- Test only with wallets and accounts you own. Never access, change or move anyone else's funds or data.
- Use testnets where you can. If you need mainnet, use small amounts.
- Do not degrade our services or other users' experience.
- Give us time to fix the issue before you share it (see Disclosure).

### Rewards

We pay by severity:

| Severity | Reward | What it means                                                                                                                                            |
| -------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Critical | $100   | An attacker can take users' funds or keys in normal use of the app.                                                                                      |
| High     | $50    | An attacker can take funds, but only when the user takes an ordinary step in the app that the attacker cannot force, such as sending or swapping.        |
| Medium   | $20    | Users can lose funds, but not to the attacker (for example to network fees or a locked reserve), or an attacker can link a user's addresses or identity. |
| Low      | $0     | No attacker can trigger it, the impact is small, or it needs one of the rare conditions below.                                                           |

These conditions are rare, so an issue that requires one of them is rated Low, even if funds could be lost:

- the user connects the wallet to a malicious or compromised site or dApp, for example over WalletConnect, and approves its request;
- a third party we rely on is dishonest or compromised: an RPC node, an Electrum server, or an exchange or swap provider;
- someone has access to the user's device, browser, unlocked wallet or other accounts, such as their Google Drive;
- an uncommon setup or action: multisig or shared accounts, hidden wallets with particular settings, restoring an old-format backup, or an unusual combination of settings.

We pay only for a valid, in-scope report that is new to us, and only to the first person who reports it. An issue counts once, however many places it appears: further cases of a reported issue, and gaps in a fix we are already making, are not rewarded again. An issue already fixed in our public repositories, including development branches, when you report it is not new.

We pay in stablecoins, such as USDT and USDC (ERC-20, BEP-20, Base, Arbitrum, Polygon, etc.) to the address you give us, after we have confirmed the report. These rules apply to reports we receive from 18 December 2026.

### Disclosure

Please keep the details private until 30 days after we have released a fix, so users have time to update: fixes reach users through App Store, Google Play and web updates, and many install them late. If we have not released a fix 90 days after your report, you may publish then. With your agreement, we credit you when we publish the fix.

### Safe harbor

If you make a good-faith effort to follow this policy, Moreover4u2 Ltd and KIML View Ltd:

- consider your research authorised;
- will not take legal action against you or ask anyone to, including under computer misuse laws or our terms of service;
- will make it known that you acted under this policy if anyone else takes action against you.

If you are unsure whether something is allowed, ask us at support@dokwallet.com before you test it.
