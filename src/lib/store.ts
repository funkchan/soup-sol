import "server-only";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { ZodError } from "zod";
import { circles as seed, type Circle } from "./schema";
import { storeSchema } from "./store-schema";

const directory = process.env.SOUP_DATA_DIR ? path.resolve(process.env.SOUP_DATA_DIR) : path.join(process.cwd(), ".data");
const filename = path.join(directory, "soup-store.json");
const shared = globalThis as typeof globalThis & { __soupStoreQueue?: Promise<void> };

async function load(): Promise<Circle[]> {
  try {
    const data: unknown = JSON.parse(await readFile(filename, "utf8"));
    return storeSchema.parse(data);
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof ZodError) {
      const backup = `${filename}.${randomUUID()}.bak`;
      await rename(filename, backup);
      console.error("Corrupt SOUP store quarantined; seeded a new store.");
    } else if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
    await save(seed);
    return structuredClone(seed);
  }
}

async function save(circles: Circle[]) {
  await mkdir(directory, { recursive: true });
  const temporary = `${filename}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(circles, null, 2), { mode: 0o600 });
  await rename(temporary, filename);
}

export async function withStore<T>(operation: (circles: Circle[]) => T | Promise<T>, write = false): Promise<T> {
  const previous = shared.__soupStoreQueue ?? Promise.resolve();
  let release!: () => void;
  shared.__soupStoreQueue = new Promise<void>((resolve) => { release = resolve; });
  await previous;
  try {
    const circles = await load();
    const result = await operation(circles);
    if (write) await save(circles);
    return result;
  } finally {
    release();
  }
}
