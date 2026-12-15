# SOUP

SOUP (Save, Owe, Unite, Pay) is a standalone Next.js 15 App Router prototype for shared circle goals and expenses. It includes a responsive dashboard, token quote and liquidity checks, and Solana Pay / Blink settlements.

## Live demo

https://soup.selfhosters.me

## How CoinGecko API is used

SOUP calls CoinGecko server-side: `/simple/price` supplies USD quotes for SOL, USDC, JUP, BONK, and WIF, while Onchain token and token pools lookups support custom Solana mints. Pool liquidity and 24-hour price change inform the Liquidity Guard's blocked, caution, and safe results; missing data is marked unavailable. These checks are not a guarantee of liquidity or token safety.

Set `COINGECKO_PLAN` to `demo` or `pro` to select a plan explicitly. In the default `auto` mode, SOUP starts with the Demo API and retries with the Pro API when CoinGecko identifies a Pro key, remembering the detected plan for that key.

## How Solana is used

SOUP creates fixed-amount Solana Pay requests with a unique reference. Solana Actions/Blinks use `/actions.json` and `/api/actions/settle/[id]` to provide an unsigned transaction for a wallet to sign. Mainnet RPC verifies the finalized transfer by reference and recipient balance increase.

## Screenshots

![SOUP desktop dashboard](docs/screenshots/desktop.png)
Desktop dashboard.

![Full SOUP desktop dashboard](docs/screenshots/desktop-full.png)
Full desktop dashboard.

<img src="docs/screenshots/mobile.png" alt="SOUP mobile dashboard" width="320">

Mobile dashboard.

## Get started

Requires Node.js 20.9 or newer.

The lockfile overrides Next 15's PostCSS and the Solana SDK's Jayson client to patched versions. Jayson 5 changes TCP/TLS framing; the SDK uses its browser-style HTTP client instead. Recheck these overrides when upgrading either dependency.

With npm 11's install-script policy, `bufferutil`, `utf-8-validate`, `fsevents`, and `esbuild` install scripts are explicitly denied. WebSockets use their JavaScript fallback, and published platform binaries are used where available. Older npm versions may not enforce `allowScripts`; use npm 11 if you need that policy.

```sh
npm install
cp .env.example .env.local
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Add a CoinGecko Demo or Pro API key as `COINGECKO_API_KEY` for live quotes, and an Alchemy key as `ALCHEMY_API_KEY` for Solana mainnet RPC. Set `COINGECKO_PLAN=pro` or `demo` to select the API directly; the default `auto` detects a Pro key. Keys are server-side only. Without an Alchemy key, known-token requests can be prepared, but live verification and Blink transactions require RPC; custom-mint payment requests also require RPC to validate the mint. Demo confirmation is available only for demo-only requests and does not send or verify funds.

For a public deploy, set `SOUP_PUBLIC_ORIGIN` to the site visitors use, such as `https://soup.selfhosters.me`. Same-origin checks and Blink links use that origin. When it is unset, `x-forwarded-host` and `x-forwarded-proto` are used together; a forwarded protocol without a forwarded host keeps the request host. An `https://` public origin also marks the session cookie `Secure`. Set `SOUP_SESSION_SECRET` to at least 32 characters so demo cookies stay valid across restarts; otherwise every process shares one random fallback secret and cookies reset when those processes stop.

```sh
npm run typecheck
npm test
npm run build
```

For a standalone production run, supply the configuration above as environment variables, then run:

```sh
npm run build && node .next/standalone/server.js
```

The build copies static assets into the standalone output. The standalone server does not read the project's `.env.local`; export its settings in the server's environment instead.

## Docker

```sh
docker build -t soup-sol .
docker run -p 127.0.0.1:3000:3000 --init --restart unless-stopped --env-file .env.local soup-sol
```

Set `SOUP_SESSION_SECRET` in `.env.local` to a secret of at least 32 characters, and set `SOUP_PUBLIC_ORIGIN=https://soup.selfhosters.me` for this deployment. `SOUP_TRUSTED_IP_HEADER` defaults to `cf-connecting-ip`; change it only to a header supplied by your trusted proxy.

Docker's `--env-file` does not strip quotes or an `export` prefix; use unquoted `KEY=value` lines. Set `SOUP_DATA_DIR=/data` in the env file, or omit it, so it does not override the container default with an empty value.

Never expose port 3000 publicly: the app trusts `cf-connecting-ip` behind Cloudflare Tunnel, and direct access would allow clients to spoof rate-limit addresses. Only expose the app through a trusted proxy that overwrites this header.

The per-visitor store keeps up to 200 sessions, expiring after 24 hours of inactivity. It uses `/data` in the container by default; mount a named volume or host directory there to persist it across container replacement. Host bind mounts and Kubernetes volumes must be writable by `USER node` (UID/GID 1000): use `chown 1000:1000` on the mounted directory, or `fsGroup: 1000` in Kubernetes, to avoid `EACCES`. The prototype's security limitations below still apply.

