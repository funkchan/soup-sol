import "server-only";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { requestIsHttps } from "./request-origin";
import { dataDirectory, sessionStorePath } from "./store";
import { visitorContext, type VisitorMode } from "./visitor-context";

export const SESSION_COOKIE = "soup_session";
export const MAX_VISITOR_SESSIONS = 200;
export const VISITOR_TTL_MS = 24 * 60 * 60 * 1000;
const WRITE_LIMIT = 60;
const BIND_LIMIT = 60;
const WINDOW_MS = 60_000;
const SESSION_ID = /^[0-9a-f]{32}$/;
const MAC = /^[A-Za-z0-9_-]{43}$/;

const processSecret = randomBytes(32).toString("hex");

type Runtime = {
  directory: string;
  registry: Map<string, number>;
  hydrated: boolean;
  chain: Promise<void>;
  writes: Map<string, number[]>;
  binds: Map<string, number[]>;
};

type Opened =
  | { type: "ready"; mode: VisitorMode; setCookie?: string }
  | { type: "reject" };

function runtime(): Runtime {
  const g = globalThis as typeof globalThis & { __soupVisitor?: Runtime };
  if (!g.__soupVisitor) {
    g.__soupVisitor = { directory: "", registry: new Map(), hydrated: false, chain: Promise.resolve(), writes: new Map(), binds: new Map() };
  }
  return g.__soupVisitor;
}

function lock<T>(fn: () => Promise<T>): Promise<T> {
  const rt = runtime();
  const run = rt.chain.then(fn, fn);
  rt.chain = run.then(() => undefined, () => undefined);
  return run;
}

function secret(): string {
  const configured = process.env.SOUP_SESSION_SECRET?.trim();
  return configured ? configured : processSecret;
}

function mac(purpose: string, ...parts: string[]): string {
  const hmac = createHmac("sha256", secret());
  hmac.update(purpose);
  for (const part of parts) {
    hmac.update("\0");
    hmac.update(String(Buffer.byteLength(part)));
    hmac.update("\0");
    hmac.update(part);
  }
  return hmac.digest("base64url");
}

export function issueSessionToken(id: string): string {
  if (!SESSION_ID.test(id)) throw new Error("Invalid session id.");
  return `${id}.${mac("session", id)}`;
}

export function verifySessionToken(token: string): string | null {
  const match = /^([0-9a-f]{32})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!match) return null;
  const expected = mac("session", match[1]);
  const left = Buffer.from(match[2]);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null;
  return match[1];
}

export function visitorSessionCapacity(): number {
  const raw = process.env.SOUP_MAX_SESSIONS;
  if (raw && /^[1-9]\d{0,4}$/.test(raw)) {
    const value = Number(raw);
    if (value >= 1 && value <= 10000) return value;
  }
  return MAX_VISITOR_SESSIONS;
}

function rateLimit(name: "SOUP_WRITE_RATE_LIMIT" | "SOUP_BIND_RATE_LIMIT", fallback: number): number {
  const raw = process.env[name];
  if (raw === "0") return Number.POSITIVE_INFINITY;
  if (raw && /^[1-9]\d{0,5}$/.test(raw)) return Number(raw);
  return fallback;
}

// Unit tests that call route handlers without cookies still share one file.
// Production and next dev never take this path.
function legacyAllowed(): boolean {
  if (process.env.SOUP_SESSION_ISOLATION === "1") return false;
  if (process.env.NODE_ENV === "production") return false;
  return process.env.NODE_TEST_CONTEXT === "child" || process.env.NODE_TEST_CONTEXT === "child-v8";
}

function clientKey(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const raw = forwarded || request.headers.get("x-real-ip")?.trim() || "unknown";
  return raw.slice(0, 64);
}

function take(map: Map<string, number[]>, key: string, max: number, now: number): boolean {
  const recent = (map.get(key) ?? []).filter((stamp) => now - stamp < WINDOW_MS);
  if (recent.length >= max) {
    map.set(key, recent);
    return false;
  }
  recent.push(now);
  map.set(key, recent);
  if (map.size > 4096) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  return true;
}

function readCookie(request: Request): string | null {
  const header = request.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() !== SESSION_COOKIE) continue;
    try { return decodeURIComponent(part.slice(eq + 1).trim()); } catch { return ""; }
  }
  return null;
}

