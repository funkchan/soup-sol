import { getQuoteResponse } from "@/lib/fx-server";
import { clientKey } from "@/lib/visitor";

export const dynamic = "force-dynamic";
const REQUEST_LIMIT = 30;
const WINDOW_MS = 60_000;
const requests = new Map<string, number[]>();

function allowed(request: Request): boolean {
  const key = clientKey(request);
  const now = Date.now();
  const recent = (requests.get(key) ?? []).filter((at) => now - at < WINDOW_MS);
  if (recent.length >= REQUEST_LIMIT) {
    requests.set(key, recent);
    return false;
  }
  recent.push(now);
  requests.set(key, recent);
  if (requests.size > 4096) {
    const oldestKey = requests.keys().next().value;
    if (oldestKey !== undefined && oldestKey !== key) requests.delete(oldestKey);
  }
  return true;
}

export function GET(request: Request) {
  if (!allowed(request)) {
    return Response.json({ error: "Too many quote requests. Please wait a moment and try again." }, { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": "60" } });
  }
  return getQuoteResponse(new URL(request.url).searchParams);
}
