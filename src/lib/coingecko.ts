import { z } from "zod";

export type CoinGeckoPlan = "demo" | "pro";

export const tokens = {
  SOL: { id: "solana", mint: "So11111111111111111111111111111111111111112", decimals: 9, name: "Solana" },
  USDC: { id: "usd-coin", mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", decimals: 6, name: "USD Coin" },
  JUP: { id: "jupiter-exchange-solana", mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", decimals: 6, name: "Jupiter" },
  BONK: { id: "bonk", mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", decimals: 5, name: "Bonk" },
  WIF: { id: "dogwifcoin", mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", decimals: 6, name: "dogwifhat" },
} as const;

export const tokenSymbolSchema = z.enum(["SOL", "USDC", "JUP", "BONK", "WIF"]);
export type TokenSymbol = z.infer<typeof tokenSymbolSchema>;

export type FxQuote = {
  symbol: string;
  decimals?: number;
  usd: number;
  liquidityUsd: number | null;
  change24h: number | null;
  guard: "SAFE" | "CAUTION" | "BLOCKED" | "UNAVAILABLE";
  updatedAt: string;
  stale?: boolean;
};

export const priceResponseSchema = z.record(z.string(), z.object({ usd: z.number().positive(), usd_24h_change: z.number().nullable().optional() }));
export const poolsResponseSchema = z.object({
  data: z.array(z.object({
    attributes: z.object({ reserve_in_usd: z.string().nullable() }),
  })),
});

export function assessLiquidity(reserves: (string | null)[], change24h: number | null): { liquidityUsd: number | null; guard: FxQuote["guard"] } {
  const amounts = reserves.flatMap((reserve) => {
    if (reserve === null || reserve.trim() === "") return [];
    const value = Number(reserve);
    return Number.isFinite(value) && value >= 0 ? [value] : [];
  });
  if (!amounts.length) return { liquidityUsd: null, guard: "UNAVAILABLE" };
  const liquidityUsd = Math.max(...amounts);
  if (liquidityUsd < 50_000) return { liquidityUsd, guard: "BLOCKED" };
  if (change24h === null || !Number.isFinite(change24h)) return { liquidityUsd, guard: "UNAVAILABLE" };
  return { liquidityUsd, guard: liquidityUsd >= 250_000 && Math.abs(change24h) < 15 ? "SAFE" : "CAUTION" };
}
