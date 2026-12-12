import { z } from "zod";
import { isSameOrigin } from "@/lib/request-origin";
import { findPayment, PaymentError, prepareSettlement } from "@/lib/settlement-server";
import { withStore } from "@/lib/store";

type Context = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Context) {
  try {
    const { id } = await params;
    const data = await withStore((circles) => {
      const { circle, settlement } = findPayment(circles, id);
      return { settlement, title: circle.splits.find((split) => split.id === settlement.splitId)?.name ?? settlement.splitId, demoAllowed: !process.env.ALCHEMY_API_KEY || process.env.SOUP_DEMO_MODE === "true" };
    });
    return Response.json(data, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof PaymentError) return Response.json({ error: error.message }, { status: error.status });
    console.error("Settlement lookup failed.");
    return Response.json({ error: "Could not load settlement." }, { status: 500 });
  }
}

export async function POST(request: Request, { params }: Context) {
  if (!isSameOrigin(request)) return Response.json({ error: "Cross-origin changes are not allowed." }, { status: 403 });
  try {
    const input: unknown = await request.json();
    const { id } = await params;
    return Response.json({ settlement: await prepareSettlement(id, input), demoAllowed: !process.env.ALCHEMY_API_KEY || process.env.SOUP_DEMO_MODE === "true" });
  } catch (error) {
    if (error instanceof PaymentError) return Response.json({ error: error.message }, { status: error.status });
    if (error instanceof SyntaxError || error instanceof z.ZodError) return Response.json({ error: "Invalid payment request." }, { status: 400 });
    console.error("Settlement preparation failed.");
    return Response.json({ error: "Could not prepare payment. Check the RPC and try again." }, { status: 502 });
  }
}
