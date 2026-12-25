export interface Network {
  id: string;
  name: string;
  chainId: number;
  rpcEnv: string;
  defaultRpc: string;
  explorer: string;
  nativeSymbol: string;
  nativePriceId: string;
  priceChain: string;
  /** A token contract that reports the chain's own coin. */
  nativeAlias?: string;
}

export const NETWORKS: Record<string, Network> = {
  ethereum: { id: "ethereum", name: "Ethereum", chainId: 1, rpcEnv: "ETHEREUM_RPC_URL", defaultRpc: "https://ethereum-rpc.publicnode.com", explorer: "https://etherscan.io", nativeSymbol: "ETH", nativePriceId: "coingecko:ethereum", priceChain: "ethereum" },
  base: { id: "base", name: "Base", chainId: 8453, rpcEnv: "BASE_RPC_URL", defaultRpc: "https://base-rpc.publicnode.com", explorer: "https://basescan.org", nativeSymbol: "ETH", nativePriceId: "coingecko:ethereum", priceChain: "base" },
  arbitrum: { id: "arbitrum", name: "Arbitrum One", chainId: 42161, rpcEnv: "ARBITRUM_RPC_URL", defaultRpc: "https://arbitrum-one-rpc.publicnode.com", explorer: "https://arbiscan.io", nativeSymbol: "ETH", nativePriceId: "coingecko:ethereum", priceChain: "arbitrum" },
  optimism: { id: "optimism", name: "Optimism", chainId: 10, rpcEnv: "OPTIMISM_RPC_URL", defaultRpc: "https://optimism-rpc.publicnode.com", explorer: "https://optimistic.etherscan.io", nativeSymbol: "ETH", nativePriceId: "coingecko:ethereum", priceChain: "optimism" },
  polygon: { id: "polygon", name: "Polygon", chainId: 137, rpcEnv: "POLYGON_RPC_URL", defaultRpc: "https://polygon-bor-rpc.publicnode.com", explorer: "https://polygonscan.com", nativeSymbol: "POL", nativePriceId: "coingecko:polygon-ecosystem-token", priceChain: "polygon", nativeAlias: "0x0000000000000000000000000000000000001010" },
  bnb: { id: "bnb", name: "BNB Chain", chainId: 56, rpcEnv: "BNB_RPC_URL", defaultRpc: "https://bsc-rpc.publicnode.com", explorer: "https://bscscan.com", nativeSymbol: "BNB", nativePriceId: "coingecko:binancecoin", priceChain: "bsc" },
  avalanche: { id: "avalanche", name: "Avalanche", chainId: 43114, rpcEnv: "AVALANCHE_RPC_URL", defaultRpc: "https://avalanche-c-chain-rpc.publicnode.com", explorer: "https://snowtrace.io", nativeSymbol: "AVAX", nativePriceId: "coingecko:avalanche-2", priceChain: "avax" },
};

export const isHash = (s: string) => /^0x[0-9a-fA-F]{64}$/.test(s);
export const isAddress = (s: string) => /^0x[0-9a-fA-F]{40}$/.test(s);
export const short = (a: string) => (a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);