export function sessionCookie(token: string, request: Request): string {
  const parts = [`${SESSION_COOKIE}=${encodeURIComponent(token)}`, "HttpOnly", "SameSite=Lax", "Path=/", `Max-Age=${Math.floor(VISITOR_TTL_MS / 1000)}`];
  if (requestIsHttps(request)) parts.push("Secure");
  return parts.join("; ");
}

function blinkMac(sessionId: string, settlementId: string): string | null {
  if (!SESSION_ID.test(sessionId) || settlementId.length < 1 || settlementId.length > 128) return null;
  return mac("blink", sessionId, settlementId);
}

export function actionPathFor(mode: VisitorMode | undefined, settlementId: string): string {
  const base = `/api/actions/settle/${encodeURIComponent(settlementId)}`;
  if (!mode || mode.kind !== "session") return base;
  const key = blinkMac(mode.id, settlementId);
  return key ? `${base}?k=${encodeURIComponent(key)}` : base;
}

async function persist(dir: string, registry: Map<string, number>) {
  const folder = path.join(dir, "sessions");
  await mkdir(folder, { recursive: true });
  const file = path.join(folder, "registry.json");
  const temporary = `${file}.${randomUUID()}.tmp`;
  const seen: Record<string, number> = {};
  for (const [id, at] of registry) seen[id] = at;
  await writeFile(temporary, JSON.stringify({ seen }), { mode: 0o600 });
  await rename(temporary, file);
}

async function removeSession(registry: Map<string, number>, id: string) {
  registry.delete(id);
  await rm(sessionStorePath(id), { force: true });
}

async function evictExpired(registry: Map<string, number>, now: number): Promise<boolean> {
  let removed = false;
  for (const [id, seen] of [...registry]) {
    if (now - seen > VISITOR_TTL_MS) {
      await removeSession(registry, id);
      removed = true;
    }
  }
  return removed;
}

async function evictOverflow(registry: Map<string, number>): Promise<boolean> {
  let removed = false;
  while (registry.size >= visitorSessionCapacity()) {
    let oldestId: string | undefined;
    let oldest = Infinity;
    for (const [id, seen] of registry) {
      if (seen < oldest) { oldest = seen; oldestId = id; }
    }
    if (!oldestId) break;
    await removeSession(registry, oldestId);
    removed = true;
  }
  return removed;
}

async function evict(registry: Map<string, number>, now: number): Promise<boolean> {
  const expired = await evictExpired(registry, now);
  const overflow = await evictOverflow(registry);
  return expired || overflow;
}

async function hydrate() {
  const rt = runtime();
  const dir = dataDirectory();
  if (rt.hydrated && rt.directory === dir) return;
  rt.directory = dir;
  rt.hydrated = false;
  rt.registry = new Map();
  rt.writes = new Map();
  rt.binds = new Map();
  try {
    const parsed: unknown = JSON.parse(await readFile(path.join(dir, "sessions", "registry.json"), "utf8"));
    if (parsed && typeof parsed === "object" && "seen" in parsed && parsed.seen && typeof parsed.seen === "object") {
      for (const [id, seen] of Object.entries(parsed.seen as Record<string, unknown>)) {
        if (SESSION_ID.test(id) && typeof seen === "number" && Number.isFinite(seen)) rt.registry.set(id, seen);
      }
    }
  } catch { /* missing or unreadable registry */ }
  let names: string[] = [];
  try { names = await readdir(path.join(dir, "sessions")); } catch { names = []; }
  for (const name of names) {
    const match = /^([0-9a-f]{32})\.json$/.exec(name);
    if (!match) continue;
    try {
      const info = await stat(path.join(dir, "sessions", name));
      const previous = rt.registry.get(match[1]);
      rt.registry.set(match[1], previous === undefined ? info.mtimeMs : Math.max(previous, info.mtimeMs));
    } catch { /* file disappeared */ }
  }
  const removed = await evict(rt.registry, Date.now());
  rt.hydrated = true;
  if (removed) await persist(dir, rt.registry);
}

async function remember(id: string, now: number) {
  const rt = runtime();
  const seen = rt.registry.get(id);
  if (seen !== undefined && now - seen > VISITOR_TTL_MS) await removeSession(rt.registry, id);
  if (!rt.registry.has(id)) {
    await evictExpired(rt.registry, now);
    await evictOverflow(rt.registry);
  }
  rt.registry.set(id, now);
  await persist(dataDirectory(), rt.registry);
  try { await utimes(sessionStorePath(id), new Date(now), new Date(now)); } catch { /* not written yet */ }
}

