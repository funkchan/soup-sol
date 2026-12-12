import { z } from "zod";
import { isSameOrigin, readJson, RequestError } from "@/lib/request-origin";
import { findPayment, PaymentError, prepareSettlement } from "@/lib/settlement-server";
import { StoreLimitError, withStore } from "@/lib/store";
import { actionPathFor, withVisitor } from "@/lib/visitor";
import { currentVisitor } from "@/lib/visitor-context";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export function GET(request: Request, { params }: Context) {
  return withVisitor(request, {}, async () => {
    try {
      const { id } = await params;
      const data = await withStore((circles) => {
        const { circle, settlement } = findPayment(circles, id);
        return { settlement, title: circle.splits.find((split) => split.id === settlement.splitId)?.name ?? settlement.splitId, demoAllowed: Boolean(settlement.payment?.demoOnly) };
      });
      return Response.json({ ...data, actionPath: actionPathFor(currentVisitor(), id) }, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      if (error instanceof PaymentError) return Response.json({ error: error.message }, { status: error.status });
      console.error("Settlement lookup failed.");
      return Response.json({ error: "Could not load settlement." }, { status: 500 });
    }
  });
}

export function POST(request: Request, { params }: Context) {
  if (!isSameOrigin(request)) return Response.json({ error: "A same-origin request is required." }, { status: 403 });
  return withVisitor(request, { write: true }, async () => {
    try {
      const input = await readJson(request);
      const { id } = await params;
      const settlement = await prepareSettlement(id, input);
      return Response.json({ settlement, demoAllowed: Boolean(settlement.payment?.demoOnly), actionPath: actionPathFor(currentVisitor(), id) });
    } catch (error) {
      if (error instanceof StoreLimitError) throw error;
      if (error instanceof PaymentError || error instanceof RequestError) return Response.json({ error: error.message }, { status: error.status });
      if (error instanceof SyntaxError || error instanceof z.ZodError) return Response.json({ error: "Invalid payment request." }, { status: 400 });
      console.error("Settlement preparation failed.");
      return Response.json({ error: "Could not prepare payment. Check the RPC and try again." }, { status: 502 });
    }
  });
}
