import "server-only";
import { assessLiquidity, poolsResponseSchema, priceResponseSchema, tokens, tokenSymbolSchema, type CoinGeckoPlan, type FxQuote } from "@/lib/coingecko";
import { PublicKey } from "@solana/web3.js";
import { z } from "zod";

const QUOTE_CACHE_TTL_MS = 60_000;
const MAX_CACHED_QUOTES = 200;
const responseHeaders = { "Cache-Control": "no-store" };
const quoteCache = new Map<string, { quote: FxQuote; cachedAt: number }>();
const inFlight = new Map<string, Promise<{ quote?: FxQuote; error?: string }>>();

let detectedPlan: CoinGeckoPlan | undefined;
let detectedKey: string | undefined;
let quoteCacheConfig: string | undefined;

class UpstreamStatusError extends Error {}

async function fetchCoinGecko(path: string, key: string): Promise<Response> {
  const configured = process.env.COINGECKO_PLAN;
  if (configured && configured !== "pro" && configured !== "demo" && configured !== "auto") throw new Error("COINGECKO_PLAN must be pro, demo, or auto.");
  if (detectedKey !== key) { detectedPlan = undefined; detectedKey = key; }
  const plan = configured === "pro" || configured === "demo" ? configured : detectedPlan ?? "demo";
  const fetchPlan = (selected: CoinGeckoPlan) => fetch(`https://${selected === "pro" ? "pro-api" : "api"}.coingecko.com/api/v3/${path}`, {
    cache: "no-store",
    signal: AbortSignal.timeout(10000),
    headers: { [selected === "pro" ? "x-cg-pro-api-key" : "x-cg-demo-api-key"]: key },
  });
  const response = await fetchPlan(plan);
  if (plan === "pro" || configured === "demo" || response.status !== 400) return response;
  const body: unknown = await response.clone().json().catch(() => null);
  if (!body || typeof body !== "object" || !("error_code" in body) || body.error_code !== 10010) return response;
  detectedPlan = "pro";
  return fetchPlan("pro");
}

function assertUpstreamOk(response: Response): void {
  if (response.ok) return;
  if (response.status === 429 || response.status >= 500) throw new UpstreamStatusError();
  throw new Error(`CoinGecko returned ${response.status}`);
}

async function loadCustomMintQuote(mint: string, key: string): Promise<FxQuote> {
  const [tokenResponse, poolResponse] = await Promise.all([
    fetchCoinGecko(`onchain/networks/solana/tokens/${mint}`, key),
    fetchCoinGecko(`onchain/networks/solana/tokens/${mint}/pools?page=1`, key),
  ]);
  assertUpstreamOk(tokenResponse);
  assertUpstreamOk(poolResponse);
  const tokenData = z.object({ data: z.object({ attributes: z.object({ symbol: z.string(), decimals: z.number().int().min(0).max(18), price_usd: z.string().nullable() }) }) }).parse(await tokenResponse.json());
  const pools = z.object({ data: z.array(z.object({ attributes: z.object({
    reserve_in_usd: z.string().nullable(),
    price_change_percentage: z.object({ h24: z.string().nullable().optional() }).optional(),
  }), relationships: z.object({ base_token: z.object({ data: z.object({ id: z.string() }) }) }).optional() })) }).parse(await poolResponse.json());
  const price = Number(tokenData.data.attributes.price_usd);
  if (!Number.isFinite(price) || price <= 0) throw new Error("CoinGecko did not return a USD price");
  const deepest = pools.data.filter((pool) => pool.attributes.reserve_in_usd !== null && Number.isFinite(Number(pool.attributes.reserve_in_usd))).sort((a, b) => Number(b.attributes.reserve_in_usd) - Number(a.attributes.reserve_in_usd))[0];
  const rawChange = deepest?.relationships?.base_token.data.id === `solana_${mint}` ? deepest.attributes.price_change_percentage?.h24 : null;
  const change24h = rawChange == null || rawChange.trim() === "" || !Number.isFinite(Number(rawChange)) ? null : Number(rawChange);
  const liquidity = assessLiquidity(pools.data.map((pool) => pool.attributes.reserve_in_usd), change24h);
  return { symbol: tokenData.data.attributes.symbol, decimals: tokenData.data.attributes.decimals, usd: price, change24h, ...liquidity, updatedAt: new Date().toISOString() };
}

