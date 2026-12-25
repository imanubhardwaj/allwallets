#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import { parseArgs } from "node:util";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ExplainError } from "./evm/service.ts";
import { reason } from "./http-json.ts";
import { activity, approvals, portfolio, walletList, type Report } from "./reports.ts";
import { VERSION, createServer } from "./server.ts";
import { WalletError, configFile, loadWallets, pick, readConfig, toWallet, writeConfig } from "./wallets.ts";
import { webServer } from "./web.ts";

const HELP = `allwallets: ask your AI about all your crypto wallets. Read-only.

  allwallets add <name> <address>    Save a wallet: Ethereum, Solana or Bitcoin (address or xpub)
  allwallets remove <name>           Forget a wallet
  allwallets list                    Show saved wallets

  allwallets show [wallet]           Balances and dollar values
  allwallets activity [wallet]       Recent transactions
  allwallets approvals [wallet]      Apps that can still move your tokens

  allwallets mcp                     Run as an MCP server for an app on this computer
  allwallets serve [--port 8787] [--host 127.0.0.1]
                                     Run as an MCP server over HTTP, protected by a token
Only public addresses are stored. Never enter a private key or recovery phrase.`;

async function main(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { help: { type: "boolean", short: "h" }, version: { type: "boolean" }, port: { type: "string" }, host: { type: "string" } } });
  const [command, ...rest] = positionals;
  const print = async (r: Report | Promise<Report>) => console.log((await r).text);
  if (values.version) return console.log(VERSION);
  if (values.help || !command) return console.log(HELP);
  if ((values.port || values.host) && command !== "serve") throw new WalletError("--port and --host only work with serve.");
  switch (command) {
    case "add": {
      if (rest.length < 2) throw new WalletError("Usage: allwallets add <name> <address>");
      const wallet = toWallet(rest[0], rest.slice(1).join(" ")), config = await readConfig();
      if (config.wallets.some((w) => w.name.toLowerCase() === wallet.name.toLowerCase())) throw new WalletError(`There's already a wallet called "${wallet.name}".`);
      if (config.wallets.some((w) => w.address === wallet.address)) throw new WalletError("That address is already saved.");
      await writeConfig({ ...config, wallets: [...config.wallets, { name: wallet.name, address: wallet.address }] });
      return console.log(`Saved ${wallet.name} in ${configFile()}`);
    }
    case "remove": {
      const config = await readConfig(), wallets = config.wallets.filter((w) => w.name.toLowerCase() !== rest.join(" ").toLowerCase());
      if (wallets.length === config.wallets.length) throw new WalletError(`There's no wallet called "${rest.join(" ")}".`);
      await writeConfig({ ...config, wallets });
      return console.log("Removed.");
    }
    case "list": return print(walletList(await loadWallets()));
    case "show": return print(portfolio(pick(await loadWallets(), rest.join(" "))));
    case "activity": return print(activity(pick(await loadWallets(), rest.join(" ")), 20));
    case "approvals": return print(approvals(pick(await loadWallets(), rest.join(" "))));
    case "mcp": return createServer().connect(new StdioServerTransport());
    case "serve": {
      const port = Number(values.port ?? process.env.PORT ?? 8787), host = values.host ?? "127.0.0.1";
      if (!Number.isInteger(port) || port < 0 || port > 65535) throw new WalletError("--port must be a number from 0 to 65535.");
      let token = process.env.ALLWALLETS_TOKEN;
      const fromEnv = token !== undefined;
      if (token === undefined) { const config = await readConfig(); token = config.token ?? randomBytes(32).toString("base64url"); if (!config.token) await writeConfig({ ...config, token }); }
      const server = webServer(token);
      await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(port, host, resolve); });
      console.log(`Listening on http://${host}:${(server.address() as { port: number }).port}/mcp\nAccess token: ${fromEnv ? "the one in ALLWALLETS_TOKEN" : `saved in ${configFile()}`}`);
      if (!["127.0.0.1", "localhost", "::1"].includes(host)) console.log("This is reachable from other machines. Put it behind HTTPS, or the token can be read in transit.");
      return;
    }
    default: throw new WalletError(`Unknown command "${command}". Try allwallets --help.`);
  }
}

main(process.argv.slice(2)).catch((e: Error & { code?: string }) => {
  const known = e instanceof WalletError || e instanceof ExplainError || e.code?.startsWith("ERR_PARSE_ARGS") || e.code === "EADDRINUSE" || /access token/.test(e.message);
  console.error(`allwallets: ${known ? e.message : `${reason(e)}. Set ALLWALLETS_DEBUG=1 for details.`}`);
  process.exitCode = 1;
});
