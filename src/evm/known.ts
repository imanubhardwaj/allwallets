// Small, hand-checked lookup tables. Anything not listed is shown as an unlabelled address —
// we'd rather say "a contract" than guess a protocol name.

/** 4-byte selector -> human method name. */
export const SELECTORS: Record<string, string> = {
  "0xa9059cbb": "transfer",
  "0x23b872dd": "transferFrom",
  "0x095ea7b3": "approve",
  "0x39509351": "increaseAllowance",
  "0xa22cb465": "setApprovalForAll",
  "0x42842e0e": "safeTransferFrom",
  "0xb88d4fde": "safeTransferFrom",
  "0xd0e30db0": "deposit",
  "0x2e1a7d4d": "withdraw",
  "0x38ed1739": "swapExactTokensForTokens",
  "0x7ff36ab5": "swapExactETHForTokens",
  "0x18cbafe5": "swapExactTokensForETH",
  "0x8803dbee": "swapTokensForExactTokens",
  "0x414bf389": "exactInputSingle",
  "0xc04b8d59": "exactInput",
  "0x04e45aaf": "exactInputSingle",
  "0xb858183f": "exactInput",
  "0x5ae401dc": "multicall",
  "0xac9650d8": "multicall",
  "0x1f0464d1": "multicall",
  "0x3593564c": "execute",
  "0x24856bc3": "execute",
  "0xa0712d68": "mint",
  "0x40c10f19": "mint",
  "0x1249c58b": "mint",
  "0x379607f5": "claim",
  "0x4e71d92d": "claim",
  "0xe8e33700": "addLiquidity",
  "0xf305d719": "addLiquidityETH",
  "0x0b4c7e4d": "addLiquidity",
  "0x2646478b": "swap (1inch)",
  "0x12aa3caf": "swap (1inch)",
  "0xd5bcb9b5": "swap (1inch)",
  "0x5f575529": "swap (aggregator)",
  "0x1fff991f": "swap (aggregator)",
};

/** Lowercase address -> label, valid on the listed chain ids ("*" = all). Only well-known canonical deployments. */
export const ADDRESS_LABELS: { address: string; label: string; chains: number[] | "*" }[] = [
  { address: "0x7a250d5630b4cf539739df2c5dacb4c659f2488d", label: "Uniswap V2 Router", chains: [1] },
  { address: "0xe592427a0aece92de3edee1f18e0157c05861564", label: "Uniswap V3 Router", chains: [1, 10, 137, 42161] },
  { address: "0x68b3465833fb72a70ecdf485e0e4c7bd8665fc45", label: "Uniswap V3 Router 2", chains: [1, 10, 137, 42161] },
  { address: "0x2626664c2603336e57b271c5c0b26f421741e481", label: "Uniswap V3 Router 2", chains: [8453] },
  { address: "0x3fc91a3afd70395cd496c647d5a6cc9d4b2b7fad", label: "Uniswap Universal Router", chains: [1] },
  { address: "0x6ff5693b99212da76ad316178a184ab56d299b43", label: "Uniswap Universal Router", chains: [8453] },
  { address: "0x1111111254eeb25477b68fb85ed929f73a960582", label: "1inch Router v5", chains: "*" },
  { address: "0x111111125421ca6dc452d289314280a0f8842a65", label: "1inch Router v6", chains: "*" },
  { address: "0x000000000022d473030f116ddee9f6b43ac78ba3", label: "Uniswap Permit2", chains: "*" },
  { address: "0x1e0049783f008a0085193e00003d00cd54003c71", label: "OpenSea", chains: [1, 8453, 42161, 10, 137, 43114] },
  { address: "0xc92e8bdf79f0507f65a392b0ab4667716bfe0110", label: "CoW Swap", chains: [1, 8453, 42161, 137, 56, 43114] },
  { address: "0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2", label: "Aave V3", chains: [1] },
  { address: "0x794a61358d6845594f94dc1db02a252b5b4814ad", label: "Aave V3", chains: [10, 137, 42161, 43114] },
  { address: "0xa238dd80c259a72e81d7e4664a9801593f98d1c5", label: "Aave V3", chains: [8453] },
  { address: "0xdef1c0ded9bec7f1a1670819833240f027b25eff", label: "0x Exchange Proxy", chains: [1, 137, 56, 42161, 43114, 8453] },
  { address: "0x881d40237659c251811cec9c364ef91dc08d300c", label: "MetaMask Swaps", chains: [1] },
  { address: "0xd9e1ce17f2641f24ae83637ab66a2cca9c378b9f", label: "SushiSwap Router", chains: [1] },
  { address: "0x10ed43c718714eb63d5aa57b78b54704e256024e", label: "PancakeSwap V2 Router", chains: [56] },
  { address: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2", label: "WETH", chains: [1] },
  { address: "0x4200000000000000000000000000000000000006", label: "WETH", chains: [8453, 10] },
  { address: "0x82af49447d8a07e3bd95bd0d56f35241523fbab1", label: "WETH", chains: [42161] },
  { address: "0x0000000000000000000000000000000000000000", label: "Null address (mint/burn)", chains: "*" },
  { address: "0x000000000000000000000000000000000000dead", label: "Burn address", chains: "*" },
];

/** Wrapped-native token addresses per chain id, used to understand Deposit/Withdrawal events. */
export const WRAPPED_NATIVE: Record<number, string> = {
  1: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
  10: "0x4200000000000000000000000000000000000006",
  8453: "0x4200000000000000000000000000000000000006",
  42161: "0x82af49447d8a07e3bd95bd0d56f35241523fbab1",
  137: "0x0d500b1d8e8ef31e21c99d1db9a6444d3adf1270",
  56: "0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c",
  43114: "0xb31f66aa3c1e785363f0875a1b74e27b85fd66c7",
};

export function labelFor(address: string, chainId: number): string | null {
  const a = address.toLowerCase();
  const hit = ADDRESS_LABELS.find((x) => x.address === a && (x.chains === "*" || x.chains.includes(chainId)));
  return hit?.label ?? null;
}

/** Canonical stablecoin / WETH contracts. Token symbols are set by the deployer, so we use this to catch lookalikes. */
export const CANONICAL_TOKENS: Record<number, Record<string, string>> = {
  1: { USDC: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", USDT: "0xdac17f958d2ee523a2206206994597c13d831ec7", DAI: "0x6b175474e89094c44da98b954eedeac495271d0f", WETH: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2" },
  8453: { USDC: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", DAI: "0x50c5725949a6f0c72e6c4a641f24049a917db0cb", WETH: "0x4200000000000000000000000000000000000006" },
  42161: { USDC: "0xaf88d065e77c8cc2239327c5edb3a432268e5831", USDT: "0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9", WETH: "0x82af49447d8a07e3bd95bd0d56f35241523fbab1" },
  10: { USDC: "0x0b2c639c533813f4aa9d7837caf62653d097ff85", USDT: "0x94b008aa00579c1307b0ef2c499ad98a8ce58e58", WETH: "0x4200000000000000000000000000000000000006" },
  137: { USDC: "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359", USDT: "0xc2132d05d31c914a87c6611c10748aeb04b58e8f" },
  56: { USDC: "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d", USDT: "0x55d398326f99059ff775485246999027b3197955" },
  43114: { USDC: "0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e", USDT: "0x9702230a8ea53601f5cd2dc00fdbc13d4df4a8c7" },
};