async function loadTokenQuote(symbol: keyof typeof tokens, key: string): Promise<FxQuote> {
  const token = tokens[symbol];
  const priceUrl = new URL("https://api.coingecko.com/api/v3/simple/price");
  priceUrl.searchParams.set("ids", token.id);
  priceUrl.searchParams.set("vs_currencies", "usd");
  priceUrl.searchParams.set("include_24hr_change", "true");
  const poolPath = `onchain/networks/solana/tokens/${token.mint}/pools?page=1`;
  const [priceResponse, poolResponse] = await Promise.all([
    fetchCoinGecko(`simple/price${priceUrl.search}`, key),
    fetchCoinGecko(poolPath, key),
  ]);
  assertUpstreamOk(priceResponse);
  if (!poolResponse.ok && (poolResponse.status === 429 || poolResponse.status >= 500)) throw new UpstreamStatusError();
  const prices = priceResponseSchema.parse(await priceResponse.json());
  const price = prices[token.id]?.usd;
  if (!price) throw new Error("CoinGecko did not return a USD price");
  const change24h = prices[token.id]?.usd_24h_change ?? null;
  let liquidity: ReturnType<typeof assessLiquidity> = { liquidityUsd: null, guard: "UNAVAILABLE" };
  if (poolResponse.ok) {
    const pools = poolsResponseSchema.safeParse(await poolResponse.json());
    if (pools.success) liquidity = assessLiquidity(pools.data.data.map((pool) => pool.attributes.reserve_in_usd), change24h);
    else console.error("CoinGecko pool response has an unexpected shape");
  } else {
    console.error(`CoinGecko pool lookup returned ${poolResponse.status}`);
  }
  return { symbol, usd: price, change24h, ...liquidity, updatedAt: new Date().toISOString() };
}

function quoteResponse(quote: FxQuote): Response {
  return Response.json(quote, { headers: responseHeaders });
}

function rememberQuote(key: string, quote: FxQuote): void {
  quoteCache.delete(key);
  quoteCache.set(key, { quote, cachedAt: Date.now() });
  if (quoteCache.size > MAX_CACHED_QUOTES) {
    const oldest = quoteCache.keys().next().value;
    if (oldest !== undefined) quoteCache.delete(oldest);
  }
}

export async function getQuoteResponse(search: URLSearchParams) {
  const parsed = tokenSymbolSchema.safeParse(search.get("token"));
  const customMint = search.get("mint");
  if (!parsed.success && !customMint) return Response.json({ error: "Select a token or provide a Solana mint." }, { status: 400, headers: responseHeaders });
  if (customMint) {
    try {
      if (new PublicKey(customMint).toBase58() !== customMint) throw new Error("Non-canonical address");
    } catch {
      return Response.json({ error: "Enter a valid base58 Solana mint address." }, { status: 400, headers: responseHeaders });
    }
  }
  const key = process.env.COINGECKO_API_KEY;
  if (!key) return Response.json({ error: "Live quotes require a COINGECKO_API_KEY on the server." }, { status: 503, headers: responseHeaders });
  const config = `${key}\0${process.env.COINGECKO_PLAN ?? "auto"}`;
  if (quoteCacheConfig !== config) {
    quoteCache.clear();
    inFlight.clear();
    quoteCacheConfig = config;
  }
  const loadQuote = customMint
    ? () => loadCustomMintQuote(customMint, key)
    : parsed.success
      ? () => loadTokenQuote(parsed.data, key)
      : null;
  if (!loadQuote) return Response.json({ error: "Select a supported token." }, { status: 400, headers: responseHeaders });

  const cacheKey = customMint ? `mint:${customMint}` : `token:${search.get("token")}`;
  const cached = quoteCache.get(cacheKey);
  if (cached) {
    const age = Date.now() - cached.cachedAt;
    if (age >= 0 && age < QUOTE_CACHE_TTL_MS) {
      quoteCache.delete(cacheKey);
      quoteCache.set(cacheKey, cached);
      return quoteResponse(cached.quote);
    }
  }

  let pending = inFlight.get(cacheKey);
  if (!pending) {
    pending = (async () => {
      try {
        const quote = await loadQuote();
        rememberQuote(cacheKey, quote);
        return { quote };
      } catch (error) {
        if (error instanceof UpstreamStatusError && cached) return { quote: { ...cached.quote, stale: true } };
        console.error(customMint ? "Custom mint quote failed." : "FX quote failed.");
        return { error: customMint ? "Live quote unavailable for this mint." : "Live quote unavailable. Please try again later." };
      }
    })();
    inFlight.set(cacheKey, pending);
  }
  const result = await pending;
  if (inFlight.get(cacheKey) === pending) inFlight.delete(cacheKey);
  return result.quote
    ? quoteResponse(result.quote)
    : Response.json({ error: result.error }, { status: 502, headers: responseHeaders });
}
