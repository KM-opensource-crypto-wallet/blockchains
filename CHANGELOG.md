# Changelog

All notable changes to the shared chain code in this repository are listed here, newest first. The iOS and Android apps ([mobile_app](https://github.com/KM-opensource-crypto-wallet/mobile_app)) and the web apps ([web_wallet](https://github.com/KM-opensource-crypto-wallet/web_wallet)) include it as the `dok-wallet-blockchain-networks` submodule; their changelogs describe what users see.

Entries are grouped by the month the change was merged into `main`, with a link to its pull request. A change reaches users when an app updates its submodule and ships a release.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## 2026-12

### Added
- Error reporting setting in the settings slice: `errorReporting` (`null` until the user chooses), `setErrorReporting` and `getErrorReporting`, used by the consent prompt and the Settings switch in both apps ([#123](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/123)). Removed again in [#138](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/138).
- Security policy (`SECURITY.md`) describing how the shared code protects keys and transactions and how to report a vulnerability privately; the bug bounty (at least $100 for a critical issue that can lose user funds) and a guide to reporting issues are in the README ([#123](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/123)).
- Issue templates for bug reports, feature requests and general issues ([#123](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/123)).
- Cardano data through Koios ([#120](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/120)).
- Default coins, used when no active currencies are available ([#121](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/121)).
- GPL-3.0-only license ([#121](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/121)).

### Changed
- BugfenderSDK, which the apps no longer use, removed from the exception in the license ([#138](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/138)).
- Bug bounty rewards are set by severity: $100 critical, $50 high, $20 medium, nothing for low. Issues that need a rare condition (an approved malicious dApp, a dishonest third party, someone with access to the device, an uncommon setup) are rated Low; an issue is rewarded once; rewards are paid in stablecoins. Applies to reports from 18 December 2026 ([#128](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/128)).
- Wallet coins pick up name, icon and order changes from the coin catalog when coins are synced ([#121](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/121)).
- The license exception for the WalletConnect / Reown SDK names exactly the packages it covers ([#123](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/123)).

### Removed
- Error reporting, analytics and the Support ID: the `errorReporting` setting, the analytics key of a brand, `helper/supportId.js` and `helper/hideAmounts.js` ([#138](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/138)).
- The usage statistics of the WalletConnect library: nothing is sent to them any more. The library also no longer names the kind of request, the network, the contract and the transaction beside each encrypted message ([#138](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/138)).

### Fixed
- Restoring a backup: a wallet whose id belongs here to another wallet gets an id of its own ([#138](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/138)).
- An address that consists of zeros only is refused as a receiver on EVM networks, Tron, Solana, Stellar, TON and Aptos: in the forms, when the fee is worked out and before signing, also for every payment of a saved batch ([#138](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/138)).
- The gas limit of an EVM swap is never above the one behind the confirmed fee; if that is too tight, nothing is signed and the page asks for the new fee ([#138](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/138)).
- Restoring a backup recognises listed tokens by their contract, joins the copies of a wallet that is in it twice, and gives every wallet an id of its own. Without a backup password, listed coins are described by the coin list; a token without a contract is left out, and an own coin of a network has the ticker and the decimals of that network ([#138](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/138)).
- `readBackupWallets` gives every wallet of a backup an id of its own for the restore page, and one that is already in the app the id it has there ([#138](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/138)).
- `findKeysInOldStorage` finds the keys that the storage of an older version still has for wallets without keys ([#138](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/138)).
- The confirm page of a swap pays only the order it shows; when another payment was opened meanwhile, it asks to press Next again ([#138](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/138)).
- A payment a connected site asks for on an EVM network or Tezos costs at most 10 % more than the highest fee on the screen (Tezos: at least 0.0001 XTZ more is allowed), otherwise nothing is signed. A tip that is higher than the one on the screen stays when it fits into this limit, otherwise it is lowered, never below the one on the screen. On rollups the limit includes the L1 data fee at the moment of signing. Without a fee on the screen there is nothing to compare ([#138](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/138)).
- "Add to batch" adds a payment once, also when it is pressed twice ([#138](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/138)).
- A payment of a wallet that was deleted meanwhile is not sent ([#138](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/138)).
- Connected sites on Hedera, Solana, TON and EVM networks: more requests are refused or need "I understand" ([#138](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/138)).
- Connected sites: a request that cannot be read is shown as such and can only be rejected: `buildWalletConnectRequestView` answers with `isUnreadable` instead of an error ([#138](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/138)).
- `isListedByWallet` says which Bitcoin addresses the wallet lists by itself, and `getCopyablePrivateKey` gives the key of every address of the wallet and completes a Filecoin key ([#138](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/138)).
- Connected sites, Stellar: a pool deposit or withdrawal shows its two amounts, the price range and the least that is paid out, and names the coins when the request does; otherwise it needs "I understand" ([#138](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/138)).
- Connected sites, EVM networks: the network fee on Polygon is worked out from the base fee of the newest block ([#138](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/138)).
- Connected sites, Tron: an approval on an unknown contract says that it can be for an NFT ([#138](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/138)).
- Connected sites, XRP: token amounts are read as decimal numbers only and shown in plain digits ([#138](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/138)).
- Bitcoin, Litecoin and Lightning: addresses of a SegWit version that is not in use yet are refused ([#138](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/138)).
- Solana: a received token that keeps a fee shows the amount that arrived, also when the wallet sent some of it on in the same transaction ([#138](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/138)).
- Connected sites get a short sentence when something fails, without technical details ([#138](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/138)).
- A token payment on EVM networks, Tron and TON that the token contract refused is shown as failed when that is certain. A TON payment without an answer stays "pending" ([#138](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/138)).
- Private keys for Tron and Filecoin must be complete: 64 hex characters. A Filecoin key that an older version showed without its zeros gets a message that says how to complete it ([#138](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/138)).
- BNB Smart Chain and Ethereum: only a text with the form of a name is looked up ([#138](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/138)).
- Log lines name a server by its host only ([#138](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/138)).
- Unstaking from Maple says that the coins come later ([#138](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/138)).
- Tron: an approval that takes longer than the wait says "Approval not confirmed", not "failed" ([#138](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/138)).
- Restoring wallets from the device or a backup brings back addresses with an own path. The message counts the wallets that cannot come back (when restoring from the device their keys stay there) ([#138](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/138)).
- The Home page names the addresses of the open wallet that did not come back after a restore, all of them with their network, until the user closes the list. It also says where to switch the extra EVM, SOL and TRX addresses on again. A Bitcoin address added as the next one of its row comes back too ([#138](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/138)).
- TON: the fee of the first payment of a wallet is worked out with what setting the wallet up costs, also for a request of a connected site ([#138](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/138)).
- A Bitcoin wallet lists the next 20 addresses after every used one (up to 500 for receiving and 500 for change), also when the user added an address with a much higher number by hand. Before, money received on the addresses from no. 20 on was not shown then ([#138](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/138)).
- The Bitcoin UTXO and transaction-details requests to the backend no longer include private keys; the keys are put back on the device by outpoint, as the balances request already did ([#125](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/125)).
- WalletConnect reviews show more of what a signature does: typed data reads only declared fields, through nested structs (Permit amounts from `value` or `amount`); Solana shows SOL that funds new accounts, closed token accounts and burns, and flags other System instructions for the wallet; PSBTs show the network fee and flag a missing input amount, an amount that neither the previous transaction nor a signature from the request backs, a fee above both 10% of the inputs and 10,000 sats, and the same share left open by SINGLE or ANYONECANPAY signatures; EVM transactions show the gas limit, say when the wallet sets the network fee at signing, and warn about a gas limit above 2,000,000 ([#125](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/125)).
- `deleteWallet` refuses a hidden wallet until it is revealed ([#125](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/125)).
- A balance refresh that started before a catalog sync no longer brings back the old coin name, icon or order ([#123](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/123)).
- WalletConnect review: permit amounts sent as numbers are decoded, and the Aptos request origin is verified ([#122](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/122)).

## 2026-11

### Added
- WalletConnect request checks and reviews: typed-data permits and orders, Bitcoin PSBTs, and Tron, Solana, Stellar, XRPL and Hedera requests ([#118](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/118)).
- Batch transactions use the v2 `BatchExecutor` contract, and WalletConnect batches are decoded and reviewed call by call ([#113](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/113)).

### Fixed
- Derived key mismatch ([#114](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/114)).
- Coins and scheduled payments that stored a wrong token contract are repaired ([#115](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/115)).
- WalletConnect session expiry, Tron approval receipts and Max amount, and a guard on derived addresses ([#116](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/116)).
- WalletConnect tests use Polygon as the chain without a batch contract ([#117](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/117)).

### Security
- WalletConnect requests are checked against the methods allowed for their chain, and the Bitcoin address list comes from the device only ([#118](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/118)).

## 2026-10

### Added
- WalletConnect `wallet_getCallsStatus` support ([#110](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/110)).
- WalletConnect transactions are decoded and reviewed before signing, and a new request is refused while another is still open ([#103](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/103)).

### Changed
- WalletConnect updates: message-signing review, Hedera requests and request verification ([#111](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/111), [#112](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/112)).

### Fixed
- Storage safety: staged vault writes and a guard against dropping wallet keys ([#105](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/105), [#106](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/106)).
- iPhone backup ([#107](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/107)).
- Dropped Solana transactions ([#108](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/108)).
- Contact support issues ([#109](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/109)).
- XRP errors found in Sentry ([#102](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/102)).

## 2026-09

### Added
- Encrypted secure-storage vault v2 ([#97](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/97), fixes in [#98](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/98) and [#99](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/99)).
- Zcash ([#94](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/94)).
- Arc chain ([#95](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/95)).
- Scheduled payments ([#88](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/88), fixes in [#93](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/93)).
- Sentry logging ([#91](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/91)).
- TON, Stellar and XRP in WalletConnect ([#73](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/73)).
- Wallets other than the active one can be marked as backed up ([#87](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/87)).

### Changed
- Blockchain data provider clients are built in one place and can be routed through our RPC proxy ([#84](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/84)).

### Fixed
- Pending transaction toast ([#92](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/92)).
- Duplicate rendering ([#100](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/100)).
- Selectors that returned new objects on every call ([#101](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/101)).
- Bitcoin data source and Electrum tests ([#96](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/96)).

## 2026-08

### Added
- Uniswap, ParaSwap and LI.FI swaps ([#65](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/65)).
- Direct Electrum connections for Bitcoin ([#82](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/82), fixes in [#85](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/85)).

### Changed
- Wallets are identified by their client id instead of their position in the list ([#81](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/81)).

### Fixed
- A transaction broadcast that is retried is no longer sent twice ([#83](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/83)).
- Bitcoin Lightning ([#86](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/86)).

## 2026-07

### Added
- Hidden wallets ([#76](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/76)).
- Robinhood chain ([#79](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/79), [#80](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/80)).

### Fixed
- Coin scan, including a cool-down after a scan is cancelled ([#75](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/75), [#77](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/77)).

## 2026-06

### Added
- Aave staking for USDC and USDT on Ethereum ([#53](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/53)).
- Video tutorials ([#72](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/72)).

### Fixed
- Address poisoning detection and other bugs ([#74](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/74)).
- Transaction hash copy button ([#71](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/71)).

## 2026-05

### Added
- Transaction details ([#60](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/60)).
- Up to 100 transactions in EVM history ([#69](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/69)).
- Notifications ([#64](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/64)).
- Hyperliquid ([#68](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/68)).

### Fixed
- EVM rate-limit (HTTP 429) errors ([#62](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/62)).
- Bitcoin performance ([#63](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/63)).
- Token transaction list ([#66](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/66)).
- Hiding transactions ([#67](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/67)).
- Hedera ([#70](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/70)).

## 2026-04

### Added
- App attestation for backend requests; buy and sell requests no longer send the user's IP address ([#57](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/57)).

### Fixed
- Arbitrum fees ([#54](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/54)).
- THORChain RUNE ([#56](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/56)).
- Ethereum Classic and EthereumPoW use legacy gas pricing ([#59](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/59)).
- Coin sync ([#52](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/52)).

## 2026-03

### Added
- CoinSync: coins held on a wallet's addresses are detected and added ([#40](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/40)).
- Custom RPC URL per chain ([#48](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/48), web support in [#49](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/49)).
- Custom Bitcoin derived addresses, including SegWit and legacy ([#46](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/46)).
- Premium RPC endpoints for EVM chains and Tron ([#51](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/51)).

## 2026-02

### Added
- Bitcoin Lightning through the Breez SDK ([#37](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/37), [#43](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/43)).

### Fixed
- Decimal pad input ([#44](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/44)).

## 2026-01

### Added
- Wallet sorting ([#35](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/35)).
- Coin selection when creating a wallet ([#36](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/36)).
- Advanced fee options: presets, custom gas price and nonce ([#38](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/38)).
- Creating several wallets at once, for backup restore ([#39](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/39)).
- "Don't show again" option on modals ([#41](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/41)).

### Changed
- React Native 0.82.1 compatibility ([#33](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/33)).

## 2025-12

### Fixed
- BNB Smart Chain ([#32](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/32)).

## 2025-11

### Added
- The wallet is reset after too many failed password attempts ([#26](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/26)).
- Update prompt for the white-label app ([#28](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/28)).

### Fixed
- WalletConnect ([#29](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/29)).
- Circular dependency between the currency slice and the Etherscan service ([#30](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/30)).

## 2025-10

### Changed
- Sidebar tabs can be hidden from the backend ([#25](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/25)).

## 2025-09

### Added
- EIP-7702 batch transactions ([#18](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/18), [#19](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/19), fixes in [#20](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/20)).
- Sei ([#22](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/22), [#23](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/23), [#24](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/24)).

### Fixed
- EVM issues ([#21](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/21)).

## 2025-08

### Fixed
- Add Coins popup: loading state and missing coins ([#14](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/14)).
- Links ([#15](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/15)).
- A BNB fix, reverted the same day ([#16](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/16), [#17](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/17)).

## 2025-07

### Added
- Sending funds returns the transaction hash ([#13](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/13)).

## 2025-06

### Fixed
- Biometric unlock ([#12](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/12)).
- Minor bug fixes ([#11](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/11)).

## 2025-05

### Added
- Filecoin ([#6](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/6), fixes in [#7](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/7)).
- White-label app (KIML Wallet) ([#8](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/8)).
- Tron memo ([#10](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/10)).
- Google site verification ([#4](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/4), [#5](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/5)).

### Fixed
- Array shuffling ([#9](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/9)).

## 2025-04

### Added
- First public release of the source code, with code owners ([#1](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/1)).

### Fixed
- Cardano maximum transaction amount ([#2](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/2)).
- Solana issues ([#3](https://github.com/KM-opensource-crypto-wallet/blockchains/pull/3)).
