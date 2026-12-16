import "server-only";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { z } from "zod";
import { tokens, tokenSymbolSchema, type FxQuote } from "./coingecko";
import { getQuoteResponse } from "./fx-server";
import { demoWallets, legacyDemoWallets, type Circle, type Payment, type Settlement } from "./schema";
import { amountInBaseUnits } from "./solana-pay";
import { withStore } from "./store";

export const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const ASSOCIATED_TOKEN_PROGRAM = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const sampleWallets = new Set([...demoWallets, ...legacyDemoWallets]);

export class PaymentError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

export function rpcConnection(): Connection {
  const key = process.env.ALCHEMY_API_KEY;
  if (!key) throw new PaymentError("ALCHEMY_API_KEY is required for Solana RPC.", 503);
  return new Connection(`https://solana-mainnet.g.alchemy.com/v2/${encodeURIComponent(key)}`, "confirmed");
}

export function findPayment(circles: Circle[], id: string): { circle: Circle; settlement: Settlement } {
  for (const circle of circles) {
    const settlement = circle.settlements.find((entry) => entry.id === id);
    if (settlement) return { circle, settlement };
  }
  throw new PaymentError("Settlement not found.", 404);
}

export function associatedAddress(owner: PublicKey, mint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([owner.toBuffer(), TOKEN_PROGRAM.toBuffer(), mint.toBuffer()], ASSOCIATED_TOKEN_PROGRAM)[0];
}

const selectionSchema = z.object({
  token: tokenSymbolSchema.optional(), mint: z.string().max(44).optional(), autoShield: z.boolean().default(false),
}).refine((value) => Boolean(value.token) !== Boolean(value.mint), "Select one token or custom mint.");

async function quote(search: URLSearchParams): Promise<FxQuote> {
  const response = await getQuoteResponse(search);
  const result: unknown = await response.json();
  if (!response.ok) {
    const error = z.object({ error: z.string() }).safeParse(result);
    throw new PaymentError(error.success ? error.data.error : "Quote unavailable.", response.status);
  }
  const parsed = z.object({
    symbol: z.string().min(1).max(64), decimals: z.number().int().min(0).max(18).optional(),
    usd: z.number().positive(), change24h: z.number().nullable(), liquidityUsd: z.number().nullable(),
    guard: z.enum(["SAFE", "CAUTION", "BLOCKED", "UNAVAILABLE"]), updatedAt: z.string(), stale: z.boolean().optional(),
  }).safeParse(result);
  if (!parsed.success) throw new PaymentError("CoinGecko returned an invalid quote.", 502);
  return parsed.data;
}

