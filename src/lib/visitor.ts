import "server-only";
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { requestIsHttps } from "./request-origin";
import { dataDirectory, holdSession, releaseSession, sessionIsBusy, sessionStorePath, StoreLimitError } from "./store";
import { legacyStoreAllowed, visitorContext, type VisitorMode } from "./visitor-context";

export const SESSION_COOKIE = "soup_session";
export const HOST_SESSION_COOKIE = "__Host-soup_session";
export const MAX_VISITOR_SESSIONS = 200;
export const VISITOR_TTL_MS = 24 * 60 * 60 * 1000;
const MIN_EVICTION_IDLE_MS = 60 * 60 * 1000;
const BLINK_TTL_SECONDS = 60 * 60;
const WRITE_LIMIT = 60;
const BIND_LIMIT = 8;
const GLOBAL_BIND_LIMIT = 80;
const ACTION_LIMIT = 120;
const WINDOW_MS = 60_000;
const SEEN_PERSIST_MS = 60_000;
const TMP_MAX_AGE_MS = 60_000;
const SESSION_ID = /^[0-9a-f]{32}$/;
const MAC = /^[A-Za-z0-9_-]{43}$/;
function isIpv4(value: string): boolean {
  const parts = value.split(".");
  return parts.length === 4 && parts.every((part) => /^(?:0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255);
}
const COOKIE_NAMES = new Set([SESSION_COOKIE, HOST_SESSION_COOKIE]);

type Runtime = {
  directory: string;
  rateDirectory: string;
  registry: Map<string, number>;
  persistedSeen: Map<string, number>;
  hydrated: boolean;
  chain: Promise<void>;
  writes: Map<string, number[]>;
  binds: Map<string, number[]>;
  actions: Map<string, number[]>;
  globalBinds: number[];
};

type Opened =
  | { type: "ready"; mode: VisitorMode; setCookie?: string; clearPlain?: boolean; busy?: string }
  | { type: "reject"; status?: number; error?: string };

function runtime(): Runtime {
  const g = globalThis as typeof globalThis & { __soupVisitor?: Runtime };
  if (!g.__soupVisitor) {
    g.__soupVisitor = {
      directory: "", rateDirectory: "", registry: new Map(), persistedSeen: new Map(), hydrated: false,
      chain: Promise.resolve(), writes: new Map(), binds: new Map(), actions: new Map(), globalBinds: [],
    };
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
  if (configured && configured.length >= 32) return configured;
  const g = globalThis as typeof globalThis & { __soupSessionSecret?: string; __soupSecretWarned?: boolean };
  if (!g.__soupSecretWarned) {
    g.__soupSecretWarned = true;
    console.warn(configured
      ? "SOUP_SESSION_SECRET must be at least 32 characters; using a process-local secret."
      : "SOUP_SESSION_SECRET is unset; using a process-local secret. Visitor cookies reset when every server process restarts.");
  }
  if (!g.__soupSessionSecret) g.__soupSessionSecret = randomBytes(32).toString("hex");
  return g.__soupSessionSecret;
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

function rateLimit(name: "SOUP_WRITE_RATE_LIMIT" | "SOUP_BIND_RATE_LIMIT" | "SOUP_BIND_GLOBAL_LIMIT" | "SOUP_ACTION_RATE_LIMIT", fallback: number): number {
  const raw = process.env[name];
  if (raw === "0") return Number.POSITIVE_INFINITY;
  if (raw && /^[1-9]\d{0,5}$/.test(raw)) return Number(raw);
  return fallback;
}

function trustedHops(): number {
  const raw = process.env.SOUP_TRUSTED_PROXY_HOPS;
  if (raw && /^\d{1,2}$/.test(raw)) return Number(raw);
  return 0;
}

function expandSide(side: string): string[] | null {
  if (side === "") return [];
  const parts = side.split(":");
  const groups: string[] = [];
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index];
    if (!part.includes(".")) { groups.push(part); continue; }
    if (index !== parts.length - 1 || !isIpv4(part)) return null;
    const [a, b, c, d] = part.split(".").map((octet) => Number(octet));
    groups.push(((a << 8) | b).toString(16), ((c << 8) | d).toString(16));
  }
  return groups;
}

function parseIpv6(value: string): bigint | null {
  if (value.includes(":::")) return null;
  const halves = value.split("::");
  if (halves.length > 2) return null;
  const head = expandSide(halves[0]);
  const tail = halves.length === 2 ? expandSide(halves[1]) : [];
  if (!head || !tail) return null;
  if (halves.length === 1 && head.length !== 8) return null;
  const missing = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (missing < 0) return null;
  const groups = [...head, ...Array(missing).fill("0"), ...tail];
  if (groups.length !== 8) return null;
  let bits = BigInt(0);
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    bits = (bits << BigInt(16)) | BigInt(parseInt(group, 16));
  }
  return bits;
}

