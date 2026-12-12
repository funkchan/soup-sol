function headerValue(request: Request, name: string): string | undefined {
  const value = request.headers.get(name)?.split(",")[0]?.trim();
  return value || undefined;
}

function warnMissingPublicOrigin() {
  const g = globalThis as typeof globalThis & { __soupOriginWarned?: boolean };
  if (g.__soupOriginWarned || process.env.NODE_ENV !== "production" || process.env.SOUP_PUBLIC_ORIGIN?.trim()) return;
  g.__soupOriginWarned = true;
  console.warn("SOUP_PUBLIC_ORIGIN is unset in production. Set it to the public https origin so cookies and same-origin checks match the browser.");
}

export function requestIsHttps(request: Request): boolean {
  const configured = process.env.SOUP_PUBLIC_ORIGIN?.trim().toLowerCase();
  if (configured?.startsWith("https://")) return true;
  const forwarded = headerValue(request, "x-forwarded-proto")?.toLowerCase();
  if (forwarded === "https") return true;
  if (forwarded === "http") return false;
  if (configured?.startsWith("http://")) return false;
  try { return new URL(request.url).protocol === "https:"; } catch { return false; }
}

export function externalOrigin(request: Request): string {
  warnMissingPublicOrigin();
  try {
    const configured = process.env.SOUP_PUBLIC_ORIGIN?.trim();
    if (configured) return new URL(configured).origin;
    const forwardedHost = headerValue(request, "x-forwarded-host");
    const forwardedProto = headerValue(request, "x-forwarded-proto");
    if (forwardedHost || forwardedProto) {
      const url = new URL(request.url);
      const host = forwardedHost || url.host;
      const proto = (forwardedProto || url.protocol.replace(/:$/, "")).toLowerCase();
      if (proto !== "http" && proto !== "https") return url.origin;
      return new URL(`${proto}://${host}`).origin;
    }
    return new URL(request.url).origin;
  } catch {
    return new URL(request.url).origin;
  }
}

export function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    const target = new URL(externalOrigin(request));
    if (origin === target.origin) return true;
    if (process.env.NODE_ENV === "production") return false;
    const source = new URL(origin);
    const loopback = (hostname: string) => hostname === "localhost" || hostname === "127.0.0.1";
    return origin === source.origin && source.protocol === "http:" && target.protocol === "http:" &&
      source.port === target.port && loopback(source.hostname) && loopback(target.hostname);
  } catch { return false; }
}

export class RequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export async function readJson(request: Request, requireOrigin = true): Promise<unknown> {
  if (requireOrigin && !isSameOrigin(request)) throw new RequestError("A same-origin request is required.", 403);
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) throw new RequestError("Content-Type must be application/json.", 415);
  const length = request.headers.get("content-length");
  if (length && (!/^\d+$/.test(length) || Number(length) > 16384)) throw new RequestError("Request body is too large.", 413);
  const reader = request.body?.getReader();
  if (!reader) throw new RequestError("JSON body is required.", 400);
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > 16384) { await reader.cancel(); throw new RequestError("Request body is too large.", 413); }
    parts.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) { bytes.set(part, offset); offset += part.length; }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); } catch { throw new RequestError("Invalid JSON.", 400); }
}
