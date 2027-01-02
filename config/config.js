// CHANE BELOW FLAG TO false
export const IS_SANDBOX = false;

export const CHAIN_CONFIG = {
  ethereum: {
    premium: {mainnet: true},
    chain_id: {
      sandbox: 11155111,
      production: 1,
    },
    supported: true,
    is_evm: true,
    chain_loader: 'evm',
    free_rpc_urls: {
      mainnet: [
        'https://eth-mainnet.public.blastapi.io',
        'https://rpc.mevblocker.io',
        'https://eth.drpc.org',
      ],
      testnet: [
        'https://1rpc.io/sepolia',
        'https://ethereum-sepolia-rpc.publicnode.com',
      ],
    },
    scan: {
      sandbox: 'https://sepolia.etherscan.io',
      production: 'https://etherscan.io',
      txPath: 'tx',
    },
    custom_rpc: {
      label: 'Ethereum',
      order: 5,
    },
    scan_service: 'etherscan',
    tx_hash_path: 'hash',
    gas_fee_options: true,
    gas_currency: 'Gwei',
    fees_options: true,
    eip_7702: true,
    derive_index: 4,
    derivation_paths: [
      {
        label: "Ledger (m/44'/60'/1'/0/0)",
        value: "m/44'/60'/1'/0/0",
      },
      {
        label: "Metamask (m/44'/60'/0'/0/1)",
        value: "m/44'/60'/0'/0/1",
      },
    ],
    custom_derivation: {
      Ledger: j => `m/44'/60'/${j}'/0/0`,
      Metamask: j => `m/44'/60'/0'/0/${j}`,
    },
    private_key_list: {
      label: 'Ethereum',
      order: 13,
    },
    staking_keys: ['usdt', 'usdc'],
    staking_contracts: {
      '0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2': 'stake', // Aave V3 Pool
      '0x3afdc9bca9213a35503b077a6072f3d0d5ab0840': 'stake', // Compound USDT
      '0xc3d688b66703497daa19211eedff47f25384cdc3': 'stake', // Compound USDC
      '0x1b0e765f6224c21223aea2af16c1c46e38885a40': 'stake', // Compound comet reward
      '0x5c20b550819128074fd538edf79791733ccedd18': 'stake', // Fluid USDT
      '0x9fb7b4477576fe5b32be4c1843afb1e55f251b33': 'stake', // Fluid USDC
      '0xdad4e51d64c3b65a9d27ad9f3185b09449712065': 'stake', // Morpho USDT
      '0xbeef01735c132ada46aa9aa4c54623caa92a64cb': 'stake', // Morpho USDC
      '0xe2e7a17dff93280dec073c995595155283e3c372': 'stake', // Spark USDT
      '0x28b3a8fb53b741a8fd78c0fb9a6b2393d896a43d': 'stake', // Spark USDC
      '0x356b8d89c1e1239cbbb9de4815c39a1474d5ba7d': 'stake', // maple USDT
      '0xf007476bb27430795138c511f18f821e8d1e5ee2': 'stake', //  maple USDC
      '0xdac17f958d2ee523a2206206994597c13d831ec7': 'stake', // USDT contract approve
      '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48': 'stake', // USDC contract approve
    },
    staking_validators_screen: true,
    unstaking_button: true,
    address_name_support: true,
    tx_list_limit_100: true,
    wallet_connect: {
      chain_display_name: 'Ethereum',
      symbol: 'ETH',
    },
    batch_contract: {
      sandbox: '0xcCa6c90e26e0C8050B7293413B623725b7eCA735',
      production: '0x18057CE3aEF55c63cc7fd0500A4C09d1850B2c22',
    },
    old_batch_contract: {
      sandbox: '0x0E79A1C95Ac489634f9aCfc33C914663bBc9FC60',
      production: '0xDA1333D76a1B9883022513c089a0ca84043cF079',
    },
    token_contracts: {
      sandbox: {},
      production: {
        USDT: '0xdac17f958d2ee523a2206206994597c13d831ec7',
        USDC: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
      },
    },
    logo: require('assets/chain_logo/ethereum.png'),
    add_token: {
      label: 'Ethereum',
      chain_symbol: 'ETH',
      type: 'token',
      token_type: 'ERC20',
      isEVM: true,
      order: 5,
    },
  },
  binance_smart_chain: {
    premium: {mainnet: true},
    chain_id: {
      sandbox: 97,
      production: 56,
    },
    is_evm: true,
    chain_loader: 'evm',
    free_rpc_urls: {
      mainnet: [
        'https://bsc-rpc.publicnode.com',
        'https://bsc.drpc.org',
        'https://binance.llamarpc.com',
        'https://binance-smart-chain-public.nodies.app',
      ],
      testnet: ['https://bsc-testnet.publicnode.com'],
    },
    scan: {
      sandbox: 'https://testnet.bscscan.com',
      production: 'https://bscscan.com',
      txPath: 'tx',
    },
    custom_rpc: {
      label: 'Binance Smart Chain',
      order: 4,
    },
    scan_service: 'etherscan',
    tx_hash_path: 'hash',
    gas_fee_options: true,
    eip_1559_not_supported: true,
    private_key_list: {
      label: 'Binance Smart Chain',
      order: 5,
    },
    address_name_support: true,
    tx_list_limit_100: true,
    wallet_connect: {
      chain_display_name: 'Binance Smart Chain',
      symbol: 'BNB',
    },
    logo: require('assets/chain_logo/binance_smart_chain.png'),
    add_token: {
      label: 'Binance Smart Chain',
      chain_symbol: 'BNB',
      type: 'token',
      token_type: 'BEP20',
      isEVM: true,
      order: 4,
    },
  },
  polygon: {
    premium: {mainnet: true},
    chain_id: {
      sandbox: 80002,
      production: 137,
    },
    is_evm: true,
    chain_loader: 'evm',
    free_rpc_urls: {
      mainnet: [
        'https://polygon-bor-rpc.publicnode.com',
        'https://polygon.drpc.org',
        'https://polygon-public.nodies.app',
      ],
      testnet: ['https://polygon-amoy-bor-rpc.publicnode.com'],
    },
    scan: {
      sandbox: 'https://amoy.polygonscan.com',
      production: 'https://polygonscan.com',
      txPath: 'tx',
    },
    scan_blockscout: {
      sandbox: 'https://amoy.polygonscan.com',
      production: 'https://polygon.blockscout.com',
      txPath: 'tx',
    },
    custom_rpc: {
      label: 'Polygon',
      order: 16,
    },
    scan_service: 'polygon',
    tx_hash_path: 'hash',
    private_key_list: {
      label: 'Polygon',
      order: 28,
    },
    tx_list_limit_100: true,
    wallet_connect: {
      chain_display_name: 'Polygon',
      symbol: 'POL',
    },
    logo: require('assets/chain_logo/polygon.png'),
    add_token: {
      label: 'Polygon',
      chain_symbol: 'POL',
      type: 'token',
      token_type: 'ERC20',
      isEVM: true,
      order: 16,
    },
  },
  base: {
    additional_l1_fee_percentage: 30,
    premium: {mainnet: true},
    chain_id: {
      sandbox: 84532,
      production: 8453,
    },
    is_evm: true,
    chain_loader: 'evm',
    free_rpc_urls: {
      mainnet: [
        'https://base-rpc.publicnode.com',
        'https://base-mainnet.public.blastapi.io',
        'https://base.llamarpc.com',
      ],
      testnet: [
        'https://base-sepolia-rpc.publicnode.com',
        'https://sepolia.base.org',
      ],
    },
    scan: {
      sandbox: 'https://sepolia.basescan.org',
      production: 'https://basescan.org',
      txPath: 'tx',
    },
    custom_rpc: {
      label: 'Base',
      order: 3,
    },
    scan_service: 'etherscan',
    tx_hash_path: 'hash',
    eip_7702: true,
    gas_oracle: '0x420000000000000000000000000000000000000F',
    private_key_list: {
      label: 'Base',
      order: 4,
    },
    tx_list_limit_100: true,
    wallet_connect: {
      chain_display_name: 'Base',
      symbol: 'ETH',
    },
    batch_contract: {
      sandbox: '0xA88A9b313e6a2018b620348C58929C0c8E146A5E',
      production: '0x827B180d43F58d481f01e0d77BcEE98b62B5Ac16',
    },
    logo: require('assets/chain_logo/base.png'),
    add_token: {
      label: 'Base',
      chain_symbol: 'ETH',
      type: 'token',
      token_type: 'ERC20',
      isEVM: true,
      order: 3,
    },
  },
  optimism: {
    additional_l1_fee_percentage: 30,
    premium: {mainnet: true},
    chain_id: {
      sandbox: 11155420,
      production: 10,
    },
    is_evm: true,
    chain_loader: 'evm',
    free_rpc_urls: {
      mainnet: [
        'https://optimism-rpc.publicnode.com',
        'https://optimism.drpc.org',
      ],
      testnet: ['https://sepolia.optimism.io'],
    },
    scan: {
      sandbox: 'https://sepolia-optimism.etherscan.io',
      production: 'https://optimistic.etherscan.io/',
      txPath: 'tx',
    },
    custom_rpc: {
      label: 'Optimism',
      order: 14,
    },
    scan_service: 'etherscan',
    tx_hash_path: 'hash',
    eip_7702: true,
    gas_oracle: '0x420000000000000000000000000000000000000F',
    private_key_list: {
      label: 'Optimism',
      order: 25,
    },
    tx_list_limit_100: true,
    wallet_connect: {
      chain_display_name: 'Optimism',
      symbol: 'ETH',
    },
    batch_contract: {
      sandbox: '0xe452873d96952CB06c751DF7B9eFdcB94Fc9733a',
    },
    logo: require('assets/chain_logo/optimism.png'),
    add_token: {
      label: 'Optimism',
      chain_symbol: 'ETH',
      type: 'token',
      token_type: 'ERC20',
      isEVM: true,
      order: 14,
    },
  },
  arbitrum: {
    additional_estimate_gas: 100000n,
    premium: {mainnet: true},
    chain_id: {
      sandbox: 421614,
      production: 42161,
    },
    is_evm: true,
    chain_loader: 'evm',
    free_rpc_urls: {
      mainnet: [
        'https://arbitrum-one-rpc.publicnode.com',
        'https://arbitrum.drpc.org',
      ],
      testnet: ['https://sepolia-rollup.arbitrum.io/rpc'],
    },
    scan: {
      sandbox: 'https://sepolia.arbiscan.io/',
      production: 'https://arbiscan.io',
      txPath: 'tx',
    },
    custom_rpc: {
      label: 'Arbitrum',
      order: 0,
    },
    scan_service: 'etherscan',
    tx_hash_path: 'hash',
    eip_7702: true,
    private_key_list: {
      label: 'Arbitrum',
      order: 1,
    },
    tx_list_limit_100: true,
    wallet_connect: {
      chain_display_name: 'Arbitrum',
      symbol: 'ETH',
    },
    batch_contract: {
      sandbox: '0x5e6b29160937A1324d144715D1b8Ed55B75Bf276',
      production: '0x8a553Ae55e699D63896686F0823104C19b021083',
    },
    logo: require('assets/chain_logo/arbitrum.png'),
    add_token: {
      label: 'Arbitrum',
      chain_symbol: 'ETH',
      type: 'token',
      token_type: 'ERC20',
      isEVM: true,
      order: 0,
    },
  },
  optimism_binance_smart_chain: {
    additional_l1_fee_percentage: 30,
    premium: {mainnet: true},
    chain_id: {
      sandbox: 5611,
      production: 204,
    },
    is_evm: true,
    chain_loader: 'evm',
    free_rpc_urls: {
      mainnet: ['https://opbnb-rpc.publicnode.com', 'https://opbnb.drpc.org'],
      testnet: [
        'https://opbnb-testnet-rpc.bnbchain.org',
        'https://opbnb-testnet.drpc.org',
      ],
    },
    scan: {
      sandbox: 'https://opbnb-testnet.bscscan.com',
      production: 'https://opbnb.bscscan.com',
      txPath: 'tx',
    },
    custom_rpc: {
      label: 'Optimism Binance Smart Chain',
      order: 15,
    },
    // Etherscan does not list this network any more: the page sends the user
    // to the explorer.
    tx_list_not_supported: true,
    scan_service: 'etherscan',
    tx_hash_path: 'hash',
    gas_oracle: '0x420000000000000000000000000000000000000F',
    private_key_list: {
      label: 'Optimism Binance Smart Chain',
      order: 26,
    },
    tx_list_limit_100: true,
    wallet_connect: {
      chain_display_name: 'Optimism Binance Smart Chain',
      symbol: 'BNB',
    },
    logo: require('assets/chain_logo/optimism_binance_smart_chain.png'),
    add_token: {
      label: 'Optimism Binance Smart Chain',
      chain_symbol: 'BNB',
      type: 'token',
      token_type: 'BEP20',
      isEVM: true,
      order: 15,
    },
  },
  avalanche: {
    premium: {mainnet: true},
    chain_id: {
      sandbox: 43113,
      production: 43114,
    },
    is_evm: true,
    chain_loader: 'evm',
    free_rpc_urls: {
      mainnet: [
        'https://avalanche-c-chain-rpc.publicnode.com',
        'https://avalanche.drpc.org',
      ],
      testnet: [
        'https://avalanche-fuji-c-chain-rpc.publicnode.com',
        'https://endpoints.omniatech.io/v1/avax/fuji/public',
        'https://api.avax-test.network/ext/bc/C/rpc',
      ],
    },
    scan: {
      sandbox: 'https://testnet.snowtrace.io',
      production: 'https://snowtrace.io',
      txPath: 'tx',
    },
    custom_rpc: {
      label: 'Avalanche',
      order: 2,
    },
    scan_service: 'etherscan',
    tx_hash_path: 'hash',
    gas_fee_options: true,
    private_key_list: {
      label: 'Avalanche',
      order: 3,
    },
    tx_list_limit_100: true,
    wallet_connect: {
      chain_display_name: 'Avalanche',
      symbol: 'AVAX',
    },
    logo: require('assets/chain_logo/avalanche.png'),
    add_token: {
      label: 'Avalanche',
      chain_symbol: 'AVAX',
      type: 'token',
      token_type: 'ERC20',
      isEVM: true,
      order: 2,
    },
  },
  fantom: {
    chain_id: {
      sandbox: 4002,
      production: 250,
    },
    is_evm: true,
    chain_loader: 'evm',
    free_rpc_urls: {
      mainnet: [
        'https://fantom-rpc.publicnode.com',
        'https://fantom-rpc.publicnode.com',
        'https://fantom.drpc.org',
      ],
      testnet: ['https://fantom-testnet.drpc.org'],
    },
    scan: {
      sandbox: 'https://testnet.ftmscan.com',
      production: 'https://ftmscan.com',
      txPath: 'tx',
    },
    custom_rpc: {
      label: 'Fantom',
      order: 8,
    },
    // Etherscan does not list this network any more: the page sends the user
    // to the explorer.
    tx_list_not_supported: true,
    scan_service: 'etherscan',
    tx_hash_path: 'hash',
    gas_fee_options: true,
    private_key_list: {
      label: 'Fantom',
      order: 16,
    },
    tx_list_limit_100: true,
    wallet_connect: {
      chain_display_name: 'Fantom',
      symbol: 'FTM',
    },
    logo: require('assets/chain_logo/fantom.png'),
    add_token: {
      label: 'Fantom',
      chain_symbol: 'FTM',
      type: 'token',
      token_type: 'ERC20',
      isEVM: true,
      order: 8,
    },
  },
  gnosis: {
    premium: {mainnet: true},
    chain_id: {
      sandbox: 10200,
      production: 100,
    },
    is_evm: true,
    chain_loader: 'evm',
    free_rpc_urls: {
      mainnet: ['https://gnosis-rpc.publicnode.com', 'https://gnosis.drpc.org'],
      testnet: [
        'https://1rpc.io/gnosis',
        'https://gnosis-chiado-rpc.publicnode.com',
        'https://rpc.chiadochain.net',
      ],
    },
    scan: {
      sandbox: 'https://gnosisscan.io/',
      production: 'https://gnosisscan.io/',
      txPath: 'tx',
    },
    custom_rpc: {
      label: 'Gnosis',
      order: 9,
    },
    scan_service: 'etherscan',
    tx_hash_path: 'hash',
    gas_fee_options: true,
    eip_7702: true,
    private_key_list: {
      label: 'Gnosis',
      order: 18,
    },
    tx_list_limit_100: true,
    wallet_connect: {
      chain_display_name: 'Gnosis',
      symbol: 'XDAI',
    },
    batch_contract: {
      sandbox: '0xe043382036673063D679CBcd8e002063B1E74394',
    },

    logo: require('assets/chain_logo/gnosis.png'),
    add_token: {
      label: 'Gnosis',
      chain_symbol: 'XDAI',
      type: 'token',
      token_type: 'ERC20',
      isEVM: true,
      order: 9,
    },
  },
  viction: {
    fees_by_rpc: true,
    chain_id: {
      sandbox: 89,
      production: 88,
    },
    is_evm: true,
    chain_loader: 'evm',
    free_rpc_urls: {
      mainnet: ['https://viction.drpc.org'],
      testnet: ['https://rpc-testnet.viction.xyz'],
    },
    scan: {
      sandbox: 'https://testnet.vicscan.xyz',
      production: 'https://vicscan.xyz',
      txPath: 'tx',
    },
    scan_api_url: {
      sandbox: 'https://scan-api-testnet.viction.xyz',
      production: 'https://vicscan.xyz',
    },
    custom_rpc: {
      label: 'Viction',
      order: 19,
    },
    scan_service: 'vicscan',
    tx_hash_path: 'hash',
    // The nodes have no base fee and no eth_feeHistory: legacy transactions.
    eip_1559_not_supported: true,
    private_key_list: {
      label: 'Viction',
      order: 35,
    },
    tx_list_limit_100: true,
    wallet_connect: {
      chain_display_name: 'Viction',
      symbol: 'VIC',
    },
    logo: require('assets/chain_logo/viction.png'),
    add_token: {
      label: 'Viction',
      chain_symbol: 'VIC',
      type: 'token',
      token_type: 'ERC20',
      isEVM: true,
      order: 21,
    },
  },
  zksync: {
    chain_id: {
      sandbox: 300,
      production: 324,
    },
    is_evm: true,
    chain_loader: 'evm',
    free_rpc_urls: {
      mainnet: ['https://zksync.drpc.org', 'https://rpc.ankr.com/zksync_era'],
      testnet: [
        'https://zksync-sepolia.drpc.org',
        'https://endpoints.omniatech.io/v1/zksync-era/sepolia/public',
      ],
    },
    scan: {
      sandbox: 'https://sepolia.explorer.zksync.io',
      production: 'https://explorer.zksync.io',
      txPath: 'tx',
    },
    custom_rpc: {
      label: 'zkSync Era',
      order: 20,
    },
    // Etherscan does not list this network any more: the page sends the user
    // to the explorer.
    tx_list_not_supported: true,
    scan_service: 'etherscan',
    tx_hash_path: 'hash',
    private_key_list: {
      label: 'zkSync Era',
      order: 36,
    },
    tx_list_limit_100: true,
    wallet_connect: {
      chain_display_name: 'zkSync Era',
      symbol: 'ETH',
    },
    logo: require('assets/chain_logo/zksync.png'),
    add_token: {
      label: 'zkSync Era',
      chain_symbol: 'ETH',
      type: 'token',
      token_type: 'ERC20',
      isEVM: true,
      order: 22,
    },
  },
  linea: {
    premium: {mainnet: true},
    chain_id: {
      sandbox: 59141,
      production: 59144,
    },
    is_evm: true,
    chain_loader: 'evm',
    free_rpc_urls: {
      mainnet: ['https://linea-rpc.publicnode.com', 'https://linea.drpc.org'],
      testnet: [
        'https://rpc.sepolia.linea.build',
        'https://linea-sepolia.drpc.org',
      ],
    },
    scan: {
      sandbox: 'https://sepolia.lineascan.build',
      production: 'https://lineascan.build',
      txPath: 'tx',
    },
    custom_rpc: {
      label: 'Linea',
      order: 13,
    },
    scan_service: 'etherscan',
    tx_hash_path: 'hash',
    gas_fee_options: true,
    private_key_list: {
      label: 'Linea',
      order: 23,
    },
    tx_list_limit_100: true,
    wallet_connect: {
      chain_display_name: 'Linea',
      symbol: 'ETH',
    },
    logo: require('assets/chain_logo/linea.png'),
    add_token: {
      label: 'Linea',
      chain_symbol: 'ETH',
      type: 'token',
      token_type: 'ERC20',
      isEVM: true,
      order: 13,
    },
  },
  ethereum_classic: {
    fees_by_rpc: true,
    chain_id: {
      sandbox: 61,
      production: 61,
    },
    is_evm: true,
    chain_loader: 'evm',
    free_rpc_urls: {
      mainnet: ['https://0xrpc.io/etc', 'https://geth-at.etc-network.info'],
      testnet: [
        'https://etc.etcdesktop.com',
        'https://rpc.etcinscribe.com',
        'https://geth-at.etc-network.info',
        'https://etc.rivet.link',
      ],
    },
    scan: {
      sandbox: 'https://etc.blockscout.com',
      production: 'https://etc.blockscout.com',
      txPath: 'tx',
    },
    custom_rpc: {
      label: 'Ethereum Classic',
      order: 6,
    },
    scan_service: 'ethereum_classic',
    tx_hash_path: 'hash',
    eip_1559_not_supported: true,
    private_key_list: {
      label: 'Ethereum Classic',
      order: 14,
    },
    wallet_connect: {
      chain_display_name: 'Ethereum Classic',
      symbol: 'ETC',
    },
    logo: require('assets/chain_logo/ethereum_classic.png'),
    add_token: {
      label: 'Ethereum Classic',
      chain_symbol: 'ETC',
      type: 'token',
      token_type: 'ERC20',
      isEVM: true,
      order: 6,
    },
  },
  ethereum_pow: {
    fees_by_rpc: true,
    scan_only: true,
    chain_id: {
      sandbox: 10001,
      production: 10001,
    },
    is_evm: true,
    chain_loader: 'evm',
    free_rpc_urls: {
      mainnet: ['https://mainnet.ethereumpow.org'],
      testnet: ['https://mainnet.ethereumpow.org'],
    },
    scan: {
      sandbox: 'https://www.oklink.com/ethw',
      production: 'https://www.oklink.com/ethw',
      txPath: 'tx',
    },
    custom_rpc: {
      label: 'EthereumPoW',
      order: 7,
    },
    scan_service: 'ethereum_pow',
    tx_hash_path: 'hash',
    eip_1559_not_supported: true,
    private_key_list: {
      label: 'EthereumPoW',
      order: 15,
    },
    wallet_connect: {
      chain_display_name: 'EthereumPoW',
      symbol: 'ETC',
    },
    logo: require('assets/chain_logo/ethereum_pow.png'),
    add_token: {
      label: 'EthereumPoW',
      chain_symbol: 'ETHW',
      type: 'token',
      token_type: 'ERC20',
      isEVM: true,
      order: 7,
    },
  },
  kava: {
    fees_by_rpc: true,
    chain_id: {
      sandbox: 2221,
      production: 2222,
    },
    is_evm: true,
    chain_loader: 'evm',
    free_rpc_urls: {
      mainnet: ['https://kava-evm-rpc.publicnode.com', 'https://kava.drpc.org'],
      testnet: ['https://kava-testnet.drpc.org', 'https://evm.testnet.kava.io'],
    },
    scan: {
      sandbox: 'https://testnet.kavascan.io/',
      production: 'https://kavascan.com/',
      txPath: 'tx',
    },
    custom_rpc: {
      label: 'Kava',
      order: 12,
    },
    tx_hash_path: 'hash',
    eip_1559_not_supported: true,
    private_key_list: {
      label: 'Kava',
      order: 22,
    },
    tx_list_not_supported: true,
    wallet_connect: {
      chain_display_name: 'Kava',
      symbol: 'KAVA',
    },
    logo: require('assets/chain_logo/kava.png'),
    add_token: {
      label: 'Kava',
      chain_symbol: 'KAVA',
      type: 'token',
      token_type: 'ERC20',
      isEVM: true,
      order: 12,
    },
  },
  ink: {
    fees_by_rpc: true,
    additional_l1_fee_percentage: 30,
    premium: {mainnet: true},
    chain_id: {
      sandbox: 763373,
      production: 57073,
    },
    is_evm: true,
    chain_loader: 'evm',
    free_rpc_urls: {
      mainnet: [
        'https://rpc-qnd.inkonchain.com',
        'https://rpc-gel.inkonchain.com',
      ],
      testnet: ['https://rpc-gel-sepolia.inkonchain.com'],
    },
    scan: {
      sandbox: 'https://explorer-sepolia.inkonchain.com/',
      production: 'https://explorer.inkonchain.com/',
      txPath: 'tx',
    },
    scan_api_url: {
      sandbox: 'https://explorer-sepolia.inkonchain.com',
      production: 'https://explorer.inkonchain.com',
    },
    custom_rpc: {
      label: 'Ink',
      order: 11,
    },
    scan_service: 'ink',
    tx_hash_path: 'hash',
    eip_7702: true,
    gas_oracle: '0x420000000000000000000000000000000000000F',
    private_key_list: {
      label: 'Ink',
      order: 21,
    },
    wallet_connect: {
      chain_display_name: 'Ink',
      symbol: 'ETH',
    },
    batch_contract: {
      sandbox: '0x478B9e8E6b99b364c8535F3f8ED435d44DECAB9b',
    },
    logo: require('assets/chain_logo/ink.png'),
    add_token: {
      label: 'Ink',
      chain_symbol: 'ETH',
      type: 'token',
      token_type: 'ERC20',
      isEVM: true,
      order: 11,
    },
  },
  sei: {
    premium: {mainnet: true},
    chain_id: {
      sandbox: 1328,
      production: 1329,
    },
    is_evm: true,
    chain_loader: 'evm',
    free_rpc_urls: {
      mainnet: ['https://sei.drpc.org'],
      testnet: [
        'https://evm-rpc-testnet.sei-apis.com',
        'https://sei-testnet-public.nodies.app',
      ],
    },
    scan: {
      sandbox: 'https://testnet.seiscan.io',
      production: 'https://seiscan.io',
      txPath: 'tx',
    },
    custom_rpc: {
      label: 'Sei',
      order: 18,
    },
    scan_service: 'etherscan',
    tx_hash_path: 'hash',
    private_key_list: {
      label: 'Sei',
      order: 29,
    },
    tx_list_limit_100: true,
    wallet_connect: {
      chain_display_name: 'Sei',
      symbol: 'SEI',
    },
    logo: require('assets/chain_logo/sei.png'),
    add_token: {
      label: 'SEI',
      chain_symbol: 'SEI',
      type: 'token',
      token_type: 'ERC20',
      isEVM: true,
      order: 18,
    },
  },
  hyperliquid: {
    chain_id: {
      sandbox: 998,
      production: 999,
    },
    is_evm: true,
    chain_loader: 'evm',
    free_rpc_urls: {
      mainnet: [
        'https://rpc.hyperliquid.xyz/evm',
        'https://hyperliquid-json-rpc.stakely.io',
        'https://hyperliquid.drpc.org',
        'https://rpc.hypurrscan.io',
      ],
      testnet: ['https://rpc.hyperliquid-testnet.xyz/evm'],
    },
    scan: {
      sandbox: 'https://hyperevmscan.io/',
      production: 'https://hyperevmscan.io/',
      txPath: 'tx',
    },
    custom_rpc: {
      label: 'Hyperliquid',
      order: 10,
    },
    scan_service: 'etherscan',
    tx_hash_path: 'hash',
    private_key_list: {
      label: 'Hyperliquid',
      order: 20,
    },
    wallet_connect: {
      chain_display_name: 'Hyperliquid',
      symbol: 'HYPE',
    },
    add_token: {
      label: 'Hyperliquid',
      chain_symbol: 'HYPE',
      type: 'token',
      token_type: 'ERC20',
      isEVM: true,
      order: 10,
    },
  },
  robinhood: {
    chain_id: {
      sandbox: 46630,
      production: 4663,
    },
    is_evm: true,
    chain_loader: 'evm',
    premium: {
      mainnet: true,
    },
    free_rpc_urls: {
      mainnet: ['https://rpc.mainnet.chain.robinhood.com'],
      testnet: [
        'https://rpc.testnet.chain.robinhood.com',
        'https://robinhood-testnet.drpc.org',
      ],
    },
    scan: {
      sandbox: 'https://explorer.testnet.chain.robinhood.com',
      production: 'https://robinhoodchain.blockscout.com',
      txPath: 'tx',
    },
    custom_rpc: {
      label: 'Robinhood',
      order: 17,
    },
    scan_service: 'blockscout',
    tx_hash_path: 'hash',
    tx_list_limit_100: true,
    wallet_connect: {
      chain_display_name: 'Robinhood',
      symbol: 'ETH',
    },
    logo: require('assets/chain_logo/robinhood.webp'),
    add_token: {
      label: 'Robinhood',
      chain_symbol: 'ETH',
      type: 'token',
      token_type: 'ERC20',
      isEVM: true,
      order: 17,
    },
  },
  tron: {
    premium: {mainnet: true, testnet: true},
    supported: true,
    chain_loader: 'tron',
    rpc_urls: {
      solidity_node: {
        mainnet: 'https://api.trongrid.io',
        testnet: 'https://nile.trongrid.io',
      },
      event_server: {
        mainnet: 'https://api.trongrid.io',
        testnet: 'https://nile.trongrid.io',
      },
      full_host: {
        mainnet: 'https://api.trongrid.io',
        testnet: 'https://nile.trongrid.io',
      },
    },
    scan: {
      sandbox: 'https://nile.tronscan.org/#',
      production: 'https://tronscan.org/#',
      txPath: 'transaction',
    },
    tx_hash_path: 'txid',
    derive_index: 4,
    derivation_paths: [
      {
        label: "Ledger (m/44'/195'/1'/0/0)",
        value: "m/44'/195'/1'/0/0",
      },
    ],
    custom_derivation: {
      Ledger: j => `m/44'/195'/${j}'/0/0`,
    },
    derive_address: true,
    private_key_list: {
      label: 'Tron',
      order: 34,
    },
    token_contracts: {
      sandbox: {},
      production: {USDT: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'},
    },
    staking_keys: ['trx'],
    staking_resources: [
      {
        label: 'BANDWIDTH',
        value: 'BANDWIDTH',
      },
      {
        label: 'ENERGY',
        value: 'ENERGY',
      },
    ],
    unstaking_button: true,
    vote_button: true,
    memo_support: true,
    wallet_connect: {
      chain_display_name: 'Tron',
      symbol: 'TRX',
    },
    wallet_connect_key: {
      sandbox: 'tron:0xcd8690dc',
      production: 'tron:0x2b6653dc',
    },
    logo: require('assets/chain_logo/tron.png'),
    add_token: {
      label: 'Tron',
      chain_symbol: 'TRX',
      type: 'token',
      token_type: 'TRC20',
      order: 20,
    },
  },
  solana: {
    premium: {mainnet: true, testnet: true},
    supported: true,
    chain_loader: 'solana',
    free_rpc_urls: {
      mainnet: ['https://api.mainnet-beta.solana.com'],
      testnet: ['https://api.devnet.solana.com'],
    },
    scan: {
      sandbox: 'https://solscan.io',
      production: 'https://solscan.io',
      txPath: 'tx',
      sandboxQueryParam: 'cluster=devnet',
    },
    derive_index: 3,
    derivation_paths: [
      {
        label: "Ledger (m/44'/501'/1')",
        value: "m/44'/501'/1'",
      },
    ],
    custom_derivation: {
      Ledger: j => `m/44'/501'/${j}'`,
    },
    derive_address: true,
    private_key_list: {
      label: 'Solana',
      order: 30,
    },
    staking_keys: ['sol'],
    staking_validators_screen: true,
    epoch_time: true,
    memo_support: true,
    wallet_connect: {
      chain_display_name: 'Solana',
      symbol: 'SOL',
    },
    wallet_connect_key: {
      sandbox: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1',
      production: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
    },
    stake_wiz_base_url: 'https://api.stakewiz.com',
    rpc_contract_chain_id: {
      sandbox: 103,
      production: 101,
    },
    logo: require('assets/chain_logo/solana.png'),
    add_token: {
      label: 'Solana',
      chain_symbol: 'SOL',
      type: 'token',
      token_type: 'SPL20',
      order: 19,
    },
  },
  bitcoin: {
    fee_multiplier: {normal: 1.4, recommended: 1.65},
    supported: true,
    is_bitcoin: true,
    chain_loader: 'bitcoin',
    scan: {
      sandbox: 'https://mempool.space/testnet',
      production: 'https://mempool.space',
      txPath: 'tx',
    },
    gas_currency: 'sat/B',
    fees_options: true,
    derivation_paths: [
      {
        label: "Ledger (m/84'/0'/1'/0/0)",
        value: "m/84'/0'/1'/0/0",
      },
    ],
    custom_derivation: {
      Ledger: j => `m/84'/0'/${j}'/0/0`,
    },
    derive_address: true,
    private_key_list: {
      label: 'Bitcoin Native Segwit',
      order: 8,
    },
    wallet_connect: {
      chain_display_name: 'Bitcoin',
      symbol: 'BTC',
    },
    wallet_connect_key: {
      sandbox: 'bip122:000000000933ea01ad0ee984209779ba',
      production: 'bip122:000000000019d6689c085ae165831e93',
    },
    api_base_url: {
      sandbox: 'https://mempool.space/testnet/api',
      production: 'https://mempool.space/api',
    },
  },
  bitcoin_legacy: {
    supported: true,
    is_bitcoin: true,
    chain_loader: 'bitcoin',
    gas_currency: 'sat/B',
    fees_options: true,
    derivation_paths: [
      {
        label: "Ledger (m/44'/0'/1'/0/0)",
        value: "m/44'/0'/1'/0/0",
      },
    ],
    custom_derivation: {
      Ledger: j => `m/44'/0'/${j}'/0/0`,
    },
    derive_address: true,
    private_key_list: {
      label: 'Bitcoin Legacy',
      order: 7,
    },
  },
  bitcoin_segwit: {
    supported: true,
    is_bitcoin: true,
    chain_loader: 'bitcoin',
    gas_currency: 'sat/B',
    fees_options: true,
    derivation_paths: [
      {
        label: "Ledger (m/49'/0'/1'/0/0)",
        value: "m/49'/0'/1'/0/0",
      },
    ],
    custom_derivation: {
      Ledger: j => `m/49'/0'/${j}'/0/0`,
    },
    derive_address: true,
    private_key_list: {
      label: 'Bitcoin Segwit',
      order: 9,
    },
  },
  bitcoin_taproot: {
    supported: true,
    is_bitcoin: true,
    chain_loader: 'bitcoin',
    gas_currency: 'sat/B',
    fees_options: true,
    derivation_paths: [
      {
        label: "Ledger (m/86'/0'/1'/0/0)",
        value: "m/86'/0'/1'/0/0",
      },
    ],
    custom_derivation: {
      Ledger: j => `m/86'/0'/${j}'/0/0`,
    },
    derive_address: true,
    private_key_list: {
      label: 'Bitcoin Taproot',
      order: 10,
    },
  },
  bitcoin_lightning: {
    supported: true,
    chain_loader: 'lightning',
    private_key_not_supported: true,
    unclaim_deposit: true,
  },
  litecoin: {
    fee_multiplier: {normal: 1.4, recommended: 1.65},
    supported: true,
    is_litecoin: true,
    chain_loader: 'doge_ltc',
    scan: {
      sandbox: 'https://blockchair.com/litecoin',
      production: 'https://blockchair.com/litecoin',
      txPath: 'transaction',
    },
    gas_currency: 'lit/B',
    fees_options: true,
    private_key_list: {
      label: 'Litecoin',
      order: 24,
    },
    network_string: {
      messagePrefix: '\x18Litecoin Signed Message:\n',
      bech32: 'ltc',
      bip32: {
        public: 0x019da462,
        private: 0x019d9cfe,
      },
      pubKeyHash: 0x30,
      scriptHash: 0x32,
      wif: 0xb0,
    },
  },
  dogecoin: {
    fee_multiplier: {normal: 1.4, recommended: 1.65},
    supported: true,
    chain_loader: 'doge_ltc',
    scan: {
      sandbox: 'https://blockchair.com/dogecoin',
      production: 'https://blockchair.com/dogecoin',
      txPath: 'transaction',
    },
    gas_currency: 'sat/B',
    fees_options: true,
    private_key_list: {
      label: 'Dogecoin',
      order: 12,
    },
    network_string: {
      messagePrefix: '\x19Dogecoin Signed Message:\n',
      // Dogecoin has no segwit: money sent to a doge1… address would be lost.
      bech32: '',
      bip32: {
        public: 0x02facafd,
        private: 0x02fac398,
      },
      pubKeyHash: 0x1e,
      scriptHash: 0x16,
      wif: 0x9e,
    },
  },
  bitcoin_cash: {
    fee_multiplier: {normal: 1.4, recommended: 1.65},
    supported: true,
    chain_loader: 'doge_ltc',
    scan: {
      sandbox: 'https://blockchair.com/bitcoin-cash',
      production: 'https://blockchair.com/bitcoin-cash',
      txPath: 'transaction',
    },
    gas_currency: 'sat/B',
    fees_options: true,
    private_key_list: {
      label: 'Bitcoin Cash',
      order: 6,
    },
    network_string: {
      messagePrefix: '\x18BitcoinCash Signed Message:\n',
      // No segwit here either: bitcoincash1… would be lost money.
      bech32: '',
      bip32: {
        private: 0x0488ade4,
        public: 0x0488b21e,
      },
      pubKeyHash: 0x00,
      scriptHash: 0x05,
      wif: 0x80,
    },
  },
  cosmos: {
    supported: true,
    chain_loader: 'cosmos',
    rpc_urls: {
      default: {
        mainnet: 'https://cosmos-rpc.publicnode.com:443',
        testnet: 'https://cosmos-testnet-rpc.itrocket.net',
      },
      rest: {
        mainnet: 'https://cosmos-rest.publicnode.com',
        testnet: 'https://cosmos-testnet-api.polkachu.com',
      },
    },
    scan: {
      sandbox: 'https://www.mintscan.io',
      production: 'https://www.mintscan.io',
      txPath: 'cosmos/tx',
    },
    private_key_list: {
      label: 'Cosmos',
      order: 11,
    },
    wallet_connect: {
      chain_display_name: 'Cosmos',
      symbol: 'ATOM',
    },
    wallet_connect_key: {
      sandbox: 'cosmos:provider',
      production: 'cosmos:cosmoshub-4',
    },
    memo_support: true,
    rest_base_url: 'https://cosmos-rest.publicnode.com',
    logo: require('assets/chain_logo/cosmos.png'),
  },
  polkadot: {
    // Premium RPC goes through the secure-rpc proxy (/rpc/polkadot). Subscan
    // shares that route and is told apart by the x-rpc-type: scan header,
    // which scan_only makes the axios adapter add; plain fetch never sets it.
    // DOT lives on Asset Hub since the relay-chain migration, so the proxy's
    // scan upstream is assethub-polkadot.api.subscan.io and `scan` below is
    // the matching explorer: history, tx details and links all read the same
    // chain the balances and transfers use.

    premium: {mainnet: true, testnet: true},
    scan_only: true,
    supported: true,
    chain_loader: 'polkadot',
    rpc_urls: {
      default: {
        mainnet: 'https://dot-rpc.stakeworld.io/assethub',
        testnet: 'https://dot-rpc.stakeworld.io/assethub',
      },
    },
    // Polkadot balances live on Asset Hub; these are public Asset Hub HTTPS
    // JSON-RPC endpoints used when the proxy is unavailable.
    free_rpc_urls: {
      mainnet: [
        'https://dot-rpc.stakeworld.io/assethub',
        'https://polkadot-asset-hub-rpc.polkadot.io',
        'https://statemint.api.onfinality.io/public',
        'https://asset-hub-polkadot-rpc.n.dwellir.com',
      ],
      testnet: [
        'https://dot-rpc.stakeworld.io/assethub',
        'https://polkadot-asset-hub-rpc.polkadot.io',
        'https://statemint.api.onfinality.io/public',
        'https://asset-hub-polkadot-rpc.n.dwellir.com',
      ],
    },
    scan: {
      sandbox: 'https://assethub-polkadot.subscan.io',
      production: 'https://assethub-polkadot.subscan.io',
      txPath: 'extrinsic',
    },
    private_key_list: {
      label: 'Polkadot',
      order: 27,
    },
    wallet_connect: {
      chain_display_name: 'Polkadot',
      symbol: 'DOT',
    },
    wallet_connect_key: {
      sandbox: 'polkadot:68d56f15f85d3136970ec16946040bc1',
      production: 'polkadot:68d56f15f85d3136970ec16946040bc1',
    },
  },
  tezos: {
    supported: true,
    chain_loader: 'tezos',
    rpc_urls: {
      default: {
        mainnet: 'https://rpc.tzkt.io/mainnet',
        testnet: 'https://rpc.shadownet.teztnets.com',
      },
    },
    scan: {
      sandbox: 'https://shadownet.tzkt.io',
      production: 'https://tzkt.io',
      txPath: '',
    },
    tx_hash_path: 'opHash',
    private_key_list: {
      label: 'Tezos',
      order: 32,
    },
    wallet_connect: {
      chain_display_name: 'Tezos',
      symbol: 'XTZ',
    },
    wallet_connect_key: {
      sandbox: 'tezos:testnet',
      production: 'tezos:mainnet',
    },
    api_base_url: {
      sandbox: 'https://api.shadownet.tzkt.io',
      production: 'https://api.tzkt.io',
    },
    logo: require('assets/chain_logo/tezos.png'),
  },
  thorchain: {
    supported: true,
    chain_loader: 'thorchain',
    // Read as thorchain_api / thorchain_midgard / thorchain_rpc, so the
    // backend RPC list can replace them. THORChain has no public testnet.
    rpc_urls: {
      api: {
        mainnet: 'https://gateway.liquify.com/chain/thorchain_api',
        testnet: 'https://gateway.liquify.com/chain/thorchain_api',
      },
      midgard: {
        mainnet: 'https://gateway.liquify.com/chain/thorchain_midgard',
        testnet: 'https://gateway.liquify.com/chain/thorchain_midgard',
      },
      rpc: {
        mainnet: 'https://gateway.liquify.com/chain/thorchain_rpc',
        testnet: 'https://gateway.liquify.com/chain/thorchain_rpc',
      },
    },
    scan: {
      sandbox: 'https://viewblock.io/thorchain',
      production: 'https://viewblock.io/thorchain',
      txPath: 'tx',
    },
    memo_support: true,
  },
  stellar: {
    supported: true,
    chain_loader: 'stellar',
    rpc_urls: {
      default: {
        mainnet: 'https://horizon.stellar.org',
        testnet: 'https://horizon-testnet.stellar.org',
      },
    },
    scan: {
      sandbox: 'https://testnet.stellarchain.io',
      production: 'https://stellarchain.io',
      txPath: 'transactions',
    },
    private_key_list: {
      label: 'Stellar',
      order: 31,
    },
    wallet_connect: {
      chain_display_name: 'Stellar',
      symbol: 'XLM',
    },
    wallet_connect_key: {
      sandbox: 'stellar:testnet',
      production: 'stellar:pubnet',
    },
    memo_support: true,
    logo: require('assets/chain_logo/stellar.png'),
  },
  ripple: {
    supported: true,
    chain_loader: 'ripple',
    rpc_urls: {
      default: {
        mainnet: 'wss://xrplcluster.com',
        testnet: 'wss://s.altnet.rippletest.net:51233',
      },
      rest: {
        mainnet: 'https://xrplcluster.com',
        testnet: 'https://testnet.xrpl-labs.com',
      },
    },
    scan: {
      sandbox: 'https://testnet.xrpl.org',
      production: 'https://livenet.xrpl.org',
      txPath: 'transactions',
    },
    tx_hash_path: 'result.hash',
    private_key_not_supported: true,
    memo_support: true,
    wallet_connect: {
      chain_display_name: 'Ripple',
      symbol: 'XRP',
    },
    wallet_connect_key: {
      sandbox: 'xrpl:1',
      production: 'xrpl:0',
    },
    logo: require('assets/chain_logo/ripple.png'),
  },
  ton: {
    premium: {mainnet: true, testnet: true},
    supported: true,
    chain_loader: 'ton',
    rpc_urls: {
      default: {
        mainnet: 'https://toncenter.com/api/v2/jsonRPC',
        testnet: 'https://testnet.toncenter.com/api/v2/jsonRPC',
      },
    },
    scan: {
      sandbox: 'https://testnet.tonscan.org',
      production: 'https://tonscan.org',
      txPath: 'tx',
    },
    tx_hash_path: 'hash',
    private_key_list: {
      label: 'Ton',
      order: 33,
    },
    wallet_connect: {
      chain_display_name: 'TON',
      symbol: 'TON',
    },
    wallet_connect_key: {
      sandbox: 'ton:-3',
      production: 'ton:-239',
    },
    memo_support: true,
    logo: require('assets/chain_logo/ton.png'),
  },
  aptos: {
    supported: true,
    chain_loader: 'aptos',
    rpc_urls: {
      default: {
        mainnet: 'https://fullnode.mainnet.aptoslabs.com/v1',
        testnet: 'https://fullnode.testnet.aptoslabs.com/v1',
      },
    },
    scan: {
      sandbox: 'https://explorer.aptoslabs.com',
      production: 'https://explorer.aptoslabs.com',
      txPath: 'txn',
      sandboxQueryParam: 'network=testnet',
    },
    private_key_list: {
      label: 'Aptos',
      order: 0,
    },
    wallet_connect: {
      chain_display_name: 'Aptos',
      symbol: 'APT',
    },
    wallet_connect_key: {
      sandbox: 'aptos:2',
      production: 'aptos:1',
    },
    tx_list_not_supported: true,
    logo: require('assets/chain_logo/aptos.png'),
  },
  hedera: {
    supported: true,
    chain_loader: 'hedera',
    scan: {
      sandbox: 'https://hashscan.io/testnet',
      production: 'https://hashscan.io/mainnet',
      txPath: 'transaction',
    },
    // HederaChain.send returns the mirror-node style id `0.0.N-sec-nanos`,
    // the same form the tx history uses for links.
    tx_hash_path: 'transactionId',
    private_key_list: {
      label: 'Hedera',
      order: 19,
    },
    wallet_connect: {
      chain_display_name: 'Hedera',
      symbol: 'HBAR',
    },
    wallet_connect_key: {
      sandbox: 'hedera:testnet',
      production: 'hedera:mainnet',
    },
    // Hedera's EVM layer (JSON-RPC relay). Only WalletConnect's eip155
    // namespace uses it, on the same coin and ECDSA key; balances and history
    // stay on the mirror node. Not `is_evm`: Hedera remains a native chain.
    chain_id: {
      sandbox: 296,
      production: 295,
    },
    free_rpc_urls: {
      mainnet: ['https://mainnet.hashio.io/api'],
      testnet: ['https://testnet.hashio.io/api'],
    },
    fees_by_rpc: true,
    wallet_connect_evm: {
      chain_display_name: 'Hedera EVM',
    },
    memo_support: true,
    api_base_url: {
      sandbox: 'https://testnet.mirrornode.hedera.com',
      production: 'https://mainnet.mirrornode.hedera.com',
    },
  },
  cardano: {
    scan_only: true,
    supported: true,
    chain_loader: 'cardano',
    scan: {
      sandbox: 'https://cardanoscan.io',
      production: 'https://cardanoscan.io',
      txPath: 'transaction',
    },
    private_key_not_supported: true,
  },
  filecoin: {
    supported: true,
    chain_loader: 'filecoin',
    free_rpc_urls: {
      mainnet: [
        'https://api.node.glif.io/rpc/v0',
        'https://filecoin.chainup.net/rpc/v1',
      ],
      testnet: [
        'https://api.calibration.node.glif.io/rpc/v0',
        'https://filecoin-calibration.chainup.net/rpc/v1',
      ],
    },
    scan: {
      sandbox: 'https://calibration.filscan.io/en',
      production: 'https://filscan.io/en',
      txPath: 'message',
    },
    api_base_url: {
      sandbox: 'https://api-cali.filscan.io/api/v1',
      production: 'https://api-v2.filscan.io/api/v1',
    },
    private_key_list: {
      label: 'Filecoin',
      order: 17,
    },
  },
  arc: {
    premium: {mainnet: true},
    chain_id: {
      sandbox: 5042002,
      production: 5042,
    },
    is_evm: true,
    chain_loader: 'evm',
    free_rpc_urls: {
      mainnet: ['https://rpc.mainnet.arc.io'],
      testnet: [
        'https://rpc.testnet.arc.network',
        'https://arc-testnet.drpc.org',
      ],
    },
    scan: {
      sandbox: 'https://explorer.testnet.arc.io',
      production: 'https://explorer.arc.io',
      txPath: 'tx',
    },
    custom_rpc: {
      label: 'Arc',
      order: 1,
    },
    scan_service: 'etherscan',
    tx_hash_path: 'hash',
    tx_list_limit_100: true,
    private_key_list: {
      label: 'Arc',
      order: 2,
    },
    wallet_connect: {
      chain_display_name: 'Arc',
      symbol: 'USDC',
    },
    logo: require('assets/chain_logo/arc.jpg'),
    add_token: {
      label: 'Arc',
      chain_symbol: 'USDC',
      type: 'token',
      token_type: 'ERC20',
      isEVM: true,
      order: 1,
    },
  },
  // `supported` was iOS-only while signing went through a native WalletCore
  // bridge (removed; see git history for the old signZcashTransaction
  // native method). ZcashChain.js builds and signs v5 Zcash transactions
  // itself in pure JS (WalletCore's native Zcash signer was found to
  // produce cryptographically invalid signatures), so the only native
  // requirement is address/key derivation, which android/.../coins/
  // ZcashCoin.java now provides too (mirrors ios/ZcashCoin.swift).
  zcash: {
    supported: true,
    chain_loader: 'zcash',
    scan: {
      sandbox: 'https://testnet.cipherscan.app',
      production: 'https://cipherscan.app',
      txPath: 'tx',
    },
    // ZecBlock /v1 API (successor of the deprecated Cipherscan API hosts).
    zecblock_api_url: {
      sandbox: 'https://api.testnet.zecblock.com/v1',
      production: 'https://api.zecblock.com/v1',
    },
    // Unlike Bitcoin's sat/vByte, ZIP-317's marginal fee is a network-defined
    // *minimum*, not a congestion-driven market rate -- so `recommended`
    // defaults to exactly 1x (today's unchanged fee) rather than Bitcoin's
    // 1.65x, and `normal` is a purely elective higher rate for users who
    // want to overpay. See ZcashChain.js's getEstimateFee/send.
    fee_multiplier: {normal: 1.5, recommended: 1},
    gas_currency: 'zat/action',
    fees_options: true,
    private_key_list: {
      label: 'Zcash',
      order: 35,
    },
    // Network upgrades from NU5 (the first that accepts v5 transactions),
    // oldest first: activation height and consensus branch id (hex, as in
    // ZIP 200). Values from the deployment ZIPs (252, 253, 255, 257, 258, 259,
    // 280). A send signs for the upgrade active at the next block and expires
    // before the next listed one, so add each upgrade here once its ZIP sets
    // the height, before it activates.
    network_upgrades: {
      production: [
        {name: 'NU5', height: 1687104, branchId: 'c2d6d0b4'},
        {name: 'NU6', height: 2726400, branchId: 'c8e71055'},
        {name: 'NU6.1', height: 3146400, branchId: '4dec4df0'},
        {name: 'NU6.2', height: 3364600, branchId: '5437f330'},
        {name: 'NU6.3', height: 3428143, branchId: '37a5165b'},
        {name: 'NU7', height: 3543405, branchId: '77190ad9'},
        {name: 'NU8', height: 3685000, branchId: '42e13092'},
      ],
      sandbox: [
        {name: 'NU5', height: 1842420, branchId: 'c2d6d0b4'},
        {name: 'NU6', height: 2976000, branchId: 'c8e71055'},
        {name: 'NU6.1', height: 3536500, branchId: '4dec4df0'},
        {name: 'NU6.2', height: 4052000, branchId: '5437f330'},
        {name: 'NU6.3', height: 4134000, branchId: '37a5165b'},
        {name: 'NU7', height: 4465026, branchId: '77190ad9'},
        {name: 'NU8', height: 4726000, branchId: '42e13092'},
      ],
    },
  },
};
const forEnv = value => (IS_SANDBOX ? value.sandbox : value.production);
const scanBase = chain_name => forEnv(CHAIN_CONFIG[chain_name].scan);

// Non-chain services also routed through the worker scan proxy (chains carry
// their own `scan_only` flag in CHAIN_CONFIG).
export const SCAN_PROXY_SERVICES = [
  'etherscan',
  'blockscout',
  'coinmarketcap',
  'blockdaemon',
];
export const CHAIN_ID = Object.fromEntries(
  Object.entries(CHAIN_CONFIG)
    .filter(([, cfg]) => cfg.chain_id)
    .map(([chain_name, cfg]) => [chain_name, forEnv(cfg.chain_id)]),
);
// CAIP-2 chain id → the coin that answers for it. A chain with
// `wallet_connect_evm` is reachable under two ids (its native namespace and
// `eip155:<chain_id>`), both served by the same coin and key; `namespace` tells
// the WalletConnect code which account form and executor to use.
const walletConnectChainEntry = (key, chain_name, cfg, chain_display_name) => [
  key,
  {
    chain_display_name,
    chain_name,
    symbol: cfg.wallet_connect.symbol,
    namespace: key.split(':')[0],
  },
];
const WALLET_CONNECT_SUPPORTED_CHAIN = Object.fromEntries(
  Object.entries(CHAIN_CONFIG)
    .filter(([, cfg]) => cfg.wallet_connect)
    .flatMap(([chain_name, cfg]) => {
      const evmKey = () => `eip155:${forEnv(cfg.chain_id)}`;
      const entries = [
        walletConnectChainEntry(
          cfg.wallet_connect_key ? forEnv(cfg.wallet_connect_key) : evmKey(),
          chain_name,
          cfg,
          cfg.wallet_connect.chain_display_name,
        ),
      ];
      if (cfg.wallet_connect_evm) {
        entries.push(
          walletConnectChainEntry(
            evmKey(),
            chain_name,
            cfg,
            cfg.wallet_connect_evm.chain_display_name,
          ),
        );
      }
      return entries;
    }),
);
export const GAS_ORACLE_CONTRACT_ADDRESS = Object.fromEntries(
  Object.entries(CHAIN_CONFIG)
    .filter(([, cfg]) => cfg.gas_oracle)
    .map(([chain_name, cfg]) => [chain_name, cfg.gas_oracle]),
);
export const BATCH_TRANSACTION_CONTRACT_ADDRESS = Object.fromEntries(
  Object.entries(CHAIN_CONFIG)
    .filter(([, cfg]) => cfg.batch_contract && forEnv(cfg.batch_contract))
    .map(([chain_name, cfg]) => [chain_name, forEnv(cfg.batch_contract)]),
);
// Previous batch contract accounts still delegated to it get the revoke notice.
export const OLD_BATCH_CONTRACT_ADDRESS = Object.fromEntries(
  Object.entries(CHAIN_CONFIG)
    .filter(
      ([, cfg]) => cfg.old_batch_contract && forEnv(cfg.old_batch_contract),
    )
    .map(([chain_name, cfg]) => [chain_name, forEnv(cfg.old_batch_contract)]),
);
// The real contract of a token by its ticker. The coin list cannot replace these.
export const TOKEN_CONTRACTS = Object.fromEntries(
  Object.entries(CHAIN_CONFIG)
    .filter(([, cfg]) => cfg.token_contracts)
    .map(([chain_name, cfg]) => [chain_name, forEnv(cfg.token_contracts)]),
);
// Ethereum accounts still delegated to the ethereum old_batch_contract. Home
// asks these accounts to switch it off; no other address is checked.
export const BATCH_DELEGATION_NOTICE_ADDRESSES = [
  '0xbe087db45fceb1b10f9c25249694945c68c3df87',
  '0x8ee0c45568895eecfe106da868a93ec09c6d7e6d',
  '0x980abb9a22485303056f6ab1eea3c79f6fe25430',
  '0x82e4df0e3963a1076c0465066f003a10a76d66fc',
  '0x896f54f95a65aaaa2c406a1efe5ae485813268e5',
];
export const config = {
  BLOCK_CYPHER_BASE_URL: 'https://api.blockcypher.com',
  ETHEREUM_SCAN_BASE_URL: 'https://api.etherscan.io/v2',
  INK_BLOCK_EXPLORER_BASE_URL: forEnv(CHAIN_CONFIG.ink.scan_api_url),

  DOK_WALLET_BASE_URL: process.env.DOK_WALLET_BASE_URL,
  // DOK_WALLET_BASE_URL: 'https://prompt-premium-mullet.ngrok-free.app/dashboard',
  ATTEST_WORKER_BASE_URL: process.env.ATTEST_WORKER_BASE_URL,
  // ATTEST_WORKER_BASE_URL: 'https://prompt-premium-mullet.ngrok-free.app',
  BITCOIN_SCAN_URL: scanBase('bitcoin'),
  BITCOIN_BASE_URL: forEnv(CHAIN_CONFIG.bitcoin.api_base_url),
  get BITCOIN_NETWORK_STRING() {
    const bitcoin = require('bitcoinjs-lib');
    return IS_SANDBOX ? bitcoin?.networks?.testnet : bitcoin?.networks?.mainnet;
  },
  LITECOIN_NETWORK_STRING: CHAIN_CONFIG.litecoin.network_string,
  BITCOIN_CASH_NETWORK: CHAIN_CONFIG.bitcoin_cash.network_string,
  LITECOIN_SCAN_URL: scanBase('litecoin'),
  BITCOIN_CASH_SCAN_URL: scanBase('bitcoin_cash'),
  SOLANA_RPC_CONTRACT_CHAIN_ID: forEnv(
    CHAIN_CONFIG.solana.rpc_contract_chain_id,
  ),
  WALLET_CONNECT_SUPPORTED_CHAIN,
  SOLANA_SCAN_URL: scanBase('solana'),
  get STELLAR_NETWORK() {
    const {Networks} = require('@stellar/stellar-sdk');
    return IS_SANDBOX ? Networks.TESTNET : Networks.PUBLIC;
  },
  STELLAR_SCAN_URL: scanBase('stellar'),
  RIPPLE_SCAN_URL: scanBase('ripple'),
  THORCHAIN_SCAN_URL: scanBase('thorchain'),
  TZKT_API_BASE_URL: forEnv(CHAIN_CONFIG.tezos.api_base_url),
  FILSCAN_API_BASE_URL: forEnv(CHAIN_CONFIG.filecoin.api_base_url),
  TEZOS_SCAN_URL: scanBase('tezos'),
  STAKE_WIZ_BASE_URL: CHAIN_CONFIG.solana.stake_wiz_base_url,
  COSMOS_SCAN_URL: scanBase('cosmos'),
  COSMOS_REST_BASE_URL: CHAIN_CONFIG.cosmos.rest_base_url,
  VICTION_SCAN_API_URL: forEnv(CHAIN_CONFIG.viction.scan_api_url),
  POLKADOT_SCAN_URL: scanBase('polkadot'),
  TON_SCAN_URL: scanBase('ton'),
  TRON_SCAN_URL: scanBase('tron'),
  ETHEREUM_CLASSIC_SCAN_API_URL: scanBase('ethereum_classic'),
  DOGECOIN_NETWORK_STRING: CHAIN_CONFIG.dogecoin.network_string,
  DOGECOIN_SCAN_URL: scanBase('dogecoin'),
  APTOS_SCAN_URL: scanBase('aptos'),
  HEDERA_BASE_URL: forEnv(CHAIN_CONFIG.hedera.api_base_url),
  HEDERA_SCAN_URL: scanBase('hedera'),
  CARDANO_SCAN_URL: scanBase('cardano'),
  FILECOIN_SCAN_URL: scanBase('filecoin'),
  ZCASH_SCAN_URL: scanBase('zcash'),
  // The consensus branch is chosen per send from this table and the chain
  // height; no native change is needed for a new upgrade.
  ZCASH_NETWORK_UPGRADES: forEnv(CHAIN_CONFIG.zcash.network_upgrades),
  ZCASH_ZECBLOCK_API_URL: forEnv(CHAIN_CONFIG.zcash.zecblock_api_url),
};
export const SCAN_URL = Object.fromEntries(
  Object.entries(CHAIN_CONFIG)
    .filter(([, cfg]) => cfg.scan)
    .flatMap(([chain_name, cfg]) => {
      const toEntry = scan => ({
        baseUrl: forEnv(scan),
        txPath: scan.txPath,
        ...(scan.sandboxQueryParam
          ? {
              sandboxQueryParam: scan.sandboxQueryParam,
            }
          : {}),
      });
      if (chain_name === 'polygon') {
        return [
          ['polygon_scan', toEntry(cfg.scan)],
          ['polygon_blockscout', toEntry(cfg.scan_blockscout)],
        ];
      }
      return [[chain_name, toEntry(cfg.scan)]];
    }),
);
export const APP_NAME = process?.env?.APP_NAME || '';
export const isWeb = APP_NAME === 'dokwallet-desktop';

// {dappMethod: ourMethod}
export const WalletConnectMethods = {
  eth_sendTransaction: 'sendRawTransaction',
  eth_signTransaction: 'signRawTransaction',
  personal_sign: 'personalSign',
  eth_sign: 'personalSign',
  eth_signTypedData: 'signTypedData',
  eth_signTypedData_v3: 'signTypedData',
  eth_signTypedData_v4: 'signTypedData',

  solana_signAndSendTransaction: 'sendRawTransaction',
  solana_signTransaction: 'signRawTransaction',
  solana_signMessage: 'signMessage',
  solana_signAllTransactions: 'signAllTransactions',

  ton_sendMessage: 'sendRawTransaction',
  ton_signData: 'signMessage',

  polkadot_signTransaction: 'sendRawTransaction',
  polkadot_signMessage: 'signMessage',

  // Tron's signMessageV2 export is named with a lowercase "m" on TronChain.
  tron_sendTransaction: 'sendRawTransaction',
  tron_signTransaction: 'signRawTransaction',
  tron_signMessage: 'signMessage',

  stellar_signAndSubmitXDR: 'sendRawTransaction',
  stellar_signXDR: 'personalSign',
  stellar_signMessage: 'signMessage',

  xrpl_submitTransaction: 'sendRawTransaction',
  xrpl_signTransaction: 'signRawTransaction',
  xrpl_signMessage: 'signMessage',
  // RippleChain has no submit-only method; this re-signs and submits in one call.

  // HIP-820. hedera_getNodeAddresses is read-only and answered in
  // service/walletconnect.js without opening the modal.
  hedera_signAndExecuteTransaction: 'sendRawTransaction',
  hedera_signMessage: 'signMessage',
  hedera_executeTransaction: 'executeTransaction',
  hedera_signAndExecuteQuery: 'signAndExecuteQuery',

  aptos_signAndSubmitTransaction: 'sendRawTransaction',
  aptos_signTransaction: 'signRawTransaction',
  aptos_signMessage: 'signMessage',

  tezos_send: 'sendRawTransaction',
  tezos_sign: 'signMessage',
  tezos_getAccounts: 'getAccounts',
  // BTC
  sendTransfer: 'sendRawTransaction',
  signMessage: 'signMessage',
  signPsbt: 'signPsbt',
  getAccountAddresses: 'getAccounts',
};

// Methods answered outside WalletConnectMethods: wallet_sendCalls is batched in
// redux/wallets/walletsSlice.js; the others are auto-answered in
// service/walletconnect.js without user interaction.
export const WALLET_CONNECT_SPECIAL_METHODS = [
  'wallet_sendCalls',
  'wallet_addEthereumChain',
  'wallet_switchEthereumChain',
  'wallet_getCapabilities',
  'wallet_getCallsStatus',
  'hedera_getNodeAddresses',
];

// Single source of truth for "can this wallet answer this method". Used to
// reject unsupported session_requests before any UI opens.
export const SUPPORTED_WALLET_CONNECT_METHODS = new Set([
  ...Object.keys(WalletConnectMethods),
  ...WALLET_CONNECT_SPECIAL_METHODS,
]);

export const isSupportedWalletConnectMethod = method =>
  typeof method === 'string' && SUPPORTED_WALLET_CONNECT_METHODS.has(method);

// A method is only answered on its own namespace (eth_* / personal_sign /
// wallet_* on eip155, solana_* on solana, the BTC methods on bip122, …), so
// the review screen and the signer always agree on the chain family.
const EIP155_WALLET_CONNECT_METHODS = new Set([
  'eth_sendTransaction',
  'eth_signTransaction',
  'personal_sign',
  'eth_sign',
  'eth_signTypedData',
  'eth_signTypedData_v3',
  'eth_signTypedData_v4',
  'wallet_sendCalls',
  'wallet_addEthereumChain',
  'wallet_switchEthereumChain',
  'wallet_getCapabilities',
  'wallet_getCallsStatus',
]);
const BIP122_WALLET_CONNECT_METHODS = new Set([
  'sendTransfer',
  'signMessage',
  'signPsbt',
  'getAccountAddresses',
]);
// Namespaces whose methods all carry the namespace as prefix (solana_*, …).
const PREFIXED_WALLET_CONNECT_NAMESPACES = [
  'solana',
  'ton',
  'polkadot',
  'tron',
  'stellar',
  'xrpl',
  'hedera',
  'aptos',
  'tezos',
];

export const isWalletConnectMethodForChain = (method, chainId) => {
  if (!isSupportedWalletConnectMethod(method) || typeof chainId !== 'string') {
    return false;
  }
  const [namespace, reference] = chainId.split(':');
  if (!reference) {
    return false;
  }
  if (namespace === 'eip155') {
    return EIP155_WALLET_CONNECT_METHODS.has(method);
  }
  if (namespace === 'bip122') {
    return BIP122_WALLET_CONNECT_METHODS.has(method);
  }
  return (
    PREFIXED_WALLET_CONNECT_NAMESPACES.includes(namespace) &&
    method.startsWith(`${namespace}_`)
  );
};

const hederaSignerAccountId = params =>
  params?.signerAccountId?.split(':')?.pop();

// Keyed by the raw WalletConnect method strings defined in WalletConnectMethods
// (dok-wallet-blockchain-networks/config/config.js) for the chain-specific request shape.
export const NON_EVM_METHOD_HANDLERS = {
  tron_signMessage: params => ({
    signTypeData: params?.message,
  }),
  solana_signMessage: params => ({
    signTypeData: params?.message,
  }),
  tron_signTransaction: params => ({
    finaltransactionData: params?.transaction?.transaction,
    signTypeData: params?.transaction?.transaction,
  }),
  tron_sendTransaction: params => ({
    finaltransactionData: params?.transaction?.transaction,
    signTypeData: params?.transaction?.transaction,
  }),
  solana_signTransaction: params => ({
    finaltransactionData: params?.transaction,
    signTypeData: params,
  }),
  solana_signAndSendTransaction: params => ({
    finaltransactionData: params?.transaction,
    signTypeData: params,
  }),
  solana_signAllTransactions: params => ({
    finaltransactionData: params?.transactions,
    signTypeData: params,
  }),
  ton_sendMessage: params => ({
    finaltransactionData: params,
    signTypeData: params,
  }),
  ton_signData: params => ({
    signTypeData: params,
  }),
  stellar_signXDR: params => {
    const stellarParams = Array.isArray(params) ? params[0] : params;
    return {
      signTypeData:
        typeof stellarParams === 'string' ? stellarParams : stellarParams?.xdr,
    };
  },
  stellar_signAndSubmitXDR: params => {
    const stellarParams = Array.isArray(params) ? params[0] : params;
    return {
      signTypeData:
        typeof stellarParams === 'string' ? stellarParams : stellarParams?.xdr,
    };
  },
  stellar_signMessage: params => {
    const stellarMessageParams = Array.isArray(params) ? params[0] : params;
    return {
      signTypeData:
        typeof stellarMessageParams === 'string'
          ? stellarMessageParams
          : stellarMessageParams?.message,
    };
  },
  xrpl_signTransaction: params => ({
    finaltransactionData: params,
    signTypeData: params,
  }),
  xrpl_submitTransaction: params => ({
    finaltransactionData: params,
    signTypeData: params,
  }),
  xrpl_signMessage: params => ({
    signTypeData: params?.message,
  }),
  // HIP-820 params carry `signerAccountId` as `hedera:<net>:0.0.N`; the
  // session account for the hedera namespace is `0.0.N`, so compare on that.
  hedera_signAndExecuteTransaction: params => ({
    finaltransactionData: params,
    signTypeData: params,
    expectedSignerAddress: hederaSignerAccountId(params),
  }),
  hedera_executeTransaction: params => ({
    finaltransactionData: params,
    signTypeData: params,
  }),
  hedera_signAndExecuteQuery: params => ({
    finaltransactionData: params,
    signTypeData: params,
    expectedSignerAddress: hederaSignerAccountId(params),
  }),
  hedera_signMessage: params => ({
    signTypeData: params,
    expectedSignerAddress: hederaSignerAccountId(params),
  }),
  aptos_signTransaction: params => ({
    finaltransactionData: params,
    signTypeData: params,
  }),
  aptos_signAndSubmitTransaction: params => ({
    finaltransactionData: params,
    signTypeData: params,
  }),
  aptos_signMessage: params => ({
    signTypeData: params,
  }),
  tezos_sign: params => ({
    finaltransactionData: params,
    signTypeData: params,
  }),
  tezos_send: params => ({
    finaltransactionData: params,
    signTypeData: params,
  }),
  tezos_getAccounts: params => ({
    signTypeData: params,
  }),
  polkadot_signTransaction: params => ({
    finaltransactionData: params,
    signTypeData: params,
  }),
  polkadot_signMessage: params => ({
    // Spec field is `data` (SignerPayloadRaw); older dApps send `message`.
    signTypeData: {
      message: params?.data ?? params?.message,
      type: params?.type,
    },
  }),
  signPsbt: params => ({
    finaltransactionData: params,
    signTypeData: params,
  }),
  sendTransfer: params => ({
    finaltransactionData: params,
    signTypeData: params,
  }),
  getAccountAddresses: params => ({
    signTypeData: params,
  }),
  signMessage: params => ({
    signTypeData: params,
  }),
};

const evmTypedDataRequest = params => ({
  signTypeData: params?.[1],
  expectedSignerAddress: params?.[0],
});

export const EVM_SIGN_REQUEST_HANDLERS = {
  personal_sign: params => ({
    signTypeData: params?.[0],
    expectedSignerAddress: params?.[1],
  }),
  eth_sign: params => ({
    signTypeData: params?.[1],
    expectedSignerAddress: params?.[0],
  }),
  eth_signTypedData: evmTypedDataRequest,
  eth_signTypedData_v3: evmTypedDataRequest,
  eth_signTypedData_v4: evmTypedDataRequest,
};

const NON_EVM_WALET_CONNECT_CHAIN_NAMESPACES = {
  tron: 'tron',
  solana: 'solana',
  ton: 'ton',
  stellar: 'stellar',
  xrpl: 'xrpl',
  polkadot: 'polkadot',
  hedera: 'hedera',
  aptos: 'aptos',
  tezos: 'tezos',
  bip122: 'bip122',
};

// `chainId` is a CAIP-2 id such as `hedera:mainnet` or `eip155:295`.
export const isNonEVMChain = chainId =>
  typeof chainId === 'string' &&
  Boolean(NON_EVM_WALET_CONNECT_CHAIN_NAMESPACES[chainId.split(':')[0]]);
