import { assessLiquidity, poolsResponseSchema, priceResponseSchema, tokens, tokenSymbolSchema, type CoinGeckoPlan } from "@/lib/coingecko";
import { PublicKey } from "@solana/web3.js";
import { z } from "zod";

let detectedPlan: CoinGeckoPlan | undefined;
let detectedKey: string | undefined;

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

export async function getQuoteResponse(search: URLSearchParams) {
  const parsed = tokenSymbolSchema.safeParse(search.get("token"));
  const customMint = search.get("mint");
  if (!parsed.success && !customMint) return Response.json({ error: "Select a token or provide a Solana mint." }, { status: 400 });
  if (customMint) {
    try {
      if (new PublicKey(customMint).toBase58() !== customMint) throw new Error("Non-canonical address");
    } catch {
      return Response.json({ error: "Enter a valid base58 Solana mint address." }, { status: 400 });
    }
  }

  const key = process.env.COINGECKO_API_KEY;
  if (!key) return Response.json({ error: "Live quotes require a COINGECKO_API_KEY on the server." }, { status: 503 });

  if (customMint) {
    try {
      const [tokenResponse, poolResponse] = await Promise.all([
        fetchCoinGecko(`onchain/networks/solana/tokens/${customMint}`, key),
        fetchCoinGecko(`onchain/networks/solana/tokens/${customMint}/pools?page=1`, key),
      ]);
      if (!tokenResponse.ok || !poolResponse.ok) throw new Error(`CoinGecko returned ${tokenResponse.status}/${poolResponse.status}`);
      const tokenData = z.object({ data: z.object({ attributes: z.object({ symbol: z.string(), decimals: z.number().int().min(0).max(18), price_usd: z.string().nullable() }) }) }).parse(await tokenResponse.json());
      const pools = z.object({ data: z.array(z.object({ attributes: z.object({
        reserve_in_usd: z.string().nullable(),
        price_change_percentage: z.object({ h24: z.string().nullable().optional() }).optional(),
      }), relationships: z.object({ base_token: z.object({ data: z.object({ id: z.string() }) }) }).optional() })) }).parse(await poolResponse.json());
      const price = Number(tokenData.data.attributes.price_usd);
      if (!Number.isFinite(price) || price <= 0) throw new Error("CoinGecko did not return a USD price");
      const deepest = pools.data.filter((pool) => pool.attributes.reserve_in_usd !== null && Number.isFinite(Number(pool.attributes.reserve_in_usd))).sort((a, b) => Number(b.attributes.reserve_in_usd) - Number(a.attributes.reserve_in_usd))[0];
      const rawChange = deepest?.relationships?.base_token.data.id === `solana_${customMint}` ? deepest.attributes.price_change_percentage?.h24 : null;
      const change24h = rawChange == null || rawChange.trim() === "" || !Number.isFinite(Number(rawChange)) ? null : Number(rawChange);
      const liquidity = assessLiquidity(pools.data.map((pool) => pool.attributes.reserve_in_usd), change24h);
      return Response.json({ symbol: tokenData.data.attributes.symbol, decimals: tokenData.data.attributes.decimals, usd: price, change24h, ...liquidity, updatedAt: new Date().toISOString() }, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      console.error("Custom mint quote failed:", error);
      return Response.json({ error: "Live quote unavailable for this mint." }, { status: 502 });
    }
  }

  if (!parsed.success) return Response.json({ error: "Select a supported token." }, { status: 400 });
  const symbol = parsed.data;
  const token = tokens[symbol];
  const priceUrl = new URL("https://api.coingecko.com/api/v3/simple/price");
  priceUrl.searchParams.set("ids", token.id);
  priceUrl.searchParams.set("vs_currencies", "usd");
  priceUrl.searchParams.set("include_24hr_change", "true");
  const poolPath = `onchain/networks/solana/tokens/${token.mint}/pools?page=1`;

  try {
    const [priceResponse, poolResponse] = await Promise.all([
      fetchCoinGecko(`simple/price${priceUrl.search}`, key),
      fetchCoinGecko(poolPath, key),
    ]);
    if (!priceResponse.ok) throw new Error(`CoinGecko returned ${priceResponse.status}`);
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

    return Response.json({ symbol, usd: price, change24h, ...liquidity, updatedAt: new Date().toISOString() }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("FX quote failed:", error);
    return Response.json({ error: "Live quote unavailable. Please try again later." }, { status: 502 });
  }
}
