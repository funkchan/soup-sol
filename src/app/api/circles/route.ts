import { withStore } from "@/lib/store";
import { mutateCircles, MutationError } from "@/lib/circle-mutations";
import { isSameOrigin } from "@/lib/request-origin";

export async function GET() {
  return Response.json({ circles: await withStore((circles) => circles) }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  if (!isSameOrigin(request)) return Response.json({ error: "Cross-origin changes are not allowed." }, { status: 403 });
  try {
    const input: unknown = await request.json();
    return Response.json({ circles: await withStore((circles) => mutateCircles(circles, "POST", undefined, [], input), true) }, { status: 201 });
  } catch (error) {
    if (error instanceof MutationError) return Response.json({ error: error.message }, { status: error.status });
    if (error instanceof SyntaxError) return Response.json({ error: "Invalid JSON." }, { status: 400 });
    console.error("Could not create circle:", error);
    return Response.json({ error: "Could not save circle." }, { status: 500 });
  }
}
