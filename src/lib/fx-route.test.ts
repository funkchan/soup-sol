import { strict as assert } from "node:assert";
import { test } from "node:test";
import { GET } from "../app/api/fx/route";

test("custom mint quotes use the deepest pool and fail closed for an unrelated base token", async () => {
  const mint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.COINGECKO_API_KEY;
  process.env.COINGECKO_API_KEY = "test";
  let base = `solana_${mint}`;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("/pools")) return Response.json({ data: [
      { attributes: { reserve_in_usd: "300000", price_change_percentage: { h24: "4" } }, relationships: { base_token: { data: { id: base } } } },
      { attributes: { reserve_in_usd: "100000", price_change_percentage: { h24: "99" } } },
    ] });
    return Response.json({ data: { attributes: { symbol: "TEST", decimals: 6, price_usd: "2" } } });
  };
  try {
    const request = () => new Request(`http://localhost/api/fx?mint=${mint}`);
    const response = await GET(request());
    const quote = await response.json();
    assert.equal(response.status, 200);
    assert.equal(quote.usd, 2);
    assert.equal(quote.liquidityUsd, 300000);
    assert.equal(quote.guard, "SAFE");
    base = "solana_other";
    assert.equal((await (await GET(request())).json()).guard, "UNAVAILABLE");
    assert.equal((await GET(new Request("http://localhost/api/fx?mint=not-a-mint"))).status, 400);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.COINGECKO_API_KEY;
    else process.env.COINGECKO_API_KEY = originalKey;
  }
});
