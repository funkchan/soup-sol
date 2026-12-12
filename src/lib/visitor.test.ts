import { strict as assert } from "node:assert";
import { access, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { GET as getActionsJson } from "../app/actions.json/route";
import { GET as getAction } from "../app/api/actions/settle/[id]/route";
import { PATCH as patchCircle } from "../app/api/circles/[id]/[[...path]]/route";
import { GET as getCircles, POST as postCircles } from "../app/api/circles/route";
import { GET as getFx } from "../app/api/fx/route";
import { GET as getHealth } from "../app/api/health/route";
import { circles as seedCircles } from "./schema";
import { sessionStorePath } from "./store";
import { issueSessionToken, MAX_VISITOR_SESSIONS, SESSION_COOKIE, setSessionSeen, verifySessionToken, VISITOR_TTL_MS } from "./visitor";

const circleContext = { params: Promise.resolve({ id: "sunday-table" }) };
const splitContext = { params: Promise.resolve({ id: "sunday-table", path: ["splits", "groceries"] }) };

function call(url: string, cookie?: string, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers);
  headers.set("origin", new URL(url).origin);
  if (cookie) headers.set("cookie", cookie);
  if (init.body !== undefined && !headers.has("content-type")) headers.set("content-type", "application/json");
  return new Request(url, { ...init, headers });
}

function cookieHeader(response: Response): string {
  const raw = response.headers.getSetCookie().find((value) => value.startsWith(`${SESSION_COOKIE}=`));
  assert.ok(raw);
  const token = decodeURIComponent(raw.split(";")[0].slice(`${SESSION_COOKIE}=`.length));
  return `${SESSION_COOKIE}=${token}`;
}

