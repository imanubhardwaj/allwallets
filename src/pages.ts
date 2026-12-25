// The hosted version's web pages. No scripts except a check that stops recovery phrases leaving the browser.
export const REPO = "https://github.com/imanubhardwaj/allwallets";
export const MAX_WALLETS = 8;
export const EXAMPLES = [
  { name: "Example Ethereum", address: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045" },
  { name: "Example Solana", address: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM" },
  { name: "Example Bitcoin", address: "bc1qgdjqv0av3q56jvd82tkdjpy7gdp9ut8tlqmgrpmv24sq90ecnvqqjwvw97" },
];
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const CSS = `:root{color-scheme:light dark;--bg:#fbfaf7;--card:#fff;--ink:#191a1c;--dim:#5d6168;--line:#dfddd6;--go:#0b6b4f;--on:#fff;--bad:#a32018}
@media(prefers-color-scheme:dark){:root{--bg:#121416;--card:#1a1d20;--ink:#eceae4;--dim:#a0a5ab;--line:#30353a;--go:#5fd3a9;--on:#0c1a15;--bad:#ff9a8f}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:17px/1.6 system-ui,sans-serif}main{max-width:660px;margin:0 auto;padding:56px 22px 72px}
h1{font-size:clamp(30px,6vw,44px);line-height:1.1;letter-spacing:-.025em;margin:0 0 18px;text-wrap:balance}h2{font-size:20px;margin:38px 0 8px}p,ul{margin:0 0 14px}li{margin:4px 0}a{color:var(--go)}
.dim{color:var(--dim)}.small{font-size:15px}code{font:.88em ui-monospace,Menlo,monospace;overflow-wrap:anywhere}.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:22px;margin:24px 0}
fieldset{border:0;padding:0;margin:0 0 14px;display:grid;grid-template-columns:150px 1fr;gap:8px}legend{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
label{font-size:14px;color:var(--dim)}input{width:100%;min-height:46px;font:16px system-ui,sans-serif;padding:10px 12px;border:1px solid var(--line);border-radius:9px;background:var(--bg);color:var(--ink)}input.a{font-family:ui-monospace,Menlo,monospace;font-size:15px}
button{font:600 16px system-ui,sans-serif;min-height:48px;padding:0 22px;border-radius:9px;border:1px solid var(--go);background:var(--go);color:var(--on);cursor:pointer}button.alt{background:none;color:var(--go)}.row{display:flex;gap:10px;flex-wrap:wrap;margin-top:18px}
:focus-visible{outline:3px solid var(--go);outline-offset:2px}.bad{color:var(--bad);font-weight:600}footer{margin-top:48px;padding-top:18px;border-top:1px solid var(--line);font-size:15px}footer a{margin-right:18px}
@media(max-width:540px){fieldset{grid-template-columns:1fr;padding-bottom:12px;border-bottom:1px solid var(--line)}}`;

export function page(title: string, body: string, nonce: string, script = ""): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><link rel="icon" href="/icon.png"><style nonce="${nonce}">${CSS}</style></head><body><main>${body}
<footer><a href="/">allwallets</a><a href="/privacy">Privacy</a><a href="/terms">Terms</a><a href="${REPO}/issues">Support</a></footer></main>${script && `<script nonce="${nonce}">${script}</script>`}</body></html>`;
}

export const home = (url: string) => `<h1>Ask your AI about all your crypto wallets at once</h1>
<p>allwallets lets an AI assistant look up the wallets you already have in MetaMask, Phantom or any Bitcoin wallet. It uses public addresses only. It can't sign, send or approve anything.</p>
<h2>What you can ask</h2><ul><li>How much do I have in total, and where is it?</li><li>What did I do last week?</li><li>Which apps can still take my tokens?</li><li>What was this transaction?</li><li>Is this safe to sign?</li></ul>
<h2>Connect it</h2><p>Add this address as an MCP server in your AI app. You'll be asked for the public addresses you want to include.</p><div class="card"><code>${esc(url)}/mcp</code></div>
<p>It covers Ethereum, Base, Arbitrum, Optimism, Polygon, BNB Chain, Avalanche, Solana and Bitcoin. It's free and <a href="${REPO}">open source</a>, and you can run it on your own computer instead.</p>
<p class="dim small">Staked coins, loans, liquidity positions and NFTs aren't counted. allwallets doesn't give financial advice. It isn't affiliated with MetaMask, Phantom or any other wallet.</p>`;

export function connect(o: { client: string; host: string; error?: string; values: { name: string; address: string }[] }): string {
  const rows = Array.from({ length: MAX_WALLETS }, (_, i) => o.values[i] ?? { name: "", address: "" }).map((w, i) => {
    const row = `<fieldset><legend>Wallet ${i + 1}</legend><div><label for="n${i}">Name</label><input id="n${i}" name="name" value="${esc(w.name)}" placeholder="${["Main", "Phantom", "Savings"][i] ?? ""}" maxlength="40" autocomplete="off"></div><div><label for="a${i}">Public address</label><input class="a" id="a${i}" name="address" value="${esc(w.address)}" placeholder="${["0x…", "Solana address", "bc1…"][i] ?? ""}" maxlength="200" autocomplete="off" autocapitalize="off" spellcheck="false"></div></fieldset>`;
    return row;
  });
  const extra = o.values.length > 3 ? " open" : "";
  return `<h1>Choose the wallets to share</h1><p><b>${esc(o.client)}</b> will be able to see these addresses and everything public about them. It can't move your money. You'll return to <b>${esc(o.host)}</b>.</p>
${o.error ? `<p class="bad" role="alert">${esc(o.error)}</p>` : ""}<form method="post" class="card"><p id="warn" class="bad" role="alert" hidden></p>${rows.slice(0, 3).join("")}<details${extra}><summary>Add more wallets</summary><br>${rows.slice(3).join("")}</details>
<p class="small dim">Never enter a recovery phrase or private key. allwallets doesn't need one.</p><div class="row"><button name="action" value="connect">Connect</button><button class="alt" name="action" value="example" formnovalidate>Try with example wallets</button><button class="alt" name="action" value="cancel" formnovalidate>Cancel</button></div></form>
<p class="small dim">Your addresses aren't kept in a database. They're encrypted into the key given to ${esc(o.client)}. See <a href="/privacy">privacy</a>.</p>`;
}
/** Runs before anything is sent, so a pasted recovery phrase stays on the person's own computer. */
export const CONNECT_SCRIPT = `document.querySelector("form").addEventListener("submit",function(e){if(e.submitter&&e.submitter.value!=="connect"){this.querySelectorAll("input").forEach(function(i){i.disabled=true});return}
var bad=[].some.call(this.querySelectorAll("input"),function(i){var t=i.value.trim();return /^[a-z]+(\\s+[a-z]+){5,}$/i.test(t)||/^[xyzt]prv/i.test(t)||/^(0x)?[0-9a-f]{64}$/i.test(t)||/^\\[/.test(t)||/^[5KL][1-9A-HJ-NP-Za-km-z]{50,51}$/.test(t)||/^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(t)});
if(bad){e.preventDefault();var w=document.getElementById("warn");w.hidden=false;w.textContent="That looks like a private key or recovery phrase. It wasn't sent. Remove it and enter a public address.";w.scrollIntoView()}});`;

const UPDATED = "25 December 2026";
export const privacy = `<h1>Privacy</h1><p class="dim">Last updated ${UPDATED}</p>
<p>This covers the hosted version of allwallets, run by Dyuti Enterprises. In short: we use the public addresses you enter to answer your questions, and we don't keep a database of them.</p>
<h2>What we handle</h2><ul><li>The wallet names and public addresses you enter when you connect.</li><li>The questions your AI app sends us, such as "get portfolio", and anything included in them, like a transaction to check.</li></ul><p>We never ask for private keys or recovery phrases. We don't ask for your name or email, and we don't use cookies, ads or analytics.</p>
<h2>Where it's kept</h2><p>Your names and addresses are encrypted into an access key, which your AI app holds. Our server decrypts it to answer you, and never writes it to a database or file. To avoid repeat lookups, the server's memory may hold recent results, which can include an address, for up to 10 minutes of running time. Prices, token lists and similar public data may stay in memory longer.</p><p>Our host, Vercel, keeps short-lived technical logs, such as internet addresses, times and the page requested. We don't write your wallet addresses to those logs.</p>
<h2>Who receives it</h2><ul><li><b>Your AI app</b> receives the answers, and handles them under its own privacy policy.</li><li><b>Public blockchain services</b> receive the addresses and transactions we look up: PublicNode, Routescan, Etherscan, Solana's public node, Blockchain.com, mempool.space and Blockstream. They see our server's internet address, not yours. Addresses looked up together could be linked to each other.</li><li><b>DefiLlama and Uniswap</b> provide prices and token lists. DefiLlama sees which tokens we ask about, not your addresses.</li></ul><p>We don't sell your data or use it to train AI.</p>
<h2>Stopping and deleting</h2><p>Disconnect allwallets in your AI app, and ask that app to delete what it holds. Unused keys stop working after 90 days. We can't cancel a single key earlier, because we keep no record of them. A key can only be used to read public information about the addresses in it. We hold no stored wallet data to delete.</p><p>You may have rights over your data under local law, such as asking for access or making a complaint to a regulator.</p>
<h2>Contact</h2><p>Open an issue on <a href="${REPO}/issues">GitHub</a>. Issues are public, so don't include your wallet addresses. To report a security problem privately, use <a href="${REPO}/security/advisories/new">GitHub's private form</a>.</p><p>If this policy changes, the date above will change, and the history is public in the source code.</p>`;
export const terms = `<h1>Terms</h1><p class="dim">Last updated ${UPDATED}</p><p>The hosted version of allwallets is run by Dyuti Enterprises. By using it, you agree to these terms.</p>
<h2>What it is</h2><p>A free, read-only service that looks up public blockchain information. It can't hold, move or recover your money.</p>
<h2>Not advice</h2><p>allwallets doesn't give financial, tax or legal advice. Prices and balances can be late, incomplete or wrong. A check that finds no problems doesn't mean a transaction is safe. Confirm anything important in your own wallet before you act.</p>
<h2>Using it fairly</h2><p>Only add addresses you have a good reason to look up. Don't use allwallets to harass or track people, break the law, or overload the service. You must be old enough to agree to these terms where you live.</p>
<h2>Availability</h2><p>The service depends on free public data sources. It can change, slow down or stop at any time, and we may block misuse.</p>
<h2>Responsibility</h2><p>The service is provided as it is, without warranties. As far as the law allows, we aren't responsible for losses from using it. Nothing here limits rights that the law doesn't let us limit.</p>
<h2>The code</h2><p>The source code is available under the MIT license on <a href="${REPO}">GitHub</a>. Questions are welcome <a href="${REPO}/issues">there</a>.</p>`;
