import { mutateCircles, MutationError } from "@/lib/circle-mutations";
import { isSameOrigin, readJson, RequestError } from "@/lib/request-origin";
import { StoreLimitError, withStore } from "@/lib/store";
import { withVisitor } from "@/lib/visitor";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return withVisitor(request, {}, async () => {
    return Response.json({ circles: await withStore((circles) => circles) }, { headers: { "Cache-Control": "no-store" } });
  });
}

export function POST(request: Request) {
  if (!isSameOrigin(request)) return Response.json({ error: "A same-origin request is required." }, { status: 403 });
  return withVisitor(request, { write: true }, async () => {
    try {
      const input = await readJson(request);
      return Response.json({ circles: await withStore((circles) => mutateCircles(circles, "POST", undefined, [], input), true) }, { status: 201 });
    } catch (error) {
      if (error instanceof StoreLimitError) throw error;
      if (error instanceof MutationError || error instanceof RequestError) return Response.json({ error: error.message }, { status: error.status });
      if (error instanceof SyntaxError) return Response.json({ error: "Invalid JSON." }, { status: 400 });
      console.error("Could not create circle:", error);
      return Response.json({ error: "Could not save circle." }, { status: 500 });
    }
  });
}
