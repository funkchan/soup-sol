import { getQuoteResponse } from "@/lib/fx-server";

export const dynamic = "force-dynamic";
export function GET(request: Request) {
  return getQuoteResponse(new URL(request.url).searchParams);
}