export function normalizeClientIp(raw: string): string | null {
  let value = raw.trim().toLowerCase();
  if (!value || value.length > 128) return null;
  if (value.startsWith("[") && value.endsWith("]")) value = value.slice(1, -1);
  const zone = value.indexOf("%");
  if (zone !== -1) value = value.slice(0, zone);
  if (value.startsWith("::ffff:") && isIpv4(value.slice(7))) return value.slice(7);
  if (isIpv4(value)) return value;
  const bits = parseIpv6(value);
  if (bits === null) return null;
  const prefix = bits & (~BigInt(0) << BigInt(64));
  const groups: string[] = [];
  for (let i = 0; i < 8; i++) groups.push(((prefix >> BigInt(112 - i * 16)) & BigInt(0xffff)).toString(16));
  return `${groups.join(":")}/64`;
}

export function clientKey(request: Request): string {
  const configured = (process.env.SOUP_TRUSTED_IP_HEADER ?? "cf-connecting-ip").trim().toLowerCase();
  if (configured && configured !== "none") {
    const trusted = request.headers.get(configured)?.split(",")[0]?.trim();
    const normalized = trusted ? normalizeClientIp(trusted) : null;
    if (normalized) return normalized;
  }
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const parts = forwarded.split(",").map((part) => part.trim()).filter(Boolean);
    const index = parts.length - 1 - trustedHops();
    const normalized = index >= 0 && index < parts.length ? normalizeClientIp(parts[index]) : null;
    if (normalized) return normalized;
  }
  const cookie = readCookie(request);
  const session = cookie.raw ? verifySessionToken(cookie.raw) : null;
  return session ? `session:${session}` : "anonymous";
}

function syncRateDirectory(rt: Runtime) {
  const dir = dataDirectory();
  if (rt.rateDirectory === dir) return;
  rt.rateDirectory = dir;
  rt.writes = new Map();
  rt.binds = new Map();
  rt.actions = new Map();
  rt.globalBinds = [];
}

function take(map: Map<string, number[]>, key: string, max: number, now: number): boolean {
  const recent = (map.get(key) ?? []).filter((stamp) => now - stamp < WINDOW_MS);
  if (recent.length >= max) {
    if (recent.length === 0) map.delete(key);
    else map.set(key, recent);
    return false;
  }
  recent.push(now);
  map.set(key, recent);
  if (map.size > 4096) {
    let oldestKey: string | undefined;
    let oldest = Infinity;
    for (const [candidate, stamps] of map) {
      if (candidate === key) continue;
      const last = stamps[stamps.length - 1] ?? 0;
      if (last < oldest) { oldest = last; oldestKey = candidate; }
    }
    if (oldestKey !== undefined) map.delete(oldestKey);
  }
  return true;
}

function takeGlobal(rt: Runtime, max: number, now: number): boolean {
  const recent = rt.globalBinds.filter((stamp) => now - stamp < WINDOW_MS);
  if (recent.length >= max) {
    rt.globalBinds = recent;
    return false;
  }
  recent.push(now);
  rt.globalBinds = recent;
  return true;
}

function readCookie(request: Request): { raw: string | null; clearPlain: boolean } {
  const header = request.headers.get("cookie");
  const secure = requestIsHttps(request);
  if (!header) return { raw: null, clearPlain: false };
  let sawSessionCookie = false;
  let clearPlain = false;
  let token: string | null = null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const name = part.slice(0, eq).trim();
    if (secure && name === SESSION_COOKIE) { clearPlain = true; continue; }
    if (!(secure ? name === HOST_SESSION_COOKIE : COOKIE_NAMES.has(name))) continue;
    sawSessionCookie = true;
    let value = "";
    try { value = decodeURIComponent(part.slice(eq + 1).trim()); } catch { continue; }
    if (token === null && verifySessionToken(value)) token = value;
  }
  return { raw: token ?? (sawSessionCookie ? "" : null), clearPlain };
}

