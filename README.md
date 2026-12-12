# SOUP

SOUP (Save, Owe, Unite, Pay) is a standalone Next.js 15 App Router prototype for shared circle goals and expenses. It includes a responsive dashboard, token quote and liquidity checks, and Solana Pay / Blink settlements.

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

For a public deploy, set `SOUP_PUBLIC_ORIGIN` to the site visitors use, such as `https://soup.selfhosters.me`. Same-origin checks and Blink links use that origin, and otherwise `x-forwarded-host` / `x-forwarded-proto` when a proxy sets them. Optionally set `SOUP_SESSION_SECRET` to a long random value so demo cookies stay valid across restarts.

```sh
npm run typecheck
npm test
npm run build
```

## What's here

- Each browser gets its own demo. The seed in `src/lib/schema.ts` is never written back. A visit receives an opaque HMAC-signed `soup_session` cookie (`HttpOnly`, `SameSite=Lax`, and `Secure` on HTTPS, including when `x-forwarded-proto` is `https`). Reads without a valid cookie return that clean seed and do not touch a shared store. Writes persist only under `SOUP_DATA_DIR/sessions` (default `.data/sessions`). Idle sessions expire after 24 hours, at most 200 are kept, and the least recently used is dropped. Mutating API routes allow about 60 writes a minute per IP. `GET /api/health`, `GET /api/fx`, `GET /actions.json`, and Solana Action GET routes stay stateless for clients that do not send cookies. A Blink link includes a per-visitor key so a wallet can load that visitor's payment without the cookie. Set `SOUP_SESSION_SECRET` to keep cookies valid across restarts; otherwise the process generates a random secret. Invalid session files are retained as `.bak` files before that visitor is reseeded. Use **Manage** to create, edit, or delete circles, members, pots, and splits. Deleting a member requires first reassigning their splits. A split, its payer's wallet, and its circle cannot be deleted or financially edited once a payment request exists. Stores are local to one Node process (or an ephemeral Kubernetes `emptyDir`) and are not suitable for multiple server processes or serverless deployments.
- `GET /api/health`, `GET /api/circles`, and `GET /api/fx?token=SOL|USDC|JUP|BONK|WIF` provide health, stored data, and live USD quotes. `GET /api/fx?mint=<address>` looks up a custom Solana mint with CoinGecko Onchain. For custom mints, the 24-hour change is unavailable unless the requested mint is the deepest pool's base token.
- Liquidity Guard checks the largest pool returned by CoinGecko's first page: below $50,000 is blocked, $50,000 to below $250,000 is caution, and $250,000 or more is safe only when the absolute 24-hour price change is below 15%. Missing data is unavailable, not safe. This is a basic indication, **not** a guarantee of liquidity, execution price, or token safety.
- The settlement dialog creates a fixed-amount mainnet Solana Pay request and unique reference after a fresh server-side quote and passing guard check. Auto-shield selects USDC when the chosen asset is blocked; it does not perform a swap. The resulting quote is fixed, does not expire, and cannot be changed or cancelled, even if the market moves; verify the amount and recipient before paying. Do not pay the same request twice.
- Seeded demo wallets create simulation-only requests with no live QR or Blink. Without a CoinGecko key, these use an explicitly labeled illustrative 1:1 USDC rate, not a live quote or liquidity assessment. **Pitch in** creates a contribution to a chosen circle member; confirmed contributions update the pot, and simulated contributions are labeled in the pot total. Existing local stores retain their wallets and are not overwritten.
- `/actions.json` maps `/api/actions/**`; `/api/actions/settle/[id]` provides Blink metadata and an unsigned transaction after a request has been prepared in SOUP. `POST /api/settlements/[id]/verify` checks up to 20 recent finalized signatures for the reference and validates the transfer and recipient's balance increase before saving a receipt.

Data powered by [CoinGecko API](https://www.coingecko.com/en/api).

## Prototype limitations

All seeded circles, balances, dates, and recipient addresses are examples. **Do not send funds to the sample addresses.** Replace them with verified, on-curve wallets before making a real payment. Visitors do not log in. Isolation is a demo cookie, not an account system: a person who has another visitor's cookie, or that visitor's Blink link, can open that demo. Payments support SOL and classic SPL tokens, not Token-2022; recipient token-account creation may incur rent. The app does not custody or sign transactions. It is not production-ready and has not undergone an independent security review.
