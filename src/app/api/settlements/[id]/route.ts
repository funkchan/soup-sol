import { z } from "zod";
import { readJson, RequestError } from "@/lib/request-origin";
import { findPayment, PaymentError, prepareSettlement } from "@/lib/settlement-server";
import { withStore } from "@/lib/store";

type Context = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Context) {
  try {
    const { id } = await params;
    const data = await withStore((circles) => {
      const { circle, settlement } = findPayment(circles, id);
      return { settlement, title: circle.splits.find((split) => split.id === settlement.splitId)?.name ?? settlement.splitId, demoAllowed: Boolean(settlement.payment?.demoOnly) };
    });
    return Response.json(data, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof PaymentError) return Response.json({ error: error.message }, { status: error.status });
    console.error("Settlement lookup failed.");
    return Response.json({ error: "Could not load settlement." }, { status: 500 });
  }
}

export async function POST(request: Request, { params }: Context) {
  try {
    const input = await readJson(request);
    const { id } = await params;
    const settlement = await prepareSettlement(id, input);
    return Response.json({ settlement, demoAllowed: Boolean(settlement.payment?.demoOnly) });
  } catch (error) {
    if (error instanceof PaymentError || error instanceof RequestError) return Response.json({ error: error.message }, { status: error.status });
    if (error instanceof SyntaxError || error instanceof z.ZodError) return Response.json({ error: "Invalid payment request." }, { status: 400 });
    console.error("Settlement preparation failed.");
    return Response.json({ error: "Could not prepare payment. Check the RPC and try again." }, { status: 502 });
  }
}