function clearPlainCookie(): string {
  return `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0; Secure`;
}

export function sessionCookie(token: string, request: Request): string {
  const secure = requestIsHttps(request);
  const name = secure ? HOST_SESSION_COOKIE : SESSION_COOKIE;
  const parts = [`${name}=${encodeURIComponent(token)}`, "HttpOnly", "SameSite=Lax", "Path=/", `Max-Age=${Math.floor(VISITOR_TTL_MS / 1000)}`];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

function blinkMac(sessionId: string, settlementId: string, issuedAt: number): string | null {
  if (!SESSION_ID.test(sessionId) || settlementId.length < 1 || settlementId.length > 128) return null;
  return mac("blink", sessionId, settlementId, String(issuedAt));
}

function verifyBlinkKey(key: string, settlementId: string): string | null {
  const match = /^([0-9a-f]{32})\.(\d{10})\.([A-Za-z0-9_-]{43})$/.exec(key);
  if (!match || !MAC.test(match[3])) return null;
  const issuedAt = Number(match[2]);
  const now = Math.floor(Date.now() / 1000);
  if (issuedAt > now || now - issuedAt > BLINK_TTL_SECONDS) return null;
  const expected = blinkMac(match[1], settlementId, issuedAt);
  if (!expected) return null;
  const left = Buffer.from(match[3]);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null;
  return match[1];
}

export function actionPathFor(mode: VisitorMode | undefined, settlementId: string): string {
  const base = `/api/actions/settle/${encodeURIComponent(settlementId)}`;
  if (!mode || mode.kind !== "session") return base;
  const issuedAt = Math.floor(Date.now() / 1000);
  const key = blinkMac(mode.id, settlementId, issuedAt);
  return key ? `${base}?k=${encodeURIComponent(`${mode.id}.${issuedAt}.${key}`)}` : base;
}

async function persist(dir: string, registry: Map<string, number>) {
  const folder = path.join(dir, "sessions");
  await mkdir(folder, { recursive: true });
  const file = path.join(folder, "registry.json");
  const temporary = `${file}.${randomUUID()}.tmp`;
  const seen: Record<string, number> = {};
  for (const [id, at] of registry) seen[id] = at;
  try {
    await writeFile(temporary, JSON.stringify({ seen }), { mode: 0o600 });
    await rename(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

async function hasStoreFile(id: string): Promise<boolean> {
  try { await stat(sessionStorePath(id)); return true; } catch { return false; }
}

async function removeSession(registry: Map<string, number>, id: string): Promise<boolean> {
  if (sessionIsBusy(id)) return false;
  registry.delete(id);
  runtime().persistedSeen.delete(id);
  const folder = path.join(dataDirectory(), "sessions");
  let names: string[] = [];
  try { names = await readdir(folder); } catch { return true; }
  await Promise.all(names.filter((name) => name === `${id}.json` || name.startsWith(`${id}.json.`)).map((name) => rm(path.join(folder, name), { force: true })));
  return true;
}

async function evictExpired(registry: Map<string, number>, now: number): Promise<boolean> {
  let removed = false;
  for (const [id, seen] of [...registry]) {
    if (now - seen > VISITOR_TTL_MS && await removeSession(registry, id)) removed = true;
  }
  return removed;
}

async function pickOldest(registry: Map<string, number>, skipped: Set<string>, now: number): Promise<string | undefined> {
  const candidates: { id: string; seen: number; written: boolean }[] = [];
  for (const [id, seen] of registry) {
    if (skipped.has(id) || sessionIsBusy(id)) continue;
    const written = await hasStoreFile(id);
    if (!written || now - seen >= MIN_EVICTION_IDLE_MS) candidates.push({ id, seen, written });
  }
  const unwritten = candidates.filter((candidate) => !candidate.written);
  const pool = unwritten.length > 0 ? unwritten : candidates;
  let oldest: { id: string; seen: number } | undefined;
  for (const candidate of pool) if (!oldest || candidate.seen < oldest.seen) oldest = candidate;
  return oldest?.id;
}

async function evictOverflow(registry: Map<string, number>, room: boolean): Promise<boolean> {
  const capacity = visitorSessionCapacity();
  const limit = room ? Math.max(0, capacity - 1) : capacity;
  const skipped = new Set<string>();
  let removed = false;
  while (registry.size > limit) {
    const id = await pickOldest(registry, skipped, Date.now());
    if (!id) break;
    if (await removeSession(registry, id)) removed = true;
    else skipped.add(id);
  }
  return removed;
}

async function sweepTemporary(dir: string) {
  const folder = path.join(dir, "sessions");
  let names: string[] = [];
  try { names = await readdir(folder); } catch { return; }
  const now = Date.now();
  await Promise.all(names.filter((name) => name.endsWith(".tmp")).map(async (name) => {
    const file = path.join(folder, name);
    try {
      const info = await stat(file);
      if (now - info.mtimeMs > TMP_MAX_AGE_MS) await rm(file, { force: true });
    } catch { /* already gone */ }
  }));
}

async function hydrate() {
  const rt = runtime();
  const dir = dataDirectory();
  if (rt.hydrated && rt.directory === dir) return;
  rt.directory = dir;
  rt.hydrated = false;
  rt.registry = new Map();
  rt.persistedSeen = new Map();
  await sweepTemporary(dir);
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
  const expired = await evictExpired(rt.registry, Date.now());
  const overflow = await evictOverflow(rt.registry, false);
  const removed = expired || overflow;
  rt.persistedSeen = new Map(rt.registry);
  rt.hydrated = true;
  if (removed) await persist(dir, rt.registry);
}

async function remember(id: string, now: number, insert: boolean): Promise<boolean> {
  const rt = runtime();
  const seen = rt.registry.get(id);
  if (seen !== undefined && now - seen > VISITOR_TTL_MS) {
    if (!await removeSession(rt.registry, id)) return false;
  }
  const known = rt.registry.has(id);
  if (!known && !insert) return true;
  if (!known) {
    await evictExpired(rt.registry, now);
    await evictOverflow(rt.registry, true);
    if (rt.registry.size >= visitorSessionCapacity()) return false;
  }
  rt.registry.set(id, now);
  const persisted = rt.persistedSeen.get(id);
  if (persisted === undefined || now - persisted > SEEN_PERSIST_MS) {
    await persist(dataDirectory(), rt.registry);
    rt.persistedSeen = new Map(rt.registry);
    try { await utimes(sessionStorePath(id), new Date(now), new Date(now)); } catch { /* not written yet */ }
  }
  return true;
}

function freshId(): string {
  const rt = runtime();
  let id = randomBytes(16).toString("hex");
  while (rt.registry.has(id)) id = randomBytes(16).toString("hex");
  return id;
}

function cookieFor(id: string, request: Request): string {
  return sessionCookie(issueSessionToken(id), request);
}

function readySession(id: string, request: Request, clearPlain: boolean): Opened {
  holdSession(id);
  return { type: "ready", mode: { kind: "session", id }, setCookie: cookieFor(id, request), clearPlain, busy: id };
}

async function openVisitor(request: Request, write: boolean): Promise<Opened> {
  return lock(async () => {
    const rt = runtime();
    syncRateDirectory(rt);
    await hydrate();
    const now = Date.now();
    const cookie = readCookie(request);
    const verified = cookie.raw ? verifySessionToken(cookie.raw) : null;
    const forged = cookie.raw !== null && !verified;
    const ip = clientKey(request);
    if (verified) {
      const listed = rt.registry.has(verified);
      const seen = rt.registry.get(verified);
      const expired = seen !== undefined && now - seen > VISITOR_TTL_MS;
      const fileExists = await hasStoreFile(verified);
      if (listed || fileExists) {
        if (write && !take(rt.writes, ip, rateLimit("SOUP_WRITE_RATE_LIMIT", WRITE_LIMIT), now)) return { type: "reject" };
        await remember(verified, now, write || (fileExists && !listed && !expired));
        if (!rt.registry.has(verified)) return { type: "ready", mode: { kind: "seed" }, clearPlain: cookie.clearPlain };
        return readySession(verified, request, cookie.clearPlain);
      }
      if (!write) return { type: "ready", mode: { kind: "seed" }, clearPlain: cookie.clearPlain };
    }
    if (!forged && !verified && legacyStoreAllowed()) return { type: "ready", mode: { kind: "legacy" }, clearPlain: cookie.clearPlain };
    if (!write) return { type: "ready", mode: { kind: "seed" }, clearPlain: cookie.clearPlain };
    if (!take(rt.writes, ip, rateLimit("SOUP_WRITE_RATE_LIMIT", WRITE_LIMIT), now)) return { type: "reject" };
    if (!take(rt.binds, ip, rateLimit("SOUP_BIND_RATE_LIMIT", BIND_LIMIT), now)) return { type: "reject" };
    if (!takeGlobal(rt, rateLimit("SOUP_BIND_GLOBAL_LIMIT", GLOBAL_BIND_LIMIT), now)) return { type: "reject" };
    const id = verified ?? freshId();
    if (!await remember(id, now, true)) {
      return { type: "reject", status: 503, error: "Demo is busy, please try again later." };
    }
    return readySession(id, request, cookie.clearPlain);
  });
}

function applyCookies(response: Response, opened: Extract<Opened, { type: "ready" }>): Response {
  const cookies = [opened.setCookie, opened.clearPlain ? clearPlainCookie() : undefined].filter((cookie): cookie is string => Boolean(cookie));
  if (cookies.length === 0) return response;
  const headers = new Headers(response.headers);
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export async function withVisitor(request: Request, options: { write?: boolean }, run: () => Promise<Response>): Promise<Response> {
  const opened = await openVisitor(request, options.write === true);
  if (opened.type === "reject") {
    const status = opened.status ?? 429;
    const error = opened.error ?? "Too many changes from this network. Please wait a moment and try again.";
    return Response.json({ error }, { status, headers: { "Cache-Control": "no-store", ...(status === 429 ? { "Retry-After": "60" } : {}) } });
  }
  try {
    const response = await visitorContext.run(opened.mode, run);
    return applyCookies(response, opened);
  } catch (error) {
    if (error instanceof StoreLimitError) return applyCookies(Response.json({ error: error.message }, { status: 413 }), opened);
    throw error;
  } finally {
    if (opened.busy) releaseSession(opened.busy);
  }
}

export function allowAction(request: Request): boolean {
  const rt = runtime();
  syncRateDirectory(rt);
  return take(rt.actions, clientKey(request), rateLimit("SOUP_ACTION_RATE_LIMIT", ACTION_LIMIT), Date.now());
}

function sessionUsable(id: string, now: number): boolean {
  const seen = runtime().registry.get(id);
  return seen !== undefined && now - seen <= VISITOR_TTL_MS;
}

async function blinkMode(request: Request, settlementId: string): Promise<{ mode: VisitorMode; busy?: string } | null> {
  return lock(async () => {
    await hydrate();
    const now = Date.now();
    const key = new URL(request.url).searchParams.get("k");
    if (key !== null) {
      const id = verifyBlinkKey(key, settlementId);
      if (!id || !sessionUsable(id, now)) return null;
      holdSession(id);
      return { mode: { kind: "session", id }, busy: id };
    }
    const cookie = readCookie(request);
    const verified = cookie.raw ? verifySessionToken(cookie.raw) : null;
    if (cookie.raw !== null && !verified) return { mode: { kind: "seed" } };
    if (verified) {
      if (!sessionUsable(verified, now)) return { mode: { kind: "seed" } };
      holdSession(verified);
      return { mode: { kind: "session", id: verified }, busy: verified };
    }
    if (legacyStoreAllowed()) return { mode: { kind: "legacy" } };
    return { mode: { kind: "seed" } };
  });
}

export async function withBlink(request: Request, settlementId: string, deny: () => Response, run: () => Promise<Response>): Promise<Response> {
  const opened = await blinkMode(request, settlementId);
  if (!opened) return deny();
  try { return await visitorContext.run(opened.mode, run); }
  finally { if (opened.busy) releaseSession(opened.busy); }
}

export async function setSessionSeen(id: string, seen: number): Promise<void> {
  if (!SESSION_ID.test(id) || !Number.isFinite(seen)) throw new Error("Invalid session id.");
  await lock(async () => {
    await hydrate();
    const rt = runtime();
    rt.registry.set(id, seen);
    await persist(dataDirectory(), rt.registry);
    rt.persistedSeen = new Map(rt.registry);
    try { await utimes(sessionStorePath(id), new Date(seen), new Date(seen)); } catch { /* session has not been written */ }
  });
}
