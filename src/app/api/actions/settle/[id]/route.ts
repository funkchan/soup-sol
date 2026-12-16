import type { ActionGetResponse } from "@solana/actions";
import { PublicKey } from "@solana/web3.js";
import { findPayment, buildTransfer, PaymentError, rpcConnection } from "@/lib/settlement-server";
import { withStore } from "@/lib/store";
import { getQuoteResponse } from "@/lib/fx-server";
import { tokens, type TokenSymbol } from "@/lib/coingecko";
import { actionHeaders } from "@/lib/action-headers";
import { externalOrigin, readJson, RequestError } from "@/lib/request-origin";
import { actionPathFor, allowAction, withBlink } from "@/lib/visitor";
import { currentVisitor } from "@/lib/visitor-context";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };
const headers = { ...actionHeaders, "Cache-Control": "no-store" };
const missing = () => Response.json({ message: "This Blink link is unavailable or expired. Open SOUP to create a fresh link." }, { status: 404, headers });
const limited = () => Response.json({ message: "Too many action requests. Please wait a moment." }, { status: 429, headers: { ...headers, "Retry-After": "60" } });

export function OPTIONS() {
  return new Response(null, { status: 204, headers });
}

export async function GET(request: Request, { params }: Context) {
  if (!allowAction(request)) return limited();
  const { id } = await params;
  return withBlink(request, id, missing, async () => {
  try {
    const { settlement, title } = await withStore((circles) => {
      const { circle, settlement } = findPayment(circles, id);
      return { settlement, title: circle.splits.find((split) => split.id === settlement.splitId)?.name ?? settlement.splitId };
    });
    const payment = settlement.payment;
    const origin = externalOrigin(request);
    const safeSymbol = payment?.symbol.replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 16) || "token";
    const label = payment ? `Pay ${payment.amount} ${safeSymbol}` : "Prepare payment in SOUP";
    const symbol = !payment || payment.mint === null ? (payment ? "SOL" : "USDC") : (Object.keys(tokens) as TokenSymbol[]).find((key) => key !== "SOL" && tokens[key].mint === payment.mint);
    const search = symbol ? new URLSearchParams({ token: symbol }) : new URLSearchParams({ mint: payment!.mint! });
    const current = await getQuoteResponse(search);
    const quote: unknown = await current.json();
    const currentPrice = current.ok && quote && typeof quote === "object" && "usd" in quote && typeof quote.usd === "number"
      ? "stale" in quote && quote.stale === true
        ? `Cached CoinGecko price: $${quote.usd}; it may be out of date.`
        : `Current CoinGecko price: $${quote.usd}.`
      : "Current CoinGecko quote unavailable.";
    const metadata = {
      type: "action",
      icon: new URL("/icon.svg", origin).toString(),
      title: `Settle ${title}`,
      description: payment ? `$${settlement.amountUsd.toFixed(2)} · Fixed at $${payment.quoteUsd} per ${payment.symbol}, quoted ${payment.quotedAt}. ${currentPrice} Confirm recipient and amount in your wallet.` : `${currentPrice} Open SOUP to choose a token and prepare a payment.`,
      label,
      disabled: !payment || payment.status !== "PENDING" || Boolean(payment.demoOnly),
      links: { actions: [{ type: "transaction", label, href: actionPathFor(currentVisitor(), id) }] },
    } satisfies ActionGetResponse;
    return Response.json(metadata, { headers });
  } catch (error) {
    if (error instanceof PaymentError) return Response.json({ message: error.message }, { status: error.status, headers });
    console.error("Blink metadata failed.");
    return Response.json({ message: "Could not load action." }, { status: 500, headers });
  }
  });
}

export async function POST(request: Request, { params }: Context) {
  if (!allowAction(request)) return limited();
  const { id } = await params;
  return withBlink(request, id, missing, async () => {
  try {
    const body = await readJson(request, false);
    if (!body || typeof body !== "object" || !("account" in body) || typeof body.account !== "string") return Response.json({ message: "A valid account is required." }, { status: 400, headers });
    let payer: PublicKey;
    try { payer = new PublicKey(body.account); } catch { return Response.json({ message: "A valid account is required." }, { status: 400, headers }); }
    if (!PublicKey.isOnCurve(payer.toBytes())) return Response.json({ message: "Account must be a signing wallet." }, { status: 400, headers });
    const settlement = await withStore((circles) => findPayment(circles, id).settlement);
    if (!settlement.payment || settlement.payment.status !== "PENDING" || settlement.payment.demoOnly) throw new PaymentError("Prepare a live pending payment in SOUP first.", 409);
    const { blockhash } = await rpcConnection().getLatestBlockhash("confirmed");
    const transaction = buildTransfer(settlement, payer, blockhash);
    return Response.json({ type: "transaction", transaction: transaction.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64"), message: "Review and sign this SOUP settlement." }, { headers });
  } catch (error) {
    if (error instanceof PaymentError || error instanceof RequestError) return Response.json({ message: error.message }, { status: error.status, headers });
    console.error("Blink transaction failed.");
    return Response.json({ message: "Could not create transaction. Please try again." }, { status: 502, headers });
  }
  });
}
