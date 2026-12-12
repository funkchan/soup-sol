import type { ActionsJson } from "@solana/actions";
import { actionHeaders } from "@/lib/action-headers";

const headers = actionHeaders;

export function OPTIONS() { return new Response(null, { status: 204, headers }); }
export function GET() {
  const body = { rules: [{ pathPattern: "/api/actions/**", apiPath: "/api/actions/**" }] } satisfies ActionsJson;
  return Response.json(body, { headers });
}
