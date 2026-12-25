# Connector documentation

For anyone connecting an AI app to the hosted version of allwallets.

- **Endpoint:** `https://allwallets.vercel.app/mcp` (MCP over Streamable HTTP, no sessions)
- **Sign-in:** OAuth 2.1
- **Purpose:** read public information about crypto wallets the person chooses to share

## Setup

1. Add the endpoint to your app. It finds the sign-in details from `/.well-known/oauth-protected-resource`.
2. The app registers itself at `/register` (dynamic client registration), or asks us for a client ID through [GitHub issues](https://github.com/imanubhardwaj/allwallets/issues).
3. The person enters up to eight public addresses on our page and chooses Connect.

| | |
|---|---|
| Authorization | `/authorize`, with PKCE (S256). Apps with a client secret may leave PKCE out. |
| Token | `/token`, accepting `authorization_code` and `refresh_token` |
| Client authentication | `none`, `client_secret_post` or `client_secret_basic` |
| Scope | `wallets:read`, the only one |
| Lifetimes | Codes 1 minute, access tokens 1 hour, refresh tokens 90 days (a new one comes with each refresh) |

To change the wallets, connect again. To stop, disconnect in the app.

## Testing

No account, password or code is needed. On the connect page, choose **Try with example wallets**. This shares three well-known public wallets with real activity on Ethereum, Solana and Bitcoin, and works with every tool.

## Tools

Every tool is **Read**. None is a write or a sensitive write. They have no side effects: nothing is signed, sent, approved or saved. Each is marked `readOnlyHint: true` and `destructiveHint: false`.

| Tool | Inputs (all optional unless marked) | Returns |
|---|---|---|
| `list_wallets` | None | The names and addresses the person shared |
| `get_portfolio` | `wallet`, `min_usd` | Balances and dollar values, by wallet, chain and coin |
| `get_activity` | `wallet`, `limit` (1 to 50, default 20) | Recent transactions, newest first |
| `list_approvals` | `wallet` | Apps that can still move tokens, and how much is exposed |
| `explain_transaction` | `id` (required), `wallet`, `network` | What a finished transaction did |
| `check_before_signing` | `request` (required), `from`, `network` | What a wallet request would do, from a simulation |

- `wallet` and `from` take a shared wallet's name or any public address. Without `wallet`, every shared wallet is included.
- `network` is one of `ethereum`, `base`, `arbitrum`, `optimism`, `polygon`, `bnb` or `avalanche`.
- `id` is a transaction ID or a block explorer link.
- `request` is JSON: a transaction, an `eth_sendTransaction` or `eth_signTypedData_v4` call, or typed data.

Each answer has readable text, and the same facts as structured data.

## Errors and missing data

- A line starting with `!` says what is missing. A total that starts with `INCOMPLETE` is a minimum, not the full amount.
- If a tool can't answer, it returns `isError: true` with a plain explanation. Trying again is always safe.
- A missing or expired token gets HTTP 401 with a `WWW-Authenticate` header.

## Limits

- Activity covers Ethereum, Avalanche, Solana and Bitcoin. The other networks aren't available on the hosted version.
- Approvals cover Ethereum-style networks. Outside Ethereum and Avalanche, only well-known apps are checked.
- Pre-signing checks don't support Solana, Bitcoin or Avalanche.
- Staked coins, loans, liquidity positions, NFTs and unrecognised tokens aren't counted.
- We set no fixed rate limit, but the free public data sources we use do. Most answers take 1 to 5 seconds, and a request stops after 60.
- There are no plans, fees or regional limits on our side.

allwallets doesn't give financial advice, and tells the AI not to suggest what to buy, sell or hold.

[Privacy](https://allwallets.vercel.app/privacy) · [Terms](https://allwallets.vercel.app/terms) · [Support](https://github.com/imanubhardwaj/allwallets/issues)
