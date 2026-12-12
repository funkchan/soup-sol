import { strict as assert } from "node:assert";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Connection, Keypair, PublicKey, Transaction, type ParsedTransactionWithMeta, type VersionedTransactionResponse } from "@solana/web3.js";

function testRequest(url: string, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers);
  headers.set("Origin", new URL(url).origin);
  if (init.body !== undefined) headers.set("Content-Type", "application/json");
  return new Request(url, { ...init, headers });
}

test("payment preparation, Blink transaction, and verified receipt share immutable terms", async (t) => {
  const originalDir = process.cwd();
  const originalFetch = globalThis.fetch;
  const originalAlchemy = process.env.ALCHEMY_API_KEY;
  const originalGecko = process.env.COINGECKO_API_KEY;
  const originalDemo = process.env.SOUP_DEMO_MODE;
  const originalDataDir = process.env.SOUP_DATA_DIR;
  const originalPublicOrigin = process.env.SOUP_PUBLIC_ORIGIN;
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const directory = await mkdtemp(path.join(tmpdir(), "soup-payment-test-"));
  try {
    process.chdir(directory);
    process.env.SOUP_DATA_DIR = path.join(directory, ".data");
    delete process.env.SOUP_PUBLIC_ORIGIN;
    process.env.ALCHEMY_API_KEY = "test-key";
    process.env.COINGECKO_API_KEY = "test-key";
    delete process.env.SOUP_DEMO_MODE;
    const { withStore } = await import("./store");
    const { tokens } = await import("./coingecko");
    const { associatedAddress, buildTransfer, TOKEN_PROGRAM } = await import("./settlement-server");
    const { createSolanaPayUrl } = await import("./solana-pay");
    const { mutateCircles } = await import("./circle-mutations");
    const { matchesPayment } = await import("./verify-settlement");
    const { POST: prepare } = await import("../app/api/settlements/[id]/route");
    const { POST: verify } = await import("../app/api/settlements/[id]/verify/route");
    const { POST: contribute } = await import("../app/api/circles/[id]/pots/[goalId]/contributions/route");
    const action = await import("../app/api/actions/settle/[id]/route");
    const recipient = Keypair.generate().publicKey;
    const payer = Keypair.generate().publicKey;
    const context = { params: Promise.resolve({ id: "groceries" }) };
    await withStore((circles) => { circles[0].settlements[0].recipient = recipient.toBase58(); }, true);
    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.includes("/pools")) return Response.json({ data: [{ attributes: { reserve_in_usd: url.includes(tokens.JUP.mint) ? "100" : "500000" } }] });
      return Response.json(url.includes("jupiter-exchange-solana") ? { "jupiter-exchange-solana": { usd: 2, usd_24h_change: 1 } } : { "usd-coin": { usd: 1, usd_24h_change: 0.1 } });
    };
    const mintData = Buffer.alloc(82);
    mintData[44] = 6; mintData[45] = 1;
    t.mock.method(Connection.prototype, "getAccountInfo", async () => ({ data: mintData, executable: false, owner: TOKEN_PROGRAM, lamports: 1 }));
    t.mock.method(Connection.prototype, "getLatestBlockhash", async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 1 }));
    let signaturesFound = false;
    t.mock.method(Connection.prototype, "getSignaturesForAddress", async () => signaturesFound ? [{ signature: "test-signature", slot: 1, err: null, memo: null, confirmationStatus: "finalized" as const }] : []);
    let parsedTransaction: ParsedTransactionWithMeta | null = null;
    let rawTransaction: VersionedTransactionResponse | null = null;
    t.mock.method(Connection.prototype, "getParsedTransaction", async () => parsedTransaction);
    t.mock.method(Connection.prototype, "getTransaction", async () => rawTransaction);

    const response = await prepare(testRequest("http://localhost/api/settlements/groceries", { method: "POST", body: JSON.stringify({ token: "JUP", autoShield: true }) }), context);
    assert.equal(response.status, 200);
    const { settlement } = await response.json();
    assert.equal(settlement.payment.mint, tokens.USDC.mint);
    assert.equal(settlement.payment.autoShielded, true);
    assert.equal(settlement.payment.amount, "21.6");
    const reference = new PublicKey(settlement.payment.reference);
    const uri = createSolanaPayUrl(settlement);
    const query = new URLSearchParams(uri.split("?")[1]);
    assert.equal(query.get("reference"), reference.toBase58());
    assert.equal(query.get("spl-token"), tokens.USDC.mint);
    assert.equal(query.get("amount"), "21.6");
    const native = { ...settlement, payment: { ...settlement.payment, mint: null, amount: "0.1", decimals: 9, symbol: "SOL" } };
    const nativeTransfer = buildTransfer(native, payer, Keypair.generate().publicKey.toBase58()).instructions[0];
    assert.equal(nativeTransfer.keys[2].pubkey.toBase58(), reference.toBase58());
    assert.equal(nativeTransfer.data.readBigUInt64LE(4).toString(), "100000000");
    assert.equal(new URLSearchParams(createSolanaPayUrl(native).split("?")[1]).has("spl-token"), false);
    const repeated = await prepare(testRequest("http://localhost/api/settlements/groceries", { method: "POST", body: JSON.stringify({ token: "SOL" }) }), context);
    assert.equal((await repeated.json()).settlement.payment.reference, reference.toBase58());
    await assert.rejects(withStore((circles) => mutateCircles(circles, "DELETE", circles[0].id, ["splits", "groceries"], undefined), true), /payment request/);

    const missingAccount = await action.POST(testRequest("http://localhost/api/actions/settle/groceries", { method: "POST", body: "{}" }), context);
    assert.equal(missingAccount.status, 400);
    const metadata = await action.GET(testRequest("http://localhost/api/actions/settle/groceries"), context);
    assert.equal(metadata.headers.get("access-control-allow-origin"), "*");
    const metadataBody = await metadata.json();
    assert.match(metadataBody.label, /21.6 USDC/);
    assert.match(metadataBody.description, /Current CoinGecko price/);
    assert.equal(metadataBody.links.actions[0].type, "transaction");
    const actionResponse = await action.POST(testRequest("http://localhost/api/actions/settle/groceries", { method: "POST", body: JSON.stringify({ account: payer.toBase58() }) }), context);
    assert.equal(actionResponse.status, 200);
    const transaction = Transaction.from(Buffer.from((await actionResponse.json()).transaction, "base64"));
    rawTransaction = { slot: 1, transaction: { message: transaction.compileMessage(), signatures: [] }, meta: null };
    const transfer = transaction.instructions[1];
    assert.equal(transfer.programId.toBase58(), TOKEN_PROGRAM.toBase58());
    assert.equal(transfer.keys.at(-1)?.pubkey.toBase58(), reference.toBase58());
    assert.equal(transfer.data.readBigUInt64LE(1).toString(), "21600000");

    const pending = await verify(testRequest("http://localhost/api/settlements/groceries/verify", { method: "POST", body: "{}" }), context);
    const pendingBody = await pending.json();
    assert.equal(pendingBody.status, "PENDING");
    assert.equal(pendingBody.settlement.payment.status, "PENDING");
    const throttled = await verify(testRequest("http://localhost/api/settlements/groceries/verify", { method: "POST", body: "{}" }), context);
    assert.equal(throttled.status, 429);
    const destination = associatedAddress(recipient, new PublicKey(tokens.USDC.mint));
    const source = associatedAddress(payer, new PublicKey(tokens.USDC.mint));
    const tokenBalance = (amount: string) => ({ accountIndex: 1, mint: tokens.USDC.mint, owner: recipient.toBase58(), uiTokenAmount: { amount, decimals: 6, uiAmount: null, uiAmountString: "0" } });
    parsedTransaction = {
      slot: 1,
      transaction: { signatures: [], message: {
        accountKeys: [reference, destination, source].map((pubkey) => ({ pubkey, signer: false, writable: true })),
        recentBlockhash: Keypair.generate().publicKey.toBase58(),
        instructions: [{ program: "associated-token", programId: TOKEN_PROGRAM, parsed: { type: "create", info: {} } }, { program: "spl-token", programId: TOKEN_PROGRAM, parsed: { type: "transferChecked", info: { source: source.toBase58(), destination: destination.toBase58(), tokenAmount: { amount: "21600000" } } } }],
      } },
      meta: { err: null, fee: 5000, preBalances: [1, 1, 1], postBalances: [1, 1, 1], preTokenBalances: [tokenBalance("0"), { ...tokenBalance("21600000"), accountIndex: 2, owner: payer.toBase58() }], postTokenBalances: [tokenBalance("21599999")] },
    };
    signaturesFound = true;
    now += 3000;
    const insufficient = await verify(testRequest("http://localhost/api/settlements/groceries/verify", { method: "POST", body: "{}" }), context);
    assert.equal((await insufficient.json()).settlement.payment.status, "PENDING");
    parsedTransaction.meta!.postTokenBalances = [tokenBalance("21600000")];
    assert.equal(matchesPayment(parsedTransaction, settlement, rawTransaction, [reference.toBase58()]), true);
    parsedTransaction.meta!.preTokenBalances![1].owner = recipient.toBase58();
    assert.equal(matchesPayment(parsedTransaction, settlement, rawTransaction, [reference.toBase58()]), false);
    parsedTransaction.meta!.preTokenBalances![1].owner = payer.toBase58();
    parsedTransaction.transaction.message.accountKeys[0].pubkey = payer;
    assert.equal(matchesPayment(parsedTransaction, settlement, rawTransaction, [reference.toBase58()]), false);
    parsedTransaction.transaction.message.accountKeys[0].pubkey = reference;
    parsedTransaction.meta!.err = { InstructionError: [0, "InvalidArgument"] };
    assert.equal(matchesPayment(parsedTransaction, settlement, rawTransaction, [reference.toBase58()]), false);
    parsedTransaction.meta!.err = null;
    await withStore((circles) => {
      circles[0].settlements[1].payment = { ...settlement.payment, reference: Keypair.generate().publicKey.toBase58(), status: "PAID", signature: "test-signature" };
    }, true);
    now += 3000;
    const replay = await verify(testRequest("http://localhost/api/settlements/groceries/verify", { method: "POST", body: "{}" }), context);
    assert.equal(replay.status, 409);
    await withStore((circles) => { delete circles[0].settlements[1].payment; }, true);
    now += 3000;
    const confirmed = await verify(testRequest("http://localhost/api/settlements/groceries/verify", { method: "POST", body: "{}" }), context);
    assert.equal((await confirmed.json()).settlement.payment.status, "PAID");
    const saved = await withStore((circles) => circles[0]);
    assert.equal(saved.settlements[0].payment?.signature, "test-signature");
    assert.equal(saved.settlements[0].payment?.solscanUrl, "https://solscan.io/tx/test-signature");
    assert.equal(saved.splits[0].status, "settled");

    await withStore((circles) => { circles[0].settlements[1].recipient = recipient.toBase58(); }, true);
    const pizza = { params: Promise.resolve({ id: "pizza" }) };
    const second = await prepare(testRequest("http://localhost/api/settlements/pizza", { method: "POST", body: JSON.stringify({ token: "USDC" }) }), pizza);
    assert.notEqual((await second.json()).settlement.payment.reference, reference.toBase58());
    const demoRequest = () => testRequest("http://localhost/api/settlements/pizza/verify", { method: "POST", body: JSON.stringify({ demo: true }) });
    assert.equal((await verify(demoRequest(), pizza)).status, 403);
    process.env.SOUP_DEMO_MODE = "true";
    const demo = await verify(demoRequest(), pizza);
    assert.equal(demo.status, 403);
    delete process.env.ALCHEMY_API_KEY;
    delete process.env.SOUP_DEMO_MODE;
    await withStore((circles) => { circles[1].settlements[0].recipient = recipient.toBase58(); }, true);
    const coffee = { params: Promise.resolve({ id: "coffee" }) };
    const noKey = await prepare(testRequest("http://localhost/api/settlements/coffee", { method: "POST", body: JSON.stringify({ token: "USDC" }) }), coffee);
    assert.equal((await noKey.json()).demoAllowed, false);
    const noKeyDemo = await verify(testRequest("http://localhost/api/settlements/coffee/verify", { method: "POST", body: JSON.stringify({ demo: true }) }), coffee);
    assert.equal(noKeyDemo.status, 403);

    const pot = { params: Promise.resolve({ id: "sunday-table", goalId: "cabin" }) };
    const contribution = await contribute(testRequest("http://localhost/api/circles/sunday-table/pots/cabin/contributions", { method: "POST", body: JSON.stringify({ memberId: "sam", amountUsd: 12.34 }) }), pot);
    assert.equal(contribution.status, 201);
    const created = await contribution.json();
    const contributionSettlement = created.circles[0].settlements.find((entry: { splitId: string }) => entry.splitId === created.splitId);
    const contributionContext = { params: Promise.resolve({ id: contributionSettlement.id }) };
    delete process.env.COINGECKO_API_KEY;
    const demoPrepare = await prepare(testRequest("http://localhost/api/settlements/demo", { method: "POST", body: JSON.stringify({ token: "USDC" }) }), contributionContext);
    const demoPayment = (await demoPrepare.json()).settlement.payment;
    assert.equal(demoPayment.demoOnly, true);
    assert.equal(demoPayment.simulatedQuote, true);
    const demoMetadata = await action.GET(testRequest("http://localhost/api/actions/settle/demo"), contributionContext);
    assert.equal((await demoMetadata.json()).disabled, true);
    const demoAction = await action.POST(testRequest("http://localhost/api/actions/settle/demo", { method: "POST", body: JSON.stringify({ account: payer.toBase58() }) }), contributionContext);
    assert.equal(demoAction.status, 409);
    const confirmContribution = () => verify(testRequest("http://localhost/api/settlements/demo/verify", { method: "POST", body: JSON.stringify({ demo: true }) }), contributionContext);
    assert.equal((await (await confirmContribution()).json()).status, "DEMO");
    assert.equal((await (await confirmContribution()).json()).status, "DEMO");
    const goal = await withStore((circles) => circles[0].goals.find((entry) => entry.id === "cabin"));
    assert.equal(goal?.savedUsd, 852.34);
    assert.equal(goal?.demoSavedUsd, 12.34);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalAlchemy === undefined) delete process.env.ALCHEMY_API_KEY; else process.env.ALCHEMY_API_KEY = originalAlchemy;
    if (originalGecko === undefined) delete process.env.COINGECKO_API_KEY; else process.env.COINGECKO_API_KEY = originalGecko;
    if (originalDemo === undefined) delete process.env.SOUP_DEMO_MODE; else process.env.SOUP_DEMO_MODE = originalDemo;
    if (originalDataDir === undefined) delete process.env.SOUP_DATA_DIR; else process.env.SOUP_DATA_DIR = originalDataDir;
    if (originalPublicOrigin === undefined) delete process.env.SOUP_PUBLIC_ORIGIN; else process.env.SOUP_PUBLIC_ORIGIN = originalPublicOrigin;
    process.chdir(originalDir);
    await rm(directory, { recursive: true, force: true });
  }
});