function sessionId(cookie: string): string {
  return cookie.slice(`${SESSION_COOKIE}=`.length).split(".")[0];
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

async function rename(name: string, cookie?: string, extra: Record<string, string> = {}): Promise<Response> {
  return patchCircle(call("http://127.0.0.1:3000/api/circles/sunday-table", cookie, {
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
    origin: process.env.SOUP_PUBLIC_ORIGIN,
    gecko: process.env.COINGECKO_API_KEY,
  };
  let directory = "";

  async function useDataDir() {
    directory = await mkdtemp(path.join(tmpdir(), "soup-visitor-"));
    process.env.SOUP_DATA_DIR = path.join(directory, ".data");
    process.env.SOUP_SESSION_ISOLATION = "1";
    process.env.SOUP_SESSION_SECRET = "test-session-secret-please-change";
    delete process.env.SOUP_PUBLIC_ORIGIN;
    delete process.env.SOUP_MAX_SESSIONS;
    delete process.env.SOUP_WRITE_RATE_LIMIT;
    delete process.env.SOUP_BIND_RATE_LIMIT;
  }

  test("two visitors cannot see or overwrite each other's writes", async () => {
    await useDataDir();
    try {
      const first = await getCircles(call("http://127.0.0.1:3000/api/circles"));
      const second = await getCircles(call("http://127.0.0.1:3000/api/circles"));
      const cookieA = cookieHeader(first);
      const cookieB = cookieHeader(second);
      assert.notEqual(sessionId(cookieA), sessionId(cookieB));
      assert.match(first.headers.getSetCookie()[0], /HttpOnly/);
      assert.match(first.headers.getSetCookie()[0], /SameSite=Lax/);
      assert.equal(first.headers.getSetCookie()[0].includes("Secure"), false);

      const renamed = await rename("Visitor A table", cookieA);
      assert.equal(renamed.status, 200);
      const created = await postCircles(call("http://127.0.0.1:3000/api/circles", cookieA, {
        method: "POST",
        body: JSON.stringify({ name: "Only A", description: "private", emoji: "🥣", member: { name: "Ada", initials: "AD", color: "#e5aa83", wallet: "AQzSjXHygbwAAXRwmtdfdEVqB9nTrhf1eAom3r8KRC7" } }),
      }));
      assert.equal(created.status, 201);

      assert.deepEqual(await circleNames(cookieA), ["Visitor A table", "Weekend Club", "Only A"]);
      assert.deepEqual(await circleNames(cookieB), ["The Sunday Table", "Weekend Club"]);
      assert.equal((await rename("Visitor B table", cookieB)).status, 200);
      assert.deepEqual(await circleNames(cookieA), ["Visitor A table", "Weekend Club", "Only A"]);
      assert.deepEqual(await circleNames(cookieB), ["Visitor B table", "Weekend Club"]);
      assert.deepEqual(await circleNames(), ["The Sunday Table", "Weekend Club"]);
      assert.equal(seedCircles[0].name, "The Sunday Table");
      await assert.rejects(access(path.join(directory, ".data", "soup-store.json")));
      const aFile = JSON.parse(await readFile(sessionStorePath(sessionId(cookieA)), "utf8")) as { name: string }[];
      const bFile = JSON.parse(await readFile(sessionStorePath(sessionId(cookieB)), "utf8")) as { name: string }[];
      assert.equal(aFile[0].name, "Visitor A table");
      assert.equal(bFile[0].name, "Visitor B table");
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

      const renamed = await rename("Keep mine", cookieHeader(await getCircles(call("http://127.0.0.1:3000/api/circles"))));
      const cookie = cookieHeader(renamed);
      const id = sessionId(cookie);
      const before = await readFile(sessionStorePath(id), "utf8");
      const flipped = cookie.slice(0, -1) + (cookie.endsWith("a") ? "b" : "a");
      const traversal = ["../soup-store.json", "..\\..\\etc\\passwd", "/etc/passwd", `${id}.not-a-mac`, `${"f".repeat(32)}.${"a".repeat(43)}`];
      for (const value of [flipped.slice(`${SESSION_COOKIE}=`.length), ...traversal]) {
        const response = await rename("Stolen", `${SESSION_COOKIE}=${encodeURIComponent(value)}`);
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

  test("session cap evicts the least recently used store and idle sessions expire", async () => {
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
      const gamma = await rename("Gamma");
      const cookieC = cookieHeader(gamma);
      await assert.rejects(access(sessionStorePath(sessionId(cookieB))));
      assert.equal(JSON.parse(await readFile(sessionStorePath(sessionId(cookieA)), "utf8"))[0].name, "Alpha");
      assert.equal(JSON.parse(await readFile(sessionStorePath(sessionId(cookieC)), "utf8"))[0].name, "Gamma");
      assert.deepEqual(await circleNames(cookieB), ["The Sunday Table", "Weekend Club"]);

      const expired = await rename("Old table");
      const cookieOld = cookieHeader(expired);
      await setSessionSeen(sessionId(cookieOld), Date.now() - VISITOR_TTL_MS - 1000);
      await rename("Fresh table");
      await assert.rejects(access(sessionStorePath(sessionId(cookieOld))));
      assert.deepEqual(await circleNames(cookieOld), ["The Sunday Table", "Weekend Club"]);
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
      assert.deepEqual(await circleNames(cookieHeader(first)), ["First write", "Weekend Club"]);

      const secure = await getCircles(new Request("https://soup.selfhosters.me/api/circles"));
      assert.match(secure.headers.getSetCookie()[0], /Secure/);
      const forwarded = await getCircles(new Request("http://10.0.0.8/api/circles", { headers: { "x-forwarded-proto": "https" } }));
      assert.match(forwarded.headers.getSetCookie()[0], /Secure/);
      assert.match(forwarded.headers.getSetCookie()[0], /HttpOnly/);
      assert.match(forwarded.headers.getSetCookie()[0], /SameSite=Lax/);

      delete process.env.SOUP_WRITE_RATE_LIMIT;
      const owner = await patchCircle(call("http://127.0.0.1:3000/api/circles/sunday-table/splits/groceries", cookieHeader(await getCircles(call("http://127.0.0.1:3000/api/circles"))), {
        method: "PATCH",
        body: JSON.stringify({ name: "Secret bowl", emoji: "🥕", paidBy: "maya", date: "Jul 21", totalUsd: 86.4, yourShareUsd: 21.6 }),
      }), splitContext);
      assert.equal(owner.status, 200);
      const ownerCookie = cookieHeader(owner);
      const other = cookieHeader(await getCircles(call("http://127.0.0.1:3000/api/circles")));
      const context = { params: Promise.resolve({ id: "groceries" }) };
      const owned = await getAction(call("http://127.0.0.1:3000/api/actions/settle/groceries", ownerCookie), context);
      assert.equal(owned.status, 200);
      assert.equal(owned.headers.get("set-cookie"), null);
      const ownedBody = await owned.json();
      assert.match(ownedBody.title, /Secret bowl/);
      const href = ownedBody.links.actions[0].href as string;
      assert.match(href, /^\/api\/actions\/settle\/groceries\?k=/);
      const wallet = await getAction(new Request(`http://127.0.0.1:3000${href}`), context);
      assert.match((await wallet.json()).title, /Secret bowl/);
      assert.equal(wallet.headers.get("set-cookie"), null);
      const bare = await getAction(new Request("http://127.0.0.1:3000/api/actions/settle/groceries"), context);
      assert.match((await bare.json()).title, /Sunday dinner groceries/);
      const stranger = await getAction(call("http://127.0.0.1:3000/api/actions/settle/groceries", other), context);
      assert.match((await stranger.json()).title, /Sunday dinner groceries/);
      const tampered = await getAction(new Request(`http://127.0.0.1:3000${href}x`), context);
      assert.equal(tampered.status, 404);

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

  test.after(() => {
    const restore = (key: "SOUP_DATA_DIR" | "SOUP_SESSION_ISOLATION" | "SOUP_SESSION_SECRET" | "SOUP_MAX_SESSIONS" | "SOUP_WRITE_RATE_LIMIT" | "SOUP_BIND_RATE_LIMIT" | "SOUP_PUBLIC_ORIGIN" | "COINGECKO_API_KEY", value: string | undefined) => {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    };
    restore("SOUP_DATA_DIR", previous.data);
    restore("SOUP_SESSION_ISOLATION", previous.isolation);
    restore("SOUP_SESSION_SECRET", previous.secret);
    restore("SOUP_MAX_SESSIONS", previous.max);
    restore("SOUP_WRITE_RATE_LIMIT", previous.write);
    restore("SOUP_BIND_RATE_LIMIT", previous.bind);
    restore("SOUP_PUBLIC_ORIGIN", previous.origin);
    restore("COINGECKO_API_KEY", previous.gecko);
  });
});
