import "server-only";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { ZodError } from "zod";
import { circles as seed, type Circle } from "./schema";
import { storeSchema } from "./store-schema";
import { currentVisitor, type VisitorMode } from "./visitor-context";

const shared = globalThis as typeof globalThis & { __soupStoreQueues?: Map<string, Promise<void>> };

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

function queueFor(file: string): { wait: Promise<void>; release: () => void } {
  const queues = shared.__soupStoreQueues ??= new Map();
  const wait = queues.get(file) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  queues.set(file, gate);
  return { wait, release };
}

async function save(file: string, circles: Circle[]) {
  if (circles === seed) throw new Error("Refusing to persist the shared seed.");
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(circles, null, 2), { mode: 0o600 });
  await rename(temporary, file);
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
  const { wait, release } = queueFor(file);
  await wait;
  try {
    const circles = await load(file, persistSeed);
    const result = await operation(circles);
    if (write) await save(file, circles);
    return result;
  } finally {
    release();
  }
}

function target(mode: VisitorMode | undefined): { kind: "seed" } | { kind: "file"; file: string; persistSeed: boolean } {
  if (!mode || mode.kind === "legacy") return { kind: "file", file: legacyStorePath(), persistSeed: true };
  if (mode.kind === "seed") return { kind: "seed" };
  return { kind: "file", file: sessionStorePath(mode.id), persistSeed: false };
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
