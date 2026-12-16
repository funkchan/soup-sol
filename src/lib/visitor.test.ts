import { strict as assert } from "node:assert";
import { access, cp, mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { GET as getActionsJson } from "../app/actions.json/route";
import { GET as getAction, POST as postAction } from "../app/api/actions/settle/[id]/route";
import { PATCH as patchCircle } from "../app/api/circles/[id]/[[...path]]/route";
import { GET as getCircles, POST as postCircles } from "../app/api/circles/route";
import { GET as getFx } from "../app/api/fx/route";
import { GET as getHealth } from "../app/api/health/route";
import { circles as seedCircles } from "./schema";
import { sessionIsBusy, sessionStorePath, withStore } from "./store";
import { visitorContext } from "./visitor-context";
import { actionPathFor, issueSessionToken, MAX_VISITOR_SESSIONS, normalizeClientIp, SESSION_COOKIE, setSessionSeen, verifySessionToken, VISITOR_TTL_MS } from "./visitor";

const circleContext = { params: Promise.resolve({ id: "sunday-table" }) };
const splitContext = { params: Promise.resolve({ id: "sunday-table", path: ["splits", "groceries"] }) };

function call(url: string, cookie?: string, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers);
  if (!headers.has("origin")) headers.set("origin", new URL(url).origin);
  if (cookie) headers.set("cookie", cookie);
  if (init.body !== undefined && !headers.has("content-type")) headers.set("content-type", "application/json");
  return new Request(url, { ...init, headers });
}

function cookieHeader(response: Response): string {
  const raw = response.headers.getSetCookie().find((value) => value.includes("soup_session="));
  assert.ok(raw);
  return raw.split(";")[0];
}

function sessionId(cookie: string): string {
  const token = decodeURIComponent(cookie.slice(cookie.indexOf("=") + 1));
  return token.split(".")[0];
}

