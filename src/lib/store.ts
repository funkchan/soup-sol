import "server-only";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { ZodError } from "zod";
import { circles as seed, type Circle } from "./schema";
import { storeSchema } from "./store-schema";
import { currentVisitor, legacyStoreAllowed, type VisitorMode } from "./visitor-context";

const shared = globalThis as typeof globalThis & {
  __soupStoreQueues?: Map<string, Promise<void>>;
  __soupSessionBusy?: Map<string, number>;
};

const DEFAULT_MAX_STORE_BYTES = 256 * 1024;

export class StoreLimitError extends Error {
  readonly status = 413;
  constructor() { super("This demo is full. Remove something and try again."); }
}

export function dataDirectory(): string {
  return process.env.SOUP_DATA_DIR ? path.resolve(process.env.SOUP_DATA_DIR) : path.join(process.cwd(), ".data");
}

export function sessionStorePath(id: string): string {
  if (!/^[0-9a-f]{32}$/.test(id)) throw new Error("Invalid session id.");
  const root = path.resolve(dataDirectory(), "sessions");
  const file = path.resolve(root, `${id}.json`);
  const relative = path.relative(root, file);
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("Invalid session path.");
  return file;
}

function legacyStorePath(): string {
  return path.join(dataDirectory(), "soup-store.json");
}

function busyMap(): Map<string, number> {
  return shared.__soupSessionBusy ??= new Map();
}

export function sessionIsBusy(id: string): boolean {
  return (busyMap().get(id) ?? 0) > 0;
}

export function holdSession(id: string) { occupy(id, 1); }
export function releaseSession(id: string) { occupy(id, -1); }

function occupy(id: string, delta: number) {
  const map = busyMap();
  const next = (map.get(id) ?? 0) + delta;
  if (next <= 0) map.delete(id);
  else map.set(id, next);
}

function sessionIdFromFile(file: string): string | null {
  return /^([0-9a-f]{32})\.json$/.exec(path.basename(file))?.[1] ?? null;
}

function maxStoreBytes(): number {
  const raw = process.env.SOUP_SESSION_MAX_BYTES;
  if (raw && /^[1-9]\d{0,8}$/.test(raw)) return Number(raw);
  return DEFAULT_MAX_STORE_BYTES;
}

function queueFor(file: string): { wait: Promise<void>; release: () => void; gate: Promise<void> } {
  const queues = shared.__soupStoreQueues ??= new Map();
  const wait = queues.get(file) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  queues.set(file, gate);
  return { wait, release, gate };
}

async function save(file: string, circles: Circle[]) {
  if (circles === seed) throw new Error("Refusing to persist the shared seed.");
  const body = JSON.stringify(circles, null, 2);
  if (Buffer.byteLength(body) > maxStoreBytes()) throw new StoreLimitError();
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, body, { mode: 0o600 });
    await rename(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

async function load(file: string, persistSeed: boolean): Promise<Circle[]> {
  try {
    const data: unknown = JSON.parse(await readFile(file, "utf8"));
    return storeSchema.parse(data);
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof ZodError) {
      const backup = `${file}.${randomUUID()}.bak`;
      await rename(file, backup);
      console.error("Corrupt SOUP store quarantined; seeded a new store.");
    } else if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
    const fresh = structuredClone(seed);
    if (persistSeed) await save(file, fresh);
    return fresh;
  }
}

async function withFile<T>(file: string, operation: (circles: Circle[]) => T | Promise<T>, write: boolean, persistSeed: boolean): Promise<T> {
  const sessionId = sessionIdFromFile(file);
  const { wait, release, gate } = queueFor(file);
  if (sessionId) occupy(sessionId, 1);
  await wait;
  try {
    const circles = await load(file, persistSeed);
    const result = await operation(circles);
    if (write) await save(file, circles);
    return result;
  } finally {
    release();
    if (sessionId) occupy(sessionId, -1);
    const queues = shared.__soupStoreQueues;
    if (queues?.get(file) === gate) queues.delete(file);
  }
}

function target(mode: VisitorMode | undefined): { kind: "seed" } | { kind: "file"; file: string; persistSeed: boolean } {
  if (mode?.kind === "session") return { kind: "file", file: sessionStorePath(mode.id), persistSeed: false };
  if (mode?.kind === "legacy" || (!mode && legacyStoreAllowed())) return { kind: "file", file: legacyStorePath(), persistSeed: true };
  return { kind: "seed" };
}

export async function withStore<T>(operation: (circles: Circle[]) => T | Promise<T>, write = false): Promise<T> {
  const selected = target(currentVisitor());
  if (selected.kind === "seed") {
    const circles = structuredClone(seed);
    const result = await operation(circles);
    if (write) throw new Error("Refusing to persist the shared seed.");
    return result;
  }
  return withFile(selected.file, operation, write, selected.persistSeed);
}