## What's here

- Each browser gets its own demo. The seed in `src/lib/schema.ts` is never written back, and a missing visitor context cannot fall through to a shared `soup-store.json` outside the unit-test runner. Reads without a valid cookie return that clean seed and do not create a session. The first write sets an HMAC-signed cookie (`soup_session`, or `__Host-soup_session` when `Secure`) with `HttpOnly`, `SameSite=Lax`, `Path=/`, and `Secure` on HTTPS, when `x-forwarded-proto` is `https`, or when `SOUP_PUBLIC_ORIGIN` is `https://`. HTTPS requests accept only `__Host-soup_session`, so a sibling site cannot plant a plain `soup_session` cookie. Writes persist only under `SOUP_DATA_DIR/sessions` (default `.data/sessions`), up to 256 KiB per visitor. Idle sessions expire after 24 hours. At most 200 are kept; a full table drops the least recently used, and sessions that never finished a write go first. New sessions are limited to about 8 a minute per IP and 80 a minute overall. That overall cap slows a flood of distinct addresses; a busy shared network can hit it, and `SOUP_BIND_GLOBAL_LIMIT` can be raised when many judges arrive together. Mutating routes allow about 60 writes a minute per IP. An oversize demo write returns HTTP 413. Solana Action routes allow about 120 requests a minute per IP and do not refresh or evict sessions. Rate limits use `SOUP_TRUSTED_IP_HEADER` (default `cf-connecting-ip`). The app must be reachable only through Cloudflare Tunnel or another proxy that sets that header and ignores client-supplied copies; otherwise a caller can pick their own rate-limit bucket. If the trusted header is absent, the client address is the `X-Forwarded-For` entry `SOUP_TRUSTED_PROXY_HOPS` places left of the rightmost (default `0`, the address appended by the nearest proxy). IPv6 addresses, including dotted IPv4 tails such as `64:ff9b::1.2.3.4`, share a `/64`. Requests with no client address are limited per existing session, and cookieless requests share one anonymous bucket. A Blink link is `/api/actions/settle/<id>?k=<session>.<mac>`, so a wallet can load that visitor's payment without the cookie. `GET /api/health`, `GET /api/fx`, and `GET /actions.json` stay stateless. Invalid session files are quarantined as `.bak` files and removed with the session; stale `.tmp` files are swept on startup. Use **Manage** to create, edit, or delete circles, members, pots, and splits. Deleting a member requires first reassigning their splits. A split, its payer's wallet, and its circle cannot be deleted or financially edited once a payment request exists. Stores are local to one Node process (or an ephemeral Kubernetes `emptyDir`) and are not suitable for multiple server processes or serverless deployments.
- `GET /api/health`, `GET /api/circles`, and `GET /api/fx?token=SOL|USDC|JUP|BONK|WIF` provide health, stored data, and live USD quotes. `GET /api/fx?mint=<address>` looks up a custom Solana mint with CoinGecko Onchain. For custom mints, the 24-hour change is unavailable unless the requested mint is the deepest pool's base token.
- Liquidity Guard checks the largest pool returned by CoinGecko's first page: below $50,000 is blocked, $50,000 to below $250,000 is caution, and $250,000 or more is safe only when the absolute 24-hour price change is below 15%. Missing data is unavailable, not safe. This is a basic indication, **not** a guarantee of liquidity, execution price, or token safety.
- The settlement dialog creates a fixed-amount mainnet Solana Pay request and unique reference after a fresh server-side quote and passing guard check. Auto-shield selects USDC when the chosen asset is blocked; it does not perform a swap. The resulting quote is fixed, does not expire, and cannot be changed or cancelled, even if the market moves; verify the amount and recipient before paying. Do not pay the same request twice.
- Seeded demo wallets create simulation-only requests with no live QR or Blink. Without a CoinGecko key, these use an explicitly labeled illustrative 1:1 USDC rate, not a live quote or liquidity assessment. **Pitch in** creates a contribution to a chosen circle member; confirmed contributions update the pot, and simulated contributions are labeled in the pot total. Existing local stores retain their wallets and are not overwritten.
- `/actions.json` maps `/api/actions/**`; `/api/actions/settle/[id]` provides Blink metadata and an unsigned transaction after a request has been prepared in SOUP. `POST /api/settlements/[id]/verify` checks up to 20 recent finalized signatures for the reference and validates the transfer and recipient's balance increase before saving a receipt.

Data powered by [CoinGecko API](https://www.coingecko.com/en/api).

## Prototype limitations

All seeded circles, balances, dates, and recipient addresses are examples. **Do not send funds to the sample addresses.** Replace them with verified, on-curve wallets before making a real payment. Visitors do not log in. Isolation is a demo cookie, not an account system: a person who has another visitor's cookie, or that visitor's Blink link, can open that demo. Payments support SOL and classic SPL tokens, not Token-2022; recipient token-account creation may incur rent. The app does not custody or sign transactions. It is not production-ready and has not undergone an independent security review.
