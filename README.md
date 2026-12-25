# allwallets

Ask your AI about all your crypto wallets at once.

![An AI assistant answering a question about three wallets using allwallets.](docs/demo.png)

<sub>A real answer from Claude, using three well-known public wallets.</sub>

`allwallets` is an MCP server, the standard way to connect tools to an AI app. It covers the wallets you already have in MetaMask, Phantom, or any Bitcoin wallet, and it can only read.

- "How much do I have in total, and where is it?"
- "What did I do last week?"
- "Which apps can still take my tokens?"
- "What was this transaction?"
- "Is this safe to sign?"

It works with public addresses only. It can't sign, send or approve anything, and it refuses private keys and recovery phrases. No account or API key is needed to start.

## Set it up

Needs Node.js 22.18 or later. From a clone of this repository:

```sh
npm install
npm link
allwallets add main 0xYourMetaMaskAddress
allwallets add phantom YourSolanaAddress
allwallets add savings bc1YourBitcoinAddress
allwallets show
```

For a Bitcoin wallet with many addresses, add its extended public key (`xpub`, `ypub` or `zpub`) instead.

**Claude Code**

```sh
claude mcp add allwallets -- allwallets mcp
```

**Other apps on your computer:** set the command to `allwallets` and the argument to `mcp`.

**Web apps:** these need a server they can reach over the internet. There are two ways to run one.

*Just for you.* `allwallets serve` listens on your computer only, and saves an access token in `~/.config/allwallets/config.json`. Put it behind an HTTPS address, then give the app that address, ending in `/mcp`, with the token as a bearer token. On a server, you can set `ALLWALLETS_WALLETS="main=0x…, savings=bc1…"` and `ALLWALLETS_TOKEN` instead of using the file.

*For many people.* The repository can be deployed to [Vercel](https://vercel.com) as it is. Set `ALLWALLETS_SECRET` to a long random value, such as the output of `openssl rand -base64 48`. Each person connects with OAuth and enters the public addresses they want to share. There's no database: the addresses are encrypted into the access key that the person's AI app holds. That also means one key can't be cancelled early. Changing the secret cancels them all.

There's a hosted copy at [allwallets.vercel.app](https://allwallets.vercel.app). Its [connector documentation](docs/connector.md) covers sign-in, tools and limits.

## What it covers

| | Balances | Activity | Approvals | Check before signing |
|---|---|---|---|---|
| Ethereum | ✓ | ✓ | ✓ | ✓ |
| Avalanche | ✓ | ✓ | ✓ | |
| Base, Arbitrum, Optimism, Polygon, BNB Chain | ✓ | with a key | Well-known apps, or all with a key | ✓ |
| Solana | ✓ | ✓ | | |
| Bitcoin | ✓ | ✓ | | |

"With a key" means setting `ETHERSCAN_API_KEY`. Etherscan's free plan doesn't cover every chain. This option follows Etherscan's documented format, but hasn't been tested with a real key.

## Built for an AI to read

- **Missing is never zero.** If a chain can't be reached, the total is marked incomplete and the answer says what's missing.
- **Scam token names are kept out.** Anyone can send you a token named "USDC", or one whose name is an instruction to your AI. On Ethereum-style chains, names come only from [Uniswap's token list](https://tokenlists.org). On Solana, a token needs a reliable price and a one-word name. Everything else is only counted. Error messages written by contracts are left out too.
- **Approvals are live.** Each one is read from the chain when you ask, so revoked ones don't show up.

## Limits

- Staked coins, loans, liquidity positions and NFTs aren't counted.
- On Ethereum-style chains, tokens that aren't on the list don't appear in balances.
- Approvals made with a signature alone, without a transaction, are only found for well-known apps. The search covers your latest 5,000 transactions.
- "No red flags" isn't a guarantee. A contract can behave differently in a simulation.
- Free public services can be slow or refuse requests. You can use your own nodes: `ETHEREUM_RPC_URL`, `BASE_RPC_URL`, `ARBITRUM_RPC_URL`, `OPTIMISM_RPC_URL`, `POLYGON_RPC_URL`, `BNB_RPC_URL`, `AVALANCHE_RPC_URL`, `SOLANA_RPC_URL` and `BITCOIN_API_URL` (an Esplora API).

## Privacy

This is about running it yourself. The hosted version has [its own policy](src/pages.ts).

Your addresses are stored on your computer, in a file only you can read. To answer questions, they're sent to public services: PublicNode, Routescan or Etherscan, Solana's public node, Blockchain.com and mempool.space. Prices come from DefiLlama, which sees which tokens you hold but not your addresses.

Those services could link your addresses to each other and to your internet address, and so could the AI app you use. An extended public key is never sent anywhere, but the addresses made from it are looked up together. To avoid that, use your own nodes.

## Development

```sh
npm test
npm run typecheck
```

The tests don't use the network. Set `ALLWALLETS_DEBUG=1` to see error details.

## License

MIT
