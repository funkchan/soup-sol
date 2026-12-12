import { withStore } from "@/lib/store";
import { mutateCircles, MutationError } from "@/lib/circle-mutations";
import { readJson, RequestError } from "@/lib/request-origin";

export async function GET() {
  return Response.json({ circles: await withStore((circles) => circles) }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  try {
    const input = await readJson(request);
    return Response.json({ circles: await withStore((circles) => mutateCircles(circles, "POST", undefined, [], input), true) }, { status: 201 });
  } catch (error) {
    if (error instanceof MutationError || error instanceof RequestError) return Response.json({ error: error.message }, { status: error.status });
    if (error instanceof SyntaxError) return Response.json({ error: "Invalid JSON." }, { status: 400 });
    console.error("Could not create circle:", error);
    return Response.json({ error: "Could not save circle." }, { status: 500 });
  }
}
