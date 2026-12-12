import { PublicKey } from "@solana/web3.js";
import { isSameOrigin } from "@/lib/request-origin";
import { findPayment, PaymentError, rpcConnection } from "@/lib/settlement-server";
import { withStore } from "@/lib/store";
import { matchesPayment } from "@/lib/verify-settlement";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isSameOrigin(request)) return Response.json({ error: "Cross-origin changes are not allowed." }, { status: 403 });
  try {
    const { id } = await params;
    const body: unknown = await request.json();
    if (!body || typeof body !== "object" || ("demo" in body && typeof body.demo !== "boolean")) return Response.json({ error: "Invalid verification request." }, { status: 400 });
    const demo = "demo" in body && body.demo === true;
    if (demo && process.env.ALCHEMY_API_KEY && process.env.SOUP_DEMO_MODE !== "true") throw new PaymentError("Demo confirmation is disabled.", 403);
    const settlement = await withStore((circles) => findPayment(circles, id).settlement);
    const payment = settlement.payment;
    if (!payment) throw new PaymentError("Prepare a payment first.", 409);
    if (payment.status !== "PENDING") return Response.json({ status: payment.status, settlement });
    let signature: string | undefined;
    if (!demo) {
      const connection = rpcConnection();
      const signatures = await connection.getSignaturesForAddress(new PublicKey(payment.reference), { limit: 100 }, "confirmed");
      for (const candidate of signatures) {
        if (candidate.err || !["confirmed", "finalized"].includes(candidate.confirmationStatus ?? "")) continue;
        const transaction = await connection.getParsedTransaction(candidate.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
        if (transaction && matchesPayment(transaction, settlement)) { signature = candidate.signature; break; }
      }
      if (!signature) return Response.json({ status: "PENDING", settlement });
    }
    const updated = await withStore((circles) => {
      const { circle, settlement: current } = findPayment(circles, id);
      if (!current.payment || current.payment.reference !== payment.reference) throw new PaymentError("Payment request changed.", 409);
      if (current.payment.status === "PENDING") {
        current.payment.status = demo ? "DEMO" : "PAID";
        if (signature) {
          current.payment.signature = signature;
          current.payment.solscanUrl = `https://solscan.io/tx/${encodeURIComponent(signature)}`;
        }
        const split = circle.splits.find((entry) => entry.id === current.splitId);
        if (!split) throw new PaymentError("Split not found.", 409);
        split.status = "settled";
      }
      return current;
    }, true);
    return Response.json({ status: updated.payment?.status, settlement: updated });
  } catch (error) {
    if (error instanceof PaymentError) return Response.json({ error: error.message }, { status: error.status });
    if (error instanceof SyntaxError) return Response.json({ error: "Invalid JSON." }, { status: 400 });
    console.error("Settlement verification failed.");
    return Response.json({ error: "Verification is unavailable. Please try again." }, { status: 502 });
  }
}
