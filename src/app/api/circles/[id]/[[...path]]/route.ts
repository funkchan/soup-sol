import { mutateCircles, MutationError } from "@/lib/circle-mutations";
import { isSameOrigin, readJson, RequestError } from "@/lib/request-origin";
import { StoreLimitError, withStore } from "@/lib/store";
import { withVisitor } from "@/lib/visitor";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string; path?: string[] }> };

async function mutate(request: Request, context: Context, method: "POST" | "PATCH" | "DELETE") {
  if (!isSameOrigin(request)) return Response.json({ error: "Cross-origin changes are not allowed." }, { status: 403 });
  return withVisitor(request, { write: true }, async () => {
    try {
      const { id, path = [] } = await context.params;
      const input: unknown = method === "DELETE" ? (await readJson(request), undefined) : await readJson(request);
      const circles = await withStore((items) => mutateCircles(items, method, id, path, input), true);
      return Response.json({ circles }, { status: method === "POST" ? 201 : 200 });
    } catch (error) {
      if (error instanceof StoreLimitError) throw error;
      if (error instanceof MutationError || error instanceof RequestError) return Response.json({ error: error.message }, { status: error.status });
      if (error instanceof SyntaxError) return Response.json({ error: "Invalid JSON." }, { status: 400 });
      console.error("Circle update failed:", error);
      return Response.json({ error: "Could not save changes." }, { status: 500 });
    }
  });
}

export const POST = (request: Request, context: Context) => mutate(request, context, "POST");
export const PATCH = (request: Request, context: Context) => mutate(request, context, "PATCH");
export const DELETE = (request: Request, context: Context) => mutate(request, context, "DELETE");
