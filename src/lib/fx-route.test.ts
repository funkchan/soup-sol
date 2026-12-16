import { strict as assert } from "node:assert";
import { test } from "node:test";
import { GET } from "../app/api/fx/route";

const mint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

test("custom mint quotes are cached and use the deepest related pool", async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.COINGECKO_API_KEY;
  process.env.COINGECKO_API_KEY = "test";
  let base = `solana_${mint}`;
  let calls = 0;
  globalThis.fetch = async (input) => {
    calls++;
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
    await GET(request());
    assert.equal(calls, 2);

    base = "solana_other";
    const otherMint = "So11111111111111111111111111111111111111112";
    const unrelated = await GET(new Request(`http://localhost/api/fx?mint=${otherMint}`));
    assert.equal((await unrelated.json()).guard, "UNAVAILABLE");
    assert.equal((await GET(new Request("http://localhost/api/fx?mint=not-a-mint"))).status, 400);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.COINGECKO_API_KEY;
    else process.env.COINGECKO_API_KEY = originalKey;
  }
});

test("identical in-flight requests coalesce and upstream 5xx serves a stale quote", async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.COINGECKO_API_KEY;
  const originalNow = Date.now;
  const staleMint = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
  process.env.COINGECKO_API_KEY = "test";
  let calls = 0;
  globalThis.fetch = async (input) => {
    calls++;
    await new Promise((resolve) => setTimeout(resolve, 5));
    const url = String(input);
    if (url.includes("/pools")) return Response.json({ data: [
      { attributes: { reserve_in_usd: "300000", price_change_percentage: { h24: "4" } }, relationships: { base_token: { data: { id: `solana_${staleMint}` } } } },
    ] });
    return Response.json({ data: { attributes: { symbol: "JUP", decimals: 6, price_usd: "3" } } });
  };
  try {
    const request = () => new Request(`http://localhost/api/fx?mint=${staleMint}`);
    const [first, second] = await Promise.all([GET(request()), GET(request())]);
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal(calls, 2);

    Date.now = () => originalNow() + 61_000;
    globalThis.fetch = async () => new Response("upstream unavailable", { status: 503 });
    const stale = await GET(request());
    const quote = await stale.json();
    assert.equal(stale.status, 200);
    assert.equal(quote.usd, 3);
    assert.equal(quote.stale, true);

    globalThis.fetch = async () => new Response("rate limited", { status: 429 });
    const rateLimited = await GET(request());
    assert.equal(rateLimited.status, 200);
    assert.equal((await rateLimited.json()).stale, true);
  } finally {
    Date.now = originalNow;
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.COINGECKO_API_KEY;
    else process.env.COINGECKO_API_KEY = originalKey;
  }
});

test("FX route rate-limits requests by the trusted client IP", async () => {
  const headers = { "cf-connecting-ip": "192.0.2.77" };
  for (let index = 0; index < 30; index++) {
    const response = await GET(new Request("http://localhost/api/fx?mint=not-a-mint", { headers }));
    assert.equal(response.status, 400);
  }
  const limited = await GET(new Request("http://localhost/api/fx?mint=not-a-mint", { headers }));
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "60");
});