export async function prepareSettlement(id: string, input: unknown): Promise<Settlement> {
  const parsed = selectionSchema.safeParse(input);
  if (!parsed.success) throw new PaymentError("Select a valid token or mint.");
  const original = await withStore((circles) => {
    const { circle, settlement } = findPayment(circles, id);
    const split = circle.splits.find((entry) => entry.id === settlement.splitId);
    if (!split || split.status !== "unsettled") throw new PaymentError("This split is already settled.", 409);
    return settlement;
  });
  if (original.payment) return original;
  let recipient: PublicKey;
  try { recipient = new PublicKey(original.recipient); } catch { throw new PaymentError("Invalid recipient wallet."); }
  if (!PublicKey.isOnCurve(recipient.toBytes())) throw new PaymentError("Replace the off-curve recipient with a valid wallet.");
  const demoOnly = sampleWallets.has(recipient.toBase58());

  const selection = parsed.data;
  const simulatedQuote = demoOnly && !process.env.COINGECKO_API_KEY && selection.token === "USDC";
  let selected: FxQuote = simulatedQuote
    ? { symbol: "USDC", usd: 1, change24h: null, liquidityUsd: null, guard: "UNAVAILABLE", updatedAt: new Date().toISOString() }
    : await quote(new URLSearchParams(selection.mint ? { mint: selection.mint } : { token: selection.token! }));
  const autoShielded = selected.guard === "BLOCKED" && selection.autoShield;
  const shieldedFrom = autoShielded ? selected.symbol : undefined;
  let symbol = selection.token;
  let mint = selection.mint ?? (symbol === "SOL" ? null : symbol ? tokens[symbol].mint : null);
  if (autoShielded) {
    selected = await quote(new URLSearchParams({ token: "USDC" }));
    symbol = "USDC";
    mint = tokens.USDC.mint;
  }
  if (!simulatedQuote && selected.guard !== "SAFE" && selected.guard !== "CAUTION") throw new PaymentError(`Liquidity Guard: ${selected.guard}. Payment not created.`);
  let decimals = symbol ? tokens[symbol].decimals : selected.decimals;
  if (decimals === undefined) throw new PaymentError("Mint decimals unavailable.");
  if (mint) {
    let mintKey: PublicKey;
    try { mintKey = new PublicKey(mint); } catch { throw new PaymentError("Invalid mint address."); }
    if (process.env.ALCHEMY_API_KEY && !demoOnly) {
      const info = await rpcConnection().getAccountInfo(mintKey, "confirmed");
      if (!info || !info.owner.equals(TOKEN_PROGRAM) || info.data.length !== 82 || info.data[45] !== 1) throw new PaymentError("Only initialized classic SPL token mints are supported.");
      if (info.data[44] !== decimals) throw new PaymentError("Mint decimals do not match the quote.");
      decimals = info.data[44];
    } else if (!symbol && !demoOnly) {
      throw new PaymentError("An Alchemy key is required to validate custom mints.", 503);
    }
  }
  const value = original.amountUsd / selected.usd;
  if (!Number.isFinite(value) || value <= 0 || value >= 1e21) throw new PaymentError("Payment amount is out of range.");
  const amount = value.toFixed(decimals).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
  try { amountInBaseUnits(amount, decimals); } catch { throw new PaymentError("Payment amount cannot be represented in this token."); }
  const guard = selected.guard === "SAFE" || selected.guard === "CAUTION" ? selected.guard : undefined;
  const payment: Payment = { reference: Keypair.generate().publicKey.toBase58(), mint, amount, decimals, symbol: selected.symbol, quoteUsd: selected.usd, quotedAt: selected.updatedAt, autoShielded, shieldedFrom, demoOnly, simulatedQuote, guard, status: "PENDING" };
  return withStore((circles) => {
    const { circle, settlement } = findPayment(circles, id);
    if (settlement.payment) return settlement;
    if (settlement.recipient !== original.recipient || settlement.amountUsd !== original.amountUsd || circle.splits.find((item) => item.id === settlement.splitId)?.status !== "unsettled") throw new PaymentError("The split changed; request a new quote.", 409);
    settlement.payment = payment;
    return settlement;
  }, true);
}

export function buildTransfer(settlement: Settlement, payer: PublicKey, blockhash: string): Transaction {
  const payment = settlement.payment;
  if (!payment || payment.status !== "PENDING" || payment.demoOnly) throw new PaymentError("No live pending payment request.", 409);
  const recipient = new PublicKey(settlement.recipient);
  const reference = new PublicKey(payment.reference);
  const units = amountInBaseUnits(payment.amount, payment.decimals);
  const transaction = new Transaction({ feePayer: payer, recentBlockhash: blockhash });
  if (!payment.mint) {
    const instruction = SystemProgram.transfer({ fromPubkey: payer, toPubkey: recipient, lamports: units });
    instruction.keys.push({ pubkey: reference, isSigner: false, isWritable: false });
    transaction.add(instruction);
  } else {
    const mint = new PublicKey(payment.mint);
    const source = associatedAddress(payer, mint);
    const destination = associatedAddress(recipient, mint);
    transaction.add(new TransactionInstruction({
      programId: ASSOCIATED_TOKEN_PROGRAM,
      keys: [
        { pubkey: payer, isSigner: true, isWritable: true }, { pubkey: destination, isSigner: false, isWritable: true },
        { pubkey: recipient, isSigner: false, isWritable: false }, { pubkey: mint, isSigner: false, isWritable: false },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false }, { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
      ], data: Buffer.from([1]),
    }));
    const data = Buffer.alloc(10);
    data[0] = 12;
    data.writeBigUInt64LE(units, 1);
    data[9] = payment.decimals;
    transaction.add(new TransactionInstruction({
      programId: TOKEN_PROGRAM,
      keys: [
        { pubkey: source, isSigner: false, isWritable: true }, { pubkey: mint, isSigner: false, isWritable: false },
        { pubkey: destination, isSigner: false, isWritable: true }, { pubkey: payer, isSigner: true, isWritable: false },
        { pubkey: reference, isSigner: false, isWritable: false },
      ], data,
    }));
  }
  return transaction;
}
