import { strict as assert } from "node:assert";
import { test } from "node:test";
import { getQuoteResponse } from "./fx-server";

test("configured pro skips the demo host and auto remembers a pro key", async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.COINGECKO_API_KEY;
  const originalPlan = process.env.COINGECKO_PLAN;
  const hosts: string[] = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    hosts.push(url.hostname);
    if (url.hostname === "api.coingecko.com") return Response.json({ error_code: 10010 }, { status: 400 });
    if (url.pathname.endsWith("/pools")) return Response.json({ data: [{ attributes: { reserve_in_usd: "300000" } }] });
    return Response.json({ solana: { usd: 100, usd_24h_change: 1 } });
  };
  try {
    process.env.COINGECKO_API_KEY = "pro-test";
    process.env.COINGECKO_PLAN = "pro";
    assert.equal((await getQuoteResponse(new URLSearchParams({ token: "SOL" }))).status, 200);
    assert.equal(hosts.filter((host) => host !== "pro-api.coingecko.com").length, 0);
    hosts.length = 0;
    process.env.COINGECKO_PLAN = "auto";
    assert.equal((await getQuoteResponse(new URLSearchParams({ token: "SOL" }))).status, 200);
    assert.ok(hosts.includes("api.coingecko.com"));
    hosts.length = 0;
    assert.equal((await getQuoteResponse(new URLSearchParams({ token: "SOL" }))).status, 200);
    assert.equal(hosts.filter((host) => host !== "pro-api.coingecko.com").length, 0);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.COINGECKO_API_KEY; else process.env.COINGECKO_API_KEY = originalKey;
    if (originalPlan === undefined) delete process.env.COINGECKO_PLAN; else process.env.COINGECKO_PLAN = originalPlan;
  }
});