function freshId(): string {
  const rt = runtime();
  let id = randomBytes(16).toString("hex");
  while (rt.registry.has(id)) id = randomBytes(16).toString("hex");
  return id;
}

async function openVisitor(request: Request, options: { write: boolean; bind: boolean }): Promise<Opened> {
  return lock(async () => {
    await hydrate();
    const rt = runtime();
    const now = Date.now();
    const raw = readCookie(request);
    const verified = raw ? verifySessionToken(raw) : null;
    const forged = raw !== null && !verified;
    const ip = clientKey(request);
    if (verified) {
      if (options.write && !take(rt.writes, ip, rateLimit("SOUP_WRITE_RATE_LIMIT", WRITE_LIMIT), now)) return { type: "reject" };
      await remember(verified, now);
      return { type: "ready", mode: { kind: "session", id: verified }, setCookie: sessionCookie(issueSessionToken(verified), request) };
    }
    if (!forged && legacyAllowed()) return { type: "ready", mode: { kind: "legacy" } };
    if (!options.write && !options.bind) return { type: "ready", mode: { kind: "seed" } };
    if (options.write && !take(rt.writes, ip, rateLimit("SOUP_WRITE_RATE_LIMIT", WRITE_LIMIT), now)) return { type: "reject" };
    if (!take(rt.binds, ip, rateLimit("SOUP_BIND_RATE_LIMIT", BIND_LIMIT), now)) {
      if (options.write) return { type: "reject" };
      return { type: "ready", mode: { kind: "seed" } };
    }
    const id = freshId();
    await remember(id, now);
    return { type: "ready", mode: { kind: "session", id }, setCookie: sessionCookie(issueSessionToken(id), request) };
  });
}

function withSetCookie(response: Response, setCookie: string): Response {
  const headers = new Headers(response.headers);
  headers.append("Set-Cookie", setCookie);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export async function withVisitor(request: Request, options: { write?: boolean; bind?: boolean }, run: () => Promise<Response>): Promise<Response> {
  const opened = await openVisitor(request, { write: options.write === true, bind: options.bind === true || options.write === true });
  if (opened.type === "reject") {
    return Response.json({ error: "Too many changes from this network. Please wait a moment and try again." }, { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": "60" } });
  }
  const response = await visitorContext.run(opened.mode, run);
  return opened.setCookie ? withSetCookie(response, opened.setCookie) : response;
}

async function blinkMode(request: Request, settlementId: string): Promise<VisitorMode | null> {
  return lock(async () => {
    await hydrate();
    const rt = runtime();
    const now = Date.now();
    const removed = await evictExpired(rt.registry, now);
    if (removed) await persist(dataDirectory(), rt.registry);
    const key = new URL(request.url).searchParams.get("k");
    if (key !== null) {
      if (!MAC.test(key) || settlementId.length < 1 || settlementId.length > 128) return null;
      let found: string | undefined;
      for (const id of rt.registry.keys()) {
        const expected = blinkMac(id, settlementId);
        if (!expected) continue;
        const left = Buffer.from(key);
        const right = Buffer.from(expected);
        if (left.length === right.length && timingSafeEqual(left, right)) found = id;
      }
      if (!found) return null;
      await remember(found, now);
      return { kind: "session", id: found };
    }
    const raw = readCookie(request);
    const verified = raw ? verifySessionToken(raw) : null;
    if (raw !== null && !verified) return { kind: "seed" };
    if (verified) {
      await remember(verified, now);
      return { kind: "session", id: verified };
    }
    if (legacyAllowed()) return { kind: "legacy" };
    return { kind: "seed" };
  });
}

export async function withBlink(request: Request, settlementId: string, deny: () => Response, run: () => Promise<Response>): Promise<Response> {
  const mode = await blinkMode(request, settlementId);
  if (!mode) return deny();
  return visitorContext.run(mode, run);
}

export async function setSessionSeen(id: string, seen: number): Promise<void> {
  if (!SESSION_ID.test(id) || !Number.isFinite(seen)) throw new Error("Invalid session id.");
  await lock(async () => {
    await hydrate();
    runtime().registry.set(id, seen);
    await persist(dataDirectory(), runtime().registry);
    try { await utimes(sessionStorePath(id), new Date(seen), new Date(seen)); } catch { /* session has not been written */ }
  });
}