async function filesUnder(directory: string): Promise<string[]> {
  const found: string[] = [];
  async function walk(current: string) {
    let entries;
    try { entries = await readdir(current, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else found.push(path.relative(directory, full));
    }
  }
  await walk(directory);
  return found.sort();
}

async function circleNames(cookie?: string): Promise<string[]> {
  const response = await getCircles(call("http://127.0.0.1:3000/api/circles", cookie));
  assert.equal(response.status, 200);
  const body = await response.json() as { circles: { name: string }[] };
  return body.circles.map((circle) => circle.name);
}

async function rename(name: string, cookie?: string, extra: Record<string, string> = {}, url = "http://127.0.0.1:3000/api/circles/sunday-table"): Promise<Response> {
  return patchCircle(call(url, cookie, {
    method: "PATCH",
    headers: extra,
    body: JSON.stringify({ name, description: "Good food, better company.", emoji: "🍅" }),
  }), circleContext);
}

describe("per-visitor demo stores", { concurrency: false }, () => {
  const previous = {
    data: process.env.SOUP_DATA_DIR,
    isolation: process.env.SOUP_SESSION_ISOLATION,
    secret: process.env.SOUP_SESSION_SECRET,
    max: process.env.SOUP_MAX_SESSIONS,
    write: process.env.SOUP_WRITE_RATE_LIMIT,
    bind: process.env.SOUP_BIND_RATE_LIMIT,
    globalBind: process.env.SOUP_BIND_GLOBAL_LIMIT,
    action: process.env.SOUP_ACTION_RATE_LIMIT,
    hops: process.env.SOUP_TRUSTED_PROXY_HOPS,
    trusted: process.env.SOUP_TRUSTED_IP_HEADER,
    maxBytes: process.env.SOUP_SESSION_MAX_BYTES,
    origin: process.env.SOUP_PUBLIC_ORIGIN,
    gecko: process.env.COINGECKO_API_KEY,
  };
  let directory = "";

  async function useDataDir() {
    directory = await mkdtemp(path.join(tmpdir(), "soup-visitor-"));
    process.env.SOUP_DATA_DIR = path.join(directory, ".data");
    process.env.SOUP_SESSION_ISOLATION = "1";
    process.env.SOUP_SESSION_SECRET = "test-session-secret-please-change";
    process.env.SOUP_WRITE_RATE_LIMIT = "1000";
    process.env.SOUP_BIND_RATE_LIMIT = "1000";
    process.env.SOUP_BIND_GLOBAL_LIMIT = "1000";
    process.env.SOUP_ACTION_RATE_LIMIT = "1000";
    delete process.env.SOUP_PUBLIC_ORIGIN;
    delete process.env.SOUP_MAX_SESSIONS;
    delete process.env.SOUP_TRUSTED_PROXY_HOPS;
    delete process.env.SOUP_TRUSTED_IP_HEADER;
    delete process.env.SOUP_SESSION_MAX_BYTES;
  }

  test("two visitors cannot see or overwrite each other's writes", async () => {
    await useDataDir();
    try {
      const first = await rename("Visitor A table");
      const second = await rename("Visitor B table");
      const cookieA = cookieHeader(first);
      const cookieB = cookieHeader(second);
      assert.notEqual(sessionId(cookieA), sessionId(cookieB));
      const setCookie = first.headers.getSetCookie()[0];
      assert.match(setCookie, /^soup_session=/);
      assert.match(setCookie, /HttpOnly/);
      assert.match(setCookie, /SameSite=Lax/);
      assert.match(setCookie, /Path=\//);
      assert.match(setCookie, /Max-Age=86400/);
      assert.doesNotMatch(setCookie, /Domain=/i);
      assert.equal(setCookie.includes("Secure"), false);
      const anonymous = await getCircles(call("http://127.0.0.1:3000/api/circles"));
      assert.equal(anonymous.headers.getSetCookie().length, 0);

      const renamed = await rename("Visitor A table", cookieA);
      assert.equal(renamed.status, 200);
      const created = await postCircles(call("http://127.0.0.1:3000/api/circles", cookieA, {
        method: "POST",
        body: JSON.stringify({ name: "Only A", description: "private", emoji: "🥣", member: { name: "Ada", initials: "AD", color: "#e5aa83", wallet: "AQzSjXHygbwAAXRwmtdfdEVqB9nTrhf1eAom3r8KRC7" } }),
      }));
      assert.equal(created.status, 201);

      assert.deepEqual(await circleNames(cookieA), ["Visitor A table", "Weekend Club", "Only A"]);
      assert.deepEqual(await circleNames(cookieB), ["Visitor B table", "Weekend Club"]);
      assert.equal((await rename("Visitor B renamed", cookieB)).status, 200);
      assert.deepEqual(await circleNames(cookieA), ["Visitor A table", "Weekend Club", "Only A"]);
      assert.deepEqual(await circleNames(cookieB), ["Visitor B renamed", "Weekend Club"]);
      assert.deepEqual(await circleNames(), ["The Sunday Table", "Weekend Club"]);
      assert.equal(seedCircles[0].name, "The Sunday Table");
      await assert.rejects(access(path.join(directory, ".data", "soup-store.json")));
      const aFile = JSON.parse(await readFile(sessionStorePath(sessionId(cookieA)), "utf8")) as { name: string }[];
      const bFile = JSON.parse(await readFile(sessionStorePath(sessionId(cookieB)), "utf8")) as { name: string }[];
      assert.equal(aFile[0].name, "Visitor A table");
      assert.equal(bFile[0].name, "Visitor B renamed");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("production never writes the shared seed store", async () => {
    await useDataDir();
    const originalNodeEnv = process.env.NODE_ENV;
    const originalIsolation = process.env.SOUP_SESSION_ISOLATION;
    try {
      delete process.env.SOUP_SESSION_ISOLATION;
      Object.defineProperty(process.env, "NODE_ENV", { value: "production", writable: true, enumerable: true, configurable: true });
      const response = await rename("Public demo");
      assert.equal(response.status, 200);
      await assert.rejects(access(path.join(directory, ".data", "soup-store.json")));
      assert.equal(seedCircles[0].name, "The Sunday Table");
      assert.deepEqual(await circleNames(), ["The Sunday Table", "Weekend Club"]);
      assert.deepEqual(await circleNames(cookieHeader(response)), ["Public demo", "Weekend Club"]);
      await assert.rejects(withStore((circles) => { circles[0].name = "shared"; }, true), /shared seed/);
      assert.equal(await withStore((circles) => circles[0].name), "The Sunday Table");
      assert.equal(seedCircles[0].name, "The Sunday Table");
    } finally {
      if (originalNodeEnv === undefined) Reflect.deleteProperty(process.env, "NODE_ENV");
      else Object.defineProperty(process.env, "NODE_ENV", { value: originalNodeEnv, writable: true, enumerable: true, configurable: true });
      if (originalIsolation === undefined) delete process.env.SOUP_SESSION_ISOLATION;
      else process.env.SOUP_SESSION_ISOLATION = originalIsolation;
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("tampered cookies and path segments cannot open another session", async () => {
    await useDataDir();
    try {
      assert.throws(() => sessionStorePath("../soup-store"), /Invalid session/);
      assert.throws(() => sessionStorePath(`${"a".repeat(31)}`), /Invalid session/);
      assert.throws(() => sessionStorePath(`${"a".repeat(32)}/..`), /Invalid session/);
      const issued = issueSessionToken("ab".repeat(16));
      assert.equal(verifySessionToken(issued), "ab".repeat(16));
      assert.equal(verifySessionToken(`${issued}x`), null);
      assert.equal(verifySessionToken(issued.slice(0, -1) + (issued.endsWith("a") ? "b" : "a")), null);
      assert.equal(verifySessionToken("../etc/passwd"), null);

      const renamed = await rename("Keep mine");
      const cookie = cookieHeader(renamed);
      const id = sessionId(cookie);
      const before = await readFile(sessionStorePath(id), "utf8");
      const token = cookie.slice(cookie.indexOf("=") + 1);
      const flipped = `${cookie.slice(0, cookie.indexOf("="))}=${token.slice(0, -1)}${token.endsWith("a") ? "b" : "a"}`;
      const traversal = ["../soup-store.json", "..\\..\\etc\\passwd", "/etc/passwd", `${id}.not-a-mac`, `${"f".repeat(32)}.${"a".repeat(43)}`];
      for (const value of [flipped, ...traversal.map((item) => `${SESSION_COOKIE}=${encodeURIComponent(item)}`)]) {
        const response = await rename("Stolen", value);
        assert.notEqual(response.status, 500);
        assert.equal(await readFile(sessionStorePath(id), "utf8"), before);
      }
      assert.deepEqual(await circleNames(cookie), ["Keep mine", "Weekend Club"]);
      const names = await filesUnder(directory);
      assert.equal(names.some((name) => name.endsWith("soup-store.json") || name.includes("..")), false);
      for (const name of names) {
        assert.match(name, /^\.data\/sessions\/(?:[0-9a-f]{32}\.json|registry\.json)$/);
      }
      const anonymous = await getCircles(call("http://127.0.0.1:3000/api/circles", `${SESSION_COOKIE}=${encodeURIComponent("../" + id)}`));
      const body = await anonymous.json() as { circles: { name: string }[] };
      assert.equal(body.circles[0].name, "The Sunday Table");
      assert.equal(await readFile(sessionStorePath(id), "utf8"), before);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("session cap refuses active sessions and evicts written sessions only after an hour idle", async () => {
    await useDataDir();
    process.env.SOUP_MAX_SESSIONS = "2";
    try {
      assert.equal(MAX_VISITOR_SESSIONS, 200);
      assert.equal(VISITOR_TTL_MS, 24 * 60 * 60 * 1000);
      const alpha = await rename("Alpha");
      const beta = await rename("Beta");
      const cookieA = cookieHeader(alpha);
      const cookieB = cookieHeader(beta);
      const now = Date.now();
      await setSessionSeen(sessionId(cookieA), now);
      await setSessionSeen(sessionId(cookieB), now - 10_000);
      const refused = await rename("Gamma");
      assert.equal(refused.status, 503);
      assert.equal((await refused.json()).error, "Demo is busy, please try again later.");
      assert.equal(JSON.parse(await readFile(sessionStorePath(sessionId(cookieA)), "utf8"))[0].name, "Alpha");
      assert.equal(JSON.parse(await readFile(sessionStorePath(sessionId(cookieB)), "utf8"))[0].name, "Beta");

      await setSessionSeen(sessionId(cookieB), Date.now() - 60 * 60 * 1000 - 1);
      const gamma = await rename("Gamma");
      const cookieC = cookieHeader(gamma);
      assert.equal(gamma.status, 200);
      await assert.rejects(access(sessionStorePath(sessionId(cookieB))));
      assert.equal(JSON.parse(await readFile(sessionStorePath(sessionId(cookieA)), "utf8"))[0].name, "Alpha");
      assert.equal(JSON.parse(await readFile(sessionStorePath(sessionId(cookieC)), "utf8"))[0].name, "Gamma");
      assert.deepEqual(await circleNames(cookieB), ["The Sunday Table", "Weekend Club"]);
      const stillBusy = await rename("Revived", cookieB);
      assert.equal(stillBusy.status, 503);
      assert.deepEqual(await circleNames(cookieC), ["Gamma", "Weekend Club"]);

      await setSessionSeen(sessionId(cookieA), Date.now() - VISITOR_TTL_MS - 1000);
      const fresh = await rename("Fresh table");
      assert.equal(fresh.status, 200);
      await assert.rejects(access(sessionStorePath(sessionId(cookieA))));
      assert.deepEqual(await circleNames(cookieA), ["The Sunday Table", "Weekend Club"]);
    } finally {
      delete process.env.SOUP_MAX_SESSIONS;
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("session cap prefers evicting sessions that never wrote data", async () => {
    await useDataDir();
    process.env.SOUP_MAX_SESSIONS = "2";
    try {
      const alpha = await rename("Alpha");
      const cookieA = cookieHeader(alpha);
      const unwrittenId = "ab".repeat(16);
      await setSessionSeen(unwrittenId, Date.now());
      const beta = await rename("Beta");
      assert.equal(beta.status, 200);
      assert.equal(JSON.parse(await readFile(sessionStorePath(sessionId(cookieA)), "utf8"))[0].name, "Alpha");
      const registry = JSON.parse(await readFile(path.join(process.env.SOUP_DATA_DIR!, "sessions", "registry.json"), "utf8")) as { seen: Record<string, number> };
      assert.equal(registry.seen[unwrittenId], undefined);
      assert.equal(JSON.parse(await readFile(sessionStorePath(sessionId(cookieHeader(beta))), "utf8"))[0].name, "Beta");
    } finally {
      delete process.env.SOUP_MAX_SESSIONS;
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("write rate limit, secure cookies, blink keys, and stateless routes", async () => {
    await useDataDir();
    const originalGecko = process.env.COINGECKO_API_KEY;
    delete process.env.COINGECKO_API_KEY;
    process.env.SOUP_WRITE_RATE_LIMIT = "2";
    try {
      const ip = { "x-forwarded-for": "203.0.113.44" };
      const first = await rename("First write", undefined, ip);
      const second = await rename("Second write", undefined, ip);
      const third = await rename("Third write", undefined, ip);
      assert.equal(first.status, 200);
      assert.equal(second.status, 200);
      assert.equal(third.status, 429);
      assert.equal((await third.json()).error, "Too many changes from this network. Please wait a moment and try again.");
      assert.equal(third.headers.get("retry-after"), "60");
      assert.deepEqual(await circleNames(cookieHeader(first)), ["First write", "Weekend Club"]);

      const secure = await rename("Secure cookie", undefined, {}, "https://soup.selfhosters.me/api/circles/sunday-table");
      assert.match(secure.headers.getSetCookie()[0], /^__Host-soup_session=/);
      assert.match(secure.headers.getSetCookie()[0], /Secure/);
      const forwarded = await rename("Proxy cookie", undefined, { origin: "https://10.0.0.8", "x-forwarded-proto": "https" }, "http://10.0.0.8/api/circles/sunday-table");
      assert.match(forwarded.headers.getSetCookie()[0], /^__Host-soup_session=/);
      assert.match(forwarded.headers.getSetCookie()[0], /Secure/);
      assert.match(forwarded.headers.getSetCookie()[0], /HttpOnly/);
      assert.match(forwarded.headers.getSetCookie()[0], /SameSite=Lax/);
      assert.match(forwarded.headers.getSetCookie()[0], /Path=\//);
      assert.doesNotMatch(forwarded.headers.getSetCookie()[0], /Domain=/i);

      delete process.env.SOUP_WRITE_RATE_LIMIT;
      process.env.SOUP_WRITE_RATE_LIMIT = "1000";
      const owner = await patchCircle(call("http://127.0.0.1:3000/api/circles/sunday-table/splits/groceries", undefined, {
        method: "PATCH",
        body: JSON.stringify({ name: "Secret bowl", emoji: "🥕", paidBy: "maya", date: "Jul 21", totalUsd: 86.4, yourShareUsd: 21.6 }),
      }), splitContext);
      assert.equal(owner.status, 200);
      const ownerCookie = cookieHeader(owner);
      const other = cookieHeader(await rename("Someone else"));
      const context = { params: Promise.resolve({ id: "groceries" }) };
      const owned = await getAction(call("http://127.0.0.1:3000/api/actions/settle/groceries", ownerCookie), context);
      assert.equal(owned.status, 200);
      assert.equal(owned.headers.get("set-cookie"), null);
      const ownedBody = await owned.json();
      assert.match(ownedBody.title, /Secret bowl/);
      const href = ownedBody.links.actions[0].href as string;
      assert.match(href, /^\/api\/actions\/settle\/groceries\?k=[0-9a-f]{32}\.\d{10}\.[A-Za-z0-9_-]{43}$/);
      const registryPath = path.join(directory, ".data", "sessions", "registry.json");
      const registryBefore = await readFile(registryPath, "utf8");
      const wallet = await getAction(new Request(`http://127.0.0.1:3000${href}`), context);
      assert.match((await wallet.json()).title, /Secret bowl/);
      assert.equal(wallet.headers.get("set-cookie"), null);
      assert.equal(await readFile(registryPath, "utf8"), registryBefore);
      const livePost = await postAction(new Request(`http://127.0.0.1:3000${href}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }), context);
      assert.equal(livePost.status, 400);
      const bare = await getAction(new Request("http://127.0.0.1:3000/api/actions/settle/groceries"), context);
      assert.match((await bare.json()).title, /Sunday dinner groceries/);
      const stranger = await getAction(call("http://127.0.0.1:3000/api/actions/settle/groceries", other), context);
      assert.match((await stranger.json()).title, /Sunday dinner groceries/);
      const tampered = await getAction(new Request(`http://127.0.0.1:3000${href}x`), context);
      assert.equal(tampered.status, 404);
      const currentKey = new URL(`http://127.0.0.1:3000${href}`).searchParams.get("k")!;
      const [blinkId, , signature] = currentKey.split(".");
      const legacyLink = await getAction(new Request(`http://127.0.0.1:3000/api/actions/settle/groceries?k=${blinkId}.${signature}`), context);
      assert.equal(legacyLink.status, 404);
      assert.match((await legacyLink.json()).message, /unavailable or expired/);
      process.env.SOUP_MAX_SESSIONS = "1";
      const allSessions = JSON.parse(await readFile(registryPath, "utf8")) as { seen: Record<string, number> };
      const idleSince = Date.now() - 60 * 60 * 1000 - 10_000;
      for (const id of Object.keys(allSessions.seen)) {
        await setSessionSeen(id, idleSince + (id === sessionId(ownerCookie) ? 0 : 1_000));
      }
      await rename("Evictor");
      assert.equal((await getAction(new Request(`http://127.0.0.1:3000${href}`), context)).status, 404);
      assert.equal((await postAction(new Request(`http://127.0.0.1:3000${href}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }), context)).status, 404);
      delete process.env.SOUP_MAX_SESSIONS;
      process.env.SOUP_ACTION_RATE_LIMIT = "1";
      const actionHeaders = { "cf-connecting-ip": "203.0.113.90", "x-forwarded-for": "1.2.3.4" };
      const allowed = await getAction(new Request("http://127.0.0.1:3000/api/actions/settle/groceries", { headers: actionHeaders }), context);
      const throttled = await postAction(new Request("http://127.0.0.1:3000/api/actions/settle/groceries", { method: "POST", headers: { ...actionHeaders, "x-forwarded-for": "9.9.9.9", "content-type": "application/json" }, body: "{}" }), context);
      assert.equal(allowed.status, 200);
      assert.equal(throttled.status, 429);
      assert.equal(throttled.headers.get("retry-after"), "60");

      const health = await getHealth();
      const catalog = await getActionsJson();
      const quote = await getFx(new Request("http://127.0.0.1:3000/api/fx?token=SOL"));
      assert.equal(health.status, 200);
      assert.equal(catalog.status, 200);
      assert.equal(quote.status, 503);
      assert.equal(health.headers.get("set-cookie"), null);
      assert.equal(catalog.headers.get("set-cookie"), null);
      assert.equal(quote.headers.get("set-cookie"), null);
    } finally {
      if (originalGecko === undefined) delete process.env.COINGECKO_API_KEY;
      else process.env.COINGECKO_API_KEY = originalGecko;
      delete process.env.SOUP_WRITE_RATE_LIMIT;
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("spoofed X-Forwarded-For does not reset rate limits", async () => {
    await useDataDir();
    process.env.SOUP_WRITE_RATE_LIMIT = "1";
    try {
      assert.equal(normalizeClientIp("2001:db8:1:2::1"), normalizeClientIp("2001:db8:1:2::abcd"));
      assert.notEqual(normalizeClientIp("2001:db8:1:2::1"), normalizeClientIp("2001:db8:1:3::1"));
      assert.equal(normalizeClientIp("999.1.1.1"), null);
      const headers = (forwarded: string, connecting: string) => ({ "x-forwarded-for": forwarded, "cf-connecting-ip": connecting });
      assert.equal((await rename("A", undefined, headers("1.1.1.1", "203.0.113.10"))).status, 200);
      assert.equal((await rename("B", undefined, headers("8.8.8.8", "203.0.113.10"))).status, 429);
      assert.equal((await rename("C", undefined, headers("1.1.1.1", "203.0.113.11"))).status, 200);
      assert.equal((await rename("D", undefined, { "x-forwarded-for": "1.1.1.1, 198.51.100.20" })).status, 200);
      assert.equal((await rename("E", undefined, { "x-forwarded-for": "9.9.9.9, 198.51.100.20" })).status, 429);
      assert.equal((await rename("F", undefined, { "cf-connecting-ip": "2001:db8:1:2::1" })).status, 200);
      assert.equal((await rename("G", undefined, { "cf-connecting-ip": "2001:db8:1:2::abcd" })).status, 429);
      assert.equal((await rename("H", undefined, { "cf-connecting-ip": "2001:db8:1:3::1" })).status, 200);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("cookie-less reads cannot evict written sessions, and an evicted cookie can start over", async () => {
    await useDataDir();
    process.env.SOUP_MAX_SESSIONS = "2";
    process.env.SOUP_BIND_RATE_LIMIT = "2";
    try {
      const alpha = await rename("Stay A", undefined, { "cf-connecting-ip": "203.0.113.50", "x-forwarded-for": "1.1.1.1" });
      const beta = await rename("Stay B", undefined, { "cf-connecting-ip": "203.0.113.50", "x-forwarded-for": "8.8.8.8" });
      const blocked = await rename("Stay C", undefined, { "cf-connecting-ip": "203.0.113.50", "x-forwarded-for": "9.9.9.9" });
      assert.equal(alpha.status, 200);
      assert.equal(beta.status, 200);
      assert.equal(blocked.status, 429);
      assert.equal(blocked.headers.get("retry-after"), "60");
      for (let i = 0; i < 12; i++) {
        const response = await getCircles(call("http://127.0.0.1:3000/api/circles", undefined, { headers: { "x-forwarded-for": `1.2.3.${i}` } }));
        assert.equal(response.status, 200);
        assert.equal(response.headers.getSetCookie().length, 0);
      }
      assert.equal(JSON.parse(await readFile(sessionStorePath(sessionId(cookieHeader(alpha))), "utf8"))[0].name, "Stay A");
      assert.equal(JSON.parse(await readFile(sessionStorePath(sessionId(cookieHeader(beta))), "utf8"))[0].name, "Stay B");
      process.env.SOUP_BIND_RATE_LIMIT = "1000";
      process.env.SOUP_MAX_SESSIONS = "1";
      const idleSince = Date.now() - 60 * 60 * 1000 - 1;
      await setSessionSeen(sessionId(cookieHeader(alpha)), idleSince);
      await setSessionSeen(sessionId(cookieHeader(beta)), idleSince);
      const newest = cookieHeader(await rename("Newest"));
      await assert.rejects(access(sessionStorePath(sessionId(cookieHeader(alpha)))));
      await setSessionSeen(sessionId(newest), Date.now() - 60 * 60 * 1000 - 1);
      const revived = await rename("Back", cookieHeader(alpha));
      assert.equal(revived.status, 200);
      assert.deepEqual(await circleNames(cookieHeader(revived)), ["Back", "Weekend Club"]);
      await setSessionSeen(sessionId(cookieHeader(revived)), Date.now() - 60 * 60 * 1000 - 1);
      assert.notEqual((await circleNames(cookieHeader(await rename("Other person", undefined, { "cf-connecting-ip": "203.0.113.80" }))))[0], "Back");
    } finally {
      delete process.env.SOUP_MAX_SESSIONS;
      delete process.env.SOUP_BIND_RATE_LIMIT;
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("duplicate cookies, public https cookies, hydrate, cleanup, and busy eviction", async () => {
    await useDataDir();
    try {
      process.env.SOUP_PUBLIC_ORIGIN = "https://soup.selfhosters.me";
      const secure = await patchCircle(call("http://127.0.0.1:3000/api/circles/sunday-table", undefined, {
        method: "PATCH",
        headers: { origin: "https://soup.selfhosters.me" },
        body: JSON.stringify({ name: "Public https", description: "Good food, better company.", emoji: "🍅" }),
      }), circleContext);
      assert.equal(secure.status, 200);
      const secureCookie = secure.headers.getSetCookie()[0];
      assert.match(secureCookie, /^__Host-soup_session=/);
      assert.match(secureCookie, /Secure/);
      assert.match(secureCookie, /Path=\//);
      assert.match(secureCookie, /Max-Age=86400/);
      delete process.env.SOUP_PUBLIC_ORIGIN;

      const owner = await rename("Dup owner");
      const good = cookieHeader(owner);
      const stale = `${SESSION_COOKIE}=${"ab".repeat(16)}.${"a".repeat(43)}`;
      assert.deepEqual(await circleNames(`${stale}; ${good}`), ["Dup owner", "Weekend Club"]);
      assert.deepEqual(await circleNames(`${good}; ${SESSION_COOKIE}=${encodeURIComponent("../etc/passwd")}`), ["Dup owner", "Weekend Club"]);

      const source = process.env.SOUP_DATA_DIR!;
      const id = sessionId(good);
      const registry = JSON.parse(await readFile(path.join(source, "sessions", "registry.json"), "utf8")) as { seen: Record<string, number> };
      assert.equal(typeof registry.seen[id], "number");
      const copy = path.join(directory, "copy");
      await cp(source, copy, { recursive: true });
      const staleTmp = path.join(copy, "sessions", "stale.json.tmp");
      const freshTmp = path.join(copy, "sessions", "fresh.json.tmp");
      await writeFile(staleTmp, "partial");
      await writeFile(freshTmp, "partial");
      const old = new Date(Date.now() - 120_000);
      await utimes(staleTmp, old, old);
      process.env.SOUP_DATA_DIR = copy;
      assert.deepEqual(await circleNames(good), ["Dup owner", "Weekend Club"]);
      await assert.rejects(access(staleTmp));
      assert.equal(await readFile(freshTmp, "utf8"), "partial");

      delete process.env.SOUP_MAX_SESSIONS;
      process.env.SOUP_DATA_DIR = source;
      await writeFile(sessionStorePath(id), "{nope");
      assert.deepEqual(await circleNames(good), ["The Sunday Table", "Weekend Club"]);
      const sessions = path.dirname(sessionStorePath(id));
      assert.ok((await readdir(sessions)).some((name) => name.startsWith(`${id}.json.`) && name.endsWith(".bak")));
      process.env.SOUP_MAX_SESSIONS = "1";
      await setSessionSeen(id, Date.now() - 60 * 60 * 1000 - 1);
      await rename("Replacement");
      assert.equal((await readdir(sessions)).some((name) => name.startsWith(id)), false);

      process.env.SOUP_SESSION_MAX_BYTES = "32";
      process.env.SOUP_MAX_SESSIONS = "10";
      assert.equal((await rename("Too big")).status, 413);

      delete process.env.SOUP_SESSION_MAX_BYTES;
      delete process.env.SOUP_MAX_SESSIONS;
      const held = await rename("Held");
      const heldCookie = cookieHeader(held);
      const heldId = sessionId(heldCookie);
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const running = visitorContext.run({ kind: "session", id: heldId }, () => withStore(async (circles) => {
        circles[0].name = "Held open";
        await gate;
      }, true));
      for (let i = 0; i < 50 && !sessionIsBusy(heldId); i++) await new Promise((resolve) => setTimeout(resolve, 5));
      assert.equal(sessionIsBusy(heldId), true);
      process.env.SOUP_MAX_SESSIONS = "1";
      const intruder = await rename("Intruder");
      assert.equal(intruder.status, 503);
      assert.equal((await intruder.json()).error, "Demo is busy, please try again later.");
      assert.equal(JSON.parse(await readFile(sessionStorePath(heldId), "utf8"))[0].name, "Held");
      release();
      await running;
      assert.equal(JSON.parse(await readFile(sessionStorePath(heldId), "utf8"))[0].name, "Held open");

      delete process.env.SOUP_MAX_SESSIONS;
      const concurrent = cookieHeader(await rename("First concurrent"));
      await Promise.all([rename("Left", concurrent), rename("Right", concurrent)]);
      const settled = (await circleNames(concurrent))[0];
      assert.ok(settled === "Left" || settled === "Right");
      JSON.parse(await readFile(sessionStorePath(sessionId(concurrent)), "utf8"));
    } finally {
      delete process.env.SOUP_PUBLIC_ORIGIN;
      delete process.env.SOUP_MAX_SESSIONS;
      delete process.env.SOUP_SESSION_MAX_BYTES;
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("https cookies, embedded IPv6, global bind cap, and expired Blink keys", async () => {
    await useDataDir();
    const originalGecko = process.env.COINGECKO_API_KEY;
    delete process.env.COINGECKO_API_KEY;
    try {
      process.env.SOUP_PUBLIC_ORIGIN = "https://soup.selfhosters.me";
      const created = await patchCircle(call("http://127.0.0.1:3000/api/circles/sunday-table", undefined, {
        method: "PATCH",
        headers: { origin: "https://soup.selfhosters.me" },
        body: JSON.stringify({ name: "Host only", description: "Good food, better company.", emoji: "🍅" }),
      }), circleContext);
      assert.equal(created.status, 200);
      const host = cookieHeader(created);
      assert.match(host, /^__Host-soup_session=/);
      const token = decodeURIComponent(host.slice(host.indexOf("=") + 1));
      const plain = `${SESSION_COOKIE}=${token}`;
      const ignored = await getCircles(call("http://127.0.0.1:3000/api/circles", plain));
      assert.equal((await ignored.json() as { circles: { name: string }[] }).circles[0].name, "The Sunday Table");
      assert.ok(ignored.headers.getSetCookie().some((value) => value.startsWith(`${SESSION_COOKIE}=;`) && value.includes("Max-Age=0")));
      const accepted = await getCircles(call("http://127.0.0.1:3000/api/circles", `${plain}; ${host}`));
      assert.equal((await accepted.json() as { circles: { name: string }[] }).circles[0].name, "Host only");
      delete process.env.SOUP_PUBLIC_ORIGIN;

      assert.equal(normalizeClientIp("64:ff9b::1.2.3.4"), normalizeClientIp("64:ff9b::5.6.7.8"));
      assert.notEqual(normalizeClientIp("64:ff9b::1.2.3.4"), normalizeClientIp("64:ff9b:1::1.2.3.4"));
      process.env.SOUP_WRITE_RATE_LIMIT = "1";
      assert.equal((await rename("Embedded", undefined, { "cf-connecting-ip": "64:ff9b::1.2.3.4" })).status, 200);
      assert.equal((await rename("Same prefix", undefined, { "cf-connecting-ip": "64:ff9b::9.9.9.9" })).status, 429);
      assert.equal((await rename("Other prefix", undefined, { "cf-connecting-ip": "64:ff9b:1::1.2.3.4" })).status, 200);
      delete process.env.SOUP_WRITE_RATE_LIMIT;
      process.env.SOUP_WRITE_RATE_LIMIT = "1000";

      const originalDir = process.env.SOUP_DATA_DIR;
      process.env.SOUP_DATA_DIR = path.join(directory, "global-bind");
      process.env.SOUP_BIND_GLOBAL_LIMIT = "2";
      process.env.SOUP_BIND_RATE_LIMIT = "100";
      assert.equal((await rename("Global A", undefined, { "cf-connecting-ip": "203.0.113.21" })).status, 200);
      assert.equal((await rename("Global B", undefined, { "cf-connecting-ip": "203.0.113.22" })).status, 200);
      const globalCap = await rename("Global C", undefined, { "cf-connecting-ip": "203.0.113.23" });
      assert.equal(globalCap.status, 429);
      assert.equal(globalCap.headers.get("retry-after"), "60");
      delete process.env.SOUP_BIND_GLOBAL_LIMIT;
      process.env.SOUP_DATA_DIR = originalDir;

      const owner = await patchCircle(call("http://127.0.0.1:3000/api/circles/sunday-table/splits/groceries", undefined, {
        method: "PATCH",
        body: JSON.stringify({ name: "Secret bowl", emoji: "🥕", paidBy: "maya", date: "Jul 21", totalUsd: 86.4, yourShareUsd: 21.6 }),
      }), splitContext);
      const context = { params: Promise.resolve({ id: "groceries" }) };
      const metadata = await getAction(call("http://127.0.0.1:3000/api/actions/settle/groceries", cookieHeader(owner)), context);
      const href = (await metadata.json()).links.actions[0].href as string;
      const currentKey = new URL(`http://127.0.0.1:3000${href}`).searchParams.get("k")!;
      const [keyId, , keyMac] = currentKey.split(".");
      assert.equal((await getAction(new Request(`http://127.0.0.1:3000/api/actions/settle/groceries?k=${keyId}.${keyMac}`), context)).status, 404);
      const id = sessionId(cookieHeader(owner));
      const originalNow = Date.now;
      try {
        Date.now = () => originalNow() - 2 * 60 * 60 * 1000;
        const expiredPath = actionPathFor({ kind: "session", id }, "groceries");
        Date.now = originalNow;
        const expiredLink = await getAction(new Request(`http://127.0.0.1:3000${expiredPath}`), context);
        assert.equal(expiredLink.status, 404);
        assert.match((await expiredLink.json()).message, /unavailable or expired/);
      } finally {
        Date.now = originalNow;
      }
      await setSessionSeen(id, Date.now() - VISITOR_TTL_MS - 1000);
      assert.equal((await getAction(new Request(`http://127.0.0.1:3000${href}`), context)).status, 404);
      assert.equal(JSON.parse(await readFile(sessionStorePath(id), "utf8"))[0].splits[0].name, "Secret bowl");
      process.env.SOUP_ACTION_RATE_LIMIT = "1";
      const actionHeaders = { "cf-connecting-ip": "203.0.113.70" };
      assert.equal((await getAction(new Request("http://127.0.0.1:3000/api/actions/settle/groceries", { headers: actionHeaders }), context)).status, 200);
      const throttled = await postAction(new Request("http://127.0.0.1:3000/api/actions/settle/groceries", { method: "POST", headers: { ...actionHeaders, "content-type": "application/json" }, body: "{}" }), context);
      assert.equal(throttled.status, 429);
      assert.equal(throttled.headers.get("retry-after"), "60");

      const crafted = path.join(directory, "hydrate-both");
      await mkdir(path.join(crafted, "sessions"), { recursive: true });
      const ids = ["a", "b", "c", "d"].map((character) => character.repeat(32));
      const seenAt = Date.now();
      await writeFile(path.join(crafted, "sessions", "registry.json"), JSON.stringify({ seen: {
        [ids[0]]: seenAt - VISITOR_TTL_MS - 5000,
        [ids[1]]: seenAt,
        [ids[2]]: seenAt,
        [ids[3]]: seenAt,
      } }));
      process.env.SOUP_MAX_SESSIONS = "2";
      process.env.SOUP_DATA_DIR = crafted;
      assert.equal((await getCircles(call("http://127.0.0.1:3000/api/circles"))).status, 200);
      const hydrated = JSON.parse(await readFile(path.join(crafted, "sessions", "registry.json"), "utf8")) as { seen: Record<string, number> };
      assert.equal(hydrated.seen[ids[0]], undefined);
      assert.equal(Object.keys(hydrated.seen).length, 2);
    } finally {
      if (originalGecko === undefined) delete process.env.COINGECKO_API_KEY;
      else process.env.COINGECKO_API_KEY = originalGecko;
      delete process.env.SOUP_PUBLIC_ORIGIN;
      delete process.env.SOUP_WRITE_RATE_LIMIT;
      delete process.env.SOUP_BIND_GLOBAL_LIMIT;
      delete process.env.SOUP_BIND_RATE_LIMIT;
      delete process.env.SOUP_ACTION_RATE_LIMIT;
      delete process.env.SOUP_MAX_SESSIONS;
      await rm(directory, { recursive: true, force: true });
    }
  });

  test.after(() => {
    const restore = (key: "SOUP_DATA_DIR" | "SOUP_SESSION_ISOLATION" | "SOUP_SESSION_SECRET" | "SOUP_MAX_SESSIONS" | "SOUP_WRITE_RATE_LIMIT" | "SOUP_BIND_RATE_LIMIT" | "SOUP_BIND_GLOBAL_LIMIT" | "SOUP_ACTION_RATE_LIMIT" | "SOUP_TRUSTED_PROXY_HOPS" | "SOUP_TRUSTED_IP_HEADER" | "SOUP_SESSION_MAX_BYTES" | "SOUP_PUBLIC_ORIGIN" | "COINGECKO_API_KEY", value: string | undefined) => {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    };
    restore("SOUP_DATA_DIR", previous.data);
    restore("SOUP_SESSION_ISOLATION", previous.isolation);
    restore("SOUP_SESSION_SECRET", previous.secret);
    restore("SOUP_MAX_SESSIONS", previous.max);
    restore("SOUP_WRITE_RATE_LIMIT", previous.write);
    restore("SOUP_BIND_RATE_LIMIT", previous.bind);
    restore("SOUP_BIND_GLOBAL_LIMIT", previous.globalBind);
    restore("SOUP_ACTION_RATE_LIMIT", previous.action);
    restore("SOUP_TRUSTED_PROXY_HOPS", previous.hops);
    restore("SOUP_TRUSTED_IP_HEADER", previous.trusted);
    restore("SOUP_SESSION_MAX_BYTES", previous.maxBytes);
    restore("SOUP_PUBLIC_ORIGIN", previous.origin);
    restore("COINGECKO_API_KEY", previous.gecko);
  });
});
