"use client";

import { useEffect, useRef, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import {
  ArrowRight, ArrowUpRight, Check, ChevronDown,
  CookingPot, ExternalLink, Heart, Info, Leaf, LockKeyhole, ShieldCheck, Sparkles,
  UsersRound, Wallet, X, ShieldOff, TriangleAlert, CircleHelp,
} from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { tokens, type FxQuote, type TokenSymbol } from "@/lib/coingecko";
import { apiError, friendlyError } from "@/lib/client-errors";
import { createSolanaPayUrl } from "@/lib/solana-pay";
import { circles as sampleCircles, demoWallets, legacyDemoWallets, type Circle, type Settlement, type Split, type Goal } from "@/lib/schema";
import { CircleEditor } from "./circle-editor";

const money = (amount: number) => `$${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const compactMoney = (amount: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 2 }).format(amount);
const geckoLink = <a href="https://www.coingecko.com/en/api" target="_blank" rel="noopener noreferrer">Data powered by CoinGecko API</a>;
const isValidWallet = (wallet: string) => {
  try { const key = new PublicKey(wallet); return key.toBase58() === wallet && PublicKey.isOnCurve(key.toBytes()); } catch { return false; }
};

function guardMessage(state: FxQuote["guard"], symbol: string, simulated = false) {
  if (simulated) return "This demo quote has no live liquidity check.";
  switch (state) {
    case "SAFE": return `Plenty of liquidity: paying with ${symbol} may work normally, but is not guaranteed.`;
    case "CAUTION": return `Use caution with ${symbol}: liquidity is limited or the price has changed sharply.`;
    case "BLOCKED": return `Not enough liquidity: paying with ${symbol} is blocked.`;
    case "UNAVAILABLE": return `Liquidity information for ${symbol} is unavailable.`;
  }
}

function restoreFocus(trigger: HTMLButtonElement | null, key?: string) {
  window.setTimeout(() => {
    const fallback = key
      ? [...document.querySelectorAll<HTMLButtonElement>("[data-focus-trigger]")].find((button) => button.dataset.focusTrigger === key)
      : null;
    const target = trigger?.isConnected ? trigger : fallback;
    target?.focus();
  }, 0);
}

function Guard({ quote, loading, simulated }: { quote: FxQuote | null; loading: boolean; simulated: boolean }) {
  const state = quote?.guard ?? "UNAVAILABLE";
  const Icon = state === "SAFE" ? ShieldCheck : state === "BLOCKED" ? ShieldOff : state === "CAUTION" ? TriangleAlert : CircleHelp;
  const depth = quote?.liquidityUsd;
  const swing = quote?.change24h;
  return <div className={`guard-box guard-${state.toLowerCase()}`}>
    <Icon size={20} aria-hidden="true" /><div className="guard-content">
      <div className="guard-heading"><strong>Liquidity Guard</strong><span className="guard-pill">{loading ? "CHECKING" : state}</span></div>
      <p aria-live="polite">{loading ? "Checking liquidity…" : quote ? guardMessage(state, quote.symbol, simulated) : "Liquidity information is unavailable."}</p>
      <div className="gauge-label"><span>Pool depth</span><strong>{depth == null ? "Unavailable" : compactMoney(depth)}</strong></div>
      <div className="gauge depth-gauge"><i style={{ width: `${Math.min(100, (depth ?? 0) / 250000 * 100)}%` }} /></div><div className="gauge-label"><span>$50k</span><span>$250k</span></div>
      <div className="gauge-label"><span>24h change</span><strong>{swing == null ? "Unavailable" : `${swing.toFixed(2)}%`}</strong></div>
      <div className="gauge swing-gauge"><i style={{ width: `${Math.min(100, Math.abs(swing ?? 0) / 15 * 100)}%` }} /></div><div className="gauge-label"><span>0%</span><span>±15%</span></div>
      {geckoLink}
    </div>
  </div>;
}

function Avatars({ circle, ids, small = false }: { circle: Circle; ids: string[]; small?: boolean }) {
  return (
    <div className={`avatars ${small ? "avatars-small" : ""}`}>
      {ids.map((id) => {
        const member = circle.members.find((person) => person.id === id);
        return member ? <span key={id} title={member.name} style={{ backgroundColor: member.color }}>{member.initials}</span> : null;
      })}
    </div>
  );
}

function PitchIn({ circle, goal, onClose, onCreated }: { circle: Circle; goal: Goal; onClose: () => void; onCreated: (circles: Circle[], splitId: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const errorMessage = useRef<HTMLParagraphElement>(null);
  const [amount, setAmount] = useState("");
  const [custodian, setCustodian] = useState(circle.members[0]?.id ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => { if (error) errorMessage.current?.focus(); }, [error]);
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/circles/${encodeURIComponent(circle.id)}/pots/${encodeURIComponent(goal.id)}/contributions`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ memberId: custodian, amountUsd: Number(amount) }) });
      const data = await response.json().catch(() => null) as { circles?: Circle[]; splitId?: string; error?: string } | null;
      if (!response.ok || !data?.circles || !data.splitId) throw new Error(apiError(response, data?.error, "Could not create contribution."));
      onCreated(data.circles, data.splitId);
    } catch (err) { setError(friendlyError(err, "Could not create contribution.")); }
    finally { setBusy(false); }
  }
  return <dialog ref={dialog} className="modal native-modal" onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); onClose(); } }} onCancel={(event) => { event.preventDefault(); onClose(); }} aria-labelledby="pitch-title">
    <div className="modal-head"><h2 id="pitch-title">Pitch in: {goal.name}</h2><button className="icon-button" onClick={onClose} aria-label="Close">×</button></div>
    <p>Choose who will hold the contribution for your circle.</p>
    <form onSubmit={(event) => void submit(event)}>
      <div className="editor-label"><label htmlFor="pitch-custodian">Custodian</label><select id="pitch-custodian" value={custodian} onChange={(event) => setCustodian(event.target.value)}>{circle.members.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}</select></div>
      <div className="editor-label"><label htmlFor="pitch-amount">Contribution (USD)</label><input id="pitch-amount" type="number" min="0.01" step="0.01" placeholder="25.00" value={amount} onChange={(event) => setAmount(event.target.value)} required /></div>
      {error && <p ref={errorMessage} className="error-text" role="alert" tabIndex={-1}>{error}</p>}
      <div className="editor-actions"><button className="settle-button primary-button" disabled={busy}>Continue to settlement</button></div>
    </form>
  </dialog>;
}

function SettlementModal({ circle, split, settlement, onClose, onUpdated, onManageMember }: { circle: Circle; split: Split; settlement: Settlement; onClose: () => void; onUpdated: () => Promise<void>; onManageMember: (id: string, trigger: HTMLButtonElement) => void }) {
  const [symbol, setSymbol] = useState<TokenSymbol | "CUSTOM">("USDC");
  const [mint, setMint] = useState("");
  const [quote, setQuote] = useState<FxQuote | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [origin, setOrigin] = useState("");
  const [stored, setStored] = useState(settlement);
  const [autoShield, setAutoShield] = useState(true);
  const [demoAllowed, setDemoAllowed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [shieldQuote, setShieldQuote] = useState<FxQuote | null>(null);
  const [simulatedQuote, setSimulatedQuote] = useState(false);
  const [actionPath, setActionPath] = useState("");
  const [quoteRetry, setQuoteRetry] = useState(0);
  const [canRetryQuote, setCanRetryQuote] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const errorMessage = useRef<HTMLParagraphElement>(null);
  const payer = circle.members.find((member) => member.id === split.paidBy);
  const validWallet = isValidWallet(stored.recipient);
  const demoWallet = [...demoWallets, ...legacyDemoWallets].includes(stored.recipient);

  useEffect(() => {
    setOrigin(window.location.origin);
    dialog.current?.showModal();
  }, []);
  useEffect(() => { if (error) errorMessage.current?.focus(); }, [error]);

  useEffect(() => {
    setActionPath("");
    const controller = new AbortController();
    fetch(`/api/settlements/${encodeURIComponent(settlement.id)}`, { signal: controller.signal }).then(async (response) => {
      const data = await response.json().catch(() => null) as { settlement?: Settlement; demoAllowed?: boolean; error?: string; actionPath?: string } | null;
      if (!response.ok || !data?.settlement) throw new Error(apiError(response, data?.error, "Could not load settlement."));
      setStored(data.settlement);
      setDemoAllowed(Boolean(data.demoAllowed));
      if (data.actionPath) setActionPath(data.actionPath);
    }).catch((err: unknown) => { if (!controller.signal.aborted) setError(friendlyError(err, "Could not load settlement.")); });
    return () => controller.abort();
  }, [settlement.id]);

  useEffect(() => {
    if (stored.payment) { setLoading(false); return; }
    const controller = new AbortController();
    setLoading(true);
    setQuote(null);
    setSimulatedQuote(false);
    setError("");
    setCanRetryQuote(false);
    async function load() {
      try {
        const query = symbol === "CUSTOM" ? `mint=${encodeURIComponent(mint.trim())}` : `token=${symbol}`;
        const response = await fetch(`/api/fx?${query}`, { signal: controller.signal });
        const data = await response.json().catch(() => null) as (FxQuote & { error?: string }) | null;
        if (response.status === 503 && demoWallet && symbol === "USDC") {
          setSimulatedQuote(true);
          setQuote({ symbol: "USDC", usd: 1, liquidityUsd: null, change24h: null, guard: "UNAVAILABLE", updatedAt: new Date().toISOString() });
          return;
        }
        if (!response.ok || !data) {
          setCanRetryQuote(response.status >= 500 || !data || data.error === "Internal error");
          throw new Error(apiError(response, data?.error, "Could not load a live quote."));
        }
        setQuote(data);
      } catch (err) {
        if (!controller.signal.aborted) {
          if (err instanceof TypeError) setCanRetryQuote(true);
          setError(friendlyError(err, "Could not load a live quote."));
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    const timer = window.setTimeout(() => { void load(); }, symbol === "CUSTOM" ? 350 : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [symbol, mint, stored.payment, demoWallet, quoteRetry]);

  useEffect(() => {
    setShieldQuote(null);
    if (stored.payment || quote?.guard !== "BLOCKED" || !autoShield) return;
    const controller = new AbortController();
    fetch("/api/fx?token=USDC", { signal: controller.signal }).then(async (response) => {
      const data = await response.json().catch(() => null) as (FxQuote & { error?: string }) | null;
      if (!response.ok || !data) {
        setCanRetryQuote(response.status >= 500 || !data || data.error === "Internal error");
        throw new Error(apiError(response, data?.error, "Could not load USDC quote."));
      }
      setShieldQuote(data);
    }).catch((err: unknown) => {
      if (!controller.signal.aborted) {
        if (err instanceof TypeError) setCanRetryQuote(true);
        setError(friendlyError(err, "Could not load USDC quote."));
      }
    });
    return () => controller.abort();
  }, [quote, autoShield, stored.payment]);

  const decimals = symbol === "CUSTOM" ? quote?.decimals : tokens[symbol].decimals;
  const amount = quote && decimals !== undefined ? (settlement.amountUsd / quote.usd).toFixed(decimals).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "") : null;
  const payment = stored.payment;
  const payUrl = payment?.status === "PENDING" && !payment.demoOnly ? createSolanaPayUrl(stored) : null;
  const actionUrl = origin && actionPath ? new URL(actionPath, origin).toString() : "";
  const blinkUrl = actionUrl ? `https://dial.to/?action=${encodeURIComponent(`solana-action:${actionUrl}`)}` : "";
  const shielded = quote?.guard === "BLOCKED" && autoShield;
  const shieldAmount = shieldQuote ? (settlement.amountUsd / shieldQuote.usd).toFixed(tokens.USDC.decimals).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "") : null;

  async function prepare() {
    setBusy(true); setError(""); setNotice(""); setCanRetryQuote(false);
    try {
      const response = await fetch(`/api/settlements/${encodeURIComponent(settlement.id)}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(symbol === "CUSTOM" ? { mint: mint.trim(), autoShield } : { token: symbol, autoShield }),
      });
      const data = await response.json().catch(() => null) as { settlement?: Settlement; demoAllowed?: boolean; error?: string; actionPath?: string } | null;
      if (!response.ok || !data?.settlement) throw new Error(apiError(response, data?.error, "Could not prepare payment."));
      setStored(data.settlement); setDemoAllowed(Boolean(data.demoAllowed));
      if (data.actionPath) setActionPath(data.actionPath);
      await onUpdated();
    } catch (err) { setError(friendlyError(err, "Could not prepare payment.")); }
    finally { setBusy(false); }
  }

  async function verify(demo: boolean) {
    setBusy(true); setError(""); setNotice(""); setCanRetryQuote(false);
    try {
      const response = await fetch(`/api/settlements/${encodeURIComponent(settlement.id)}/verify`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ demo }) });
      const data = await response.json().catch(() => null) as { settlement?: Settlement; error?: string } | null;
      if (!response.ok || !data?.settlement) throw new Error(apiError(response, data?.error, "Could not verify payment."));
      setStored(data.settlement);
      if (data.settlement.payment?.status === "PENDING") setNotice("No matching confirmed payment yet.");
      await onUpdated();
    } catch (err) { setError(friendlyError(err, "Could not verify payment.")); }
    finally { setBusy(false); }
  }

  return (
    <dialog ref={dialog} className="modal native-modal" aria-labelledby="modal-title" onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); onClose(); } }} onCancel={(event) => { event.preventDefault(); onClose(); }}>
        <div className="modal-head">
          <div><span className="eyebrow">LET&apos;S SETTLE UP</span><h2 id="modal-title">A little less to owe.</h2></div>
          <button className="icon-button" onClick={onClose} aria-label="Close settlement preview"><X size={20} /></button>
        </div>
        <div className="settle-summary">
          <div className="split-emoji">{split.emoji}</div>
          <div><strong>{split.name}</strong><p>To {payer?.name} · your share</p></div>
          <strong className="settle-amount">{money(split.yourShareUsd)}</strong>
        </div>
        {demoWallet && <div className="demo-notice"><Info size={17} /> <span><strong>Demo address.</strong> This request is simulation only. Never send funds to this wallet.</span></div>}
        {!validWallet && payer && <div className="wallet-alert"><span>Add wallet for {payer.name}</span><button className="settle-button" onClick={(event) => onManageMember(payer.id, event.currentTarget)}>Manage wallet</button></div>}
        {!payment && <>
        <label className="field-label" htmlFor="token">PAY WITH</label>
        <div className="select-wrap token-select">
          <select id="token" value={symbol} onChange={(event) => setSymbol(event.target.value as TokenSymbol | "CUSTOM")}>
            {(Object.keys(tokens) as TokenSymbol[]).map((token) => <option value={token} key={token}>{token} — {tokens[token].name}</option>)}
            <option value="CUSTOM">Custom mint</option>
          </select>
          <ChevronDown size={17} />
        </div>
        {symbol === "CUSTOM" && <label className="field-label">SOLANA MINT ADDRESS<input className="mint-input" value={mint} onChange={(event) => setMint(event.target.value)} placeholder="Paste a base58 mint address" autoComplete="off" /></label>}
        <div className="quote-line" aria-live="polite">
          {loading ? "Fetching a fresh quote…" : shielded ? <><span>{quote?.symbol} ✕ → USDC ✓</span><strong>{shieldAmount ? `${shieldAmount} USDC` : "Checking USDC…"}</strong></> : quote && amount ? <><span>{quote.stale ? "Cached quote · may be out of date" : simulatedQuote ? "Demo quote · not live" : "Estimated amount"}</span><strong>{amount} {quote.symbol}</strong></> : null}
        </div>
        <Guard quote={quote} loading={loading} simulated={simulatedQuote} />
        <label className="shield-note"><LockKeyhole size={15} /><input type="checkbox" checked={autoShield} onChange={(event) => setAutoShield(event.target.checked)} /><span><strong>USDC auto-shield</strong> · Use USDC if the selected token is blocked. No swap is performed.</span></label>
        <button className="settle-button primary-button" disabled={!validWallet || busy || loading || !quote || (shielded ? !shieldQuote || !["SAFE", "CAUTION"].includes(shieldQuote.guard) : !simulatedQuote && !["SAFE", "CAUTION"].includes(quote.guard))} onClick={() => void prepare()}>{shielded ? "Shield to USDC & create request" : "Create payment request"}</button>
        </>}
        {payment && <>
        <div className="diner-check">
        <div className={`check-stamp stamp-${payment.status.toLowerCase()}`}>{payment.status}</div>
        <div className="check-header">SOUP · CHECK #{settlement.id.slice(0, 7).toUpperCase()}</div>
        <div className="check-row"><span>Item</span><strong>{split.name}</strong></div>
        <div className="check-row"><span>Share</span><strong>{money(settlement.amountUsd)}</strong></div>
        <div className="check-row"><span>{payment.simulatedQuote ? "Demo rate (not live)" : "Rate"}</span><strong>{money(payment.quoteUsd)} / {payment.symbol}</strong></div>
        <div className="check-row check-total"><span>TOTAL</span><strong>{payment.amount} {payment.symbol}</strong></div>
        {payment.autoShielded && <p>Shielded from {payment.shieldedFrom ?? "selected token"} (Liquidity BLOCKED)</p>}
        <p>{new Date(payment.quotedAt).toLocaleString()}</p>
        {payment.demoOnly && <p><strong>Demo only. No real payment can be made.</strong></p>}
        {payment.signature && <a href={`https://solscan.io/tx/${encodeURIComponent(payment.signature)}`} target="_blank" rel="noreferrer">View on Solscan</a>}
        {geckoLink}
        </div>
        <div className="preview-row">
          <div className="qr-box">{payUrl ? <QRCodeSVG value={payUrl} size={232} level="L" marginSize={4} bgColor="#FFFDF6" title="Solana Pay settlement QR code" /> : <span>{payment.demoOnly ? "Demo only" : payment.status}</span>}</div>
          <div>
            <strong>Solana Pay</strong>
            <p>{payment.demoOnly ? "Simulation only. There is no payment QR." : "Scan with a Solana Pay wallet. Verify the destination before signing."}</p>
            <span className={`guard-chip guard-${(payment.guard ?? "UNAVAILABLE").toLowerCase()}`}>Liquidity Guard · {payment.guard ?? "UNAVAILABLE"}</span>
            <p>{guardMessage(payment.guard ?? "UNAVAILABLE", payment.symbol, payment.simulatedQuote)}</p>
            {!payment.demoOnly && actionUrl && <div className="editor-actions"><button className="settle-button" onClick={() => { void navigator.clipboard.writeText(blinkUrl).then(() => setNotice("Blink copied."), () => setError("Could not copy Blink.")); }}>Copy Blink</button><a className="settle-button" href={blinkUrl} target="_blank" rel="noopener noreferrer">Open Blink <ExternalLink size={13} /></a></div>}
          </div>
        </div>
        {payUrl && <><div className="pay-preview"><span>SOLANA PAY REQUEST</span><code>{payUrl}</code></div><div className="pay-preview"><span>RECIPIENT WALLET</span><code>{stored.recipient}</code></div><div className="editor-actions"><button className="settle-button" onClick={() => { void navigator.clipboard.writeText(payUrl).then(() => setNotice("Payment link copied."), () => setError("Could not copy the payment link.")); }}>Copy payment link</button><button className="settle-button" onClick={() => { void navigator.clipboard.writeText(stored.recipient).then(() => setNotice("Wallet address copied."), () => setError("Could not copy the wallet address.")); }}>Copy wallet</button></div></>}
        {payment.status === "PENDING" ? <div className="editor-actions">{!payment.demoOnly && <button className="settle-button" disabled={busy} onClick={() => void verify(false)}>Verify on-chain</button>}{(demoAllowed || payment.demoOnly) && <button className="settle-button" disabled={busy} onClick={() => void verify(true)}>Demo Confirm (no payment)</button>}</div> : <p className="modal-footnote"><strong>{payment.status === "DEMO" ? "Demo confirmed — no on-chain payment. Pot totals may include simulated contributions." : "PAID"}</strong></p>}
        </>}
        {error && <><p ref={errorMessage} className="error-text" role="alert" tabIndex={-1}>{error}</p>{canRetryQuote && !stored.payment && <button className="settle-button" onClick={() => { setError(""); setQuoteRetry((value) => value + 1); }}>Retry</button>}</>}{notice && <p className="modal-footnote" role="status">{notice}</p>}
    </dialog>
  );
}

export default function Home() {
  const [circles, setCircles] = useState(sampleCircles);
  const [storeError, setStoreError] = useState("");
  const [circleId, setCircleId] = useState(sampleCircles[0].id);
  const [activeSplit, setActiveSplit] = useState<Split | null>(null);
  const [editing, setEditing] = useState(false);
  const [editMember, setEditMember] = useState<string>();
  const [pitchGoal, setPitchGoal] = useState<Goal | null>(null);
  const [showGuide, setShowGuide] = useState(false);
  const [guideStorageError, setGuideStorageError] = useState(false);
  const circle = circles.find((item) => item.id === circleId) ?? circles[0];
  const acceptServerLoad = useRef(true);
  const settleTrigger = useRef<HTMLButtonElement>(null);
  const settleTriggerKey = useRef<string | undefined>(undefined);
  const pitchTrigger = useRef<HTMLButtonElement>(null);
  const manageTrigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    try { setShowGuide(window.localStorage.getItem("soup-guide-dismissed") !== "true"); }
    catch { setShowGuide(true); setGuideStorageError(true); }
  }, []);

  function dismissGuide() {
    try { window.localStorage.setItem("soup-guide-dismissed", "true"); }
    catch { setGuideStorageError(true); }
    setShowGuide(false);
  }

  useEffect(() => {
    const controller = new AbortController();
    async function loadCircles() {
      try {
        const response = await fetch("/api/circles", { signal: controller.signal, cache: "no-store" });
        if (!response.ok) throw new Error("Could not load saved circles.");
        const data = await response.json() as { circles: Circle[] };
        if (!data.circles.length) throw new Error("The saved store has no circles.");
        if (!acceptServerLoad.current) return;
        setCircles(data.circles);
        setCircleId((current) => data.circles.some((item) => item.id === current) ? current : data.circles[0].id);
      } catch (error) {
        if (!controller.signal.aborted) setStoreError(error instanceof Error ? error.message : "Could not load saved circles.");
      }
    }
    void loadCircles();
    return () => controller.abort();
  }, []);
  const owed = circle.splits.filter((split) => split.status === "unsettled").reduce((sum, split) => sum + split.yourShareUsd, 0);
  const saved = circle.goals.reduce((sum, goal) => sum + goal.savedUsd, 0);
  const activeSettlement = activeSplit ? circle.settlements.find((settlement) => settlement.splitId === activeSplit.id) : undefined;
  async function refreshCircles() {
    acceptServerLoad.current = false;
    const response = await fetch("/api/circles", { cache: "no-store" });
    if (!response.ok) throw new Error("Could not refresh circles.");
    const data = await response.json() as { circles: Circle[] };
    setCircles(data.circles);
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <a className="brand" href="/" aria-label="SOUP home"><img className="brand-icon" src="/icon.svg" width="33" height="33" alt="" /><span>soup<span className="brand-dot">.</span></span></a>
        <div className="sidebar-label">YOUR LITTLE CORNER</div>
        <div className="nav-active"><CookingPot size={18} /><span>Overview</span><span className="nav-dot" /></div>
        <div className="sidebar-separator" />
        <div className="sidebar-label circle-label">YOUR CIRCLES <UsersRound size={15} /></div>
        {circles.map((item) => <button key={item.id} className={`circle-nav ${item.id === circleId ? "selected" : ""}`} onClick={() => { setCircleId(item.id); setActiveSplit(null); }}><span className="circle-nav-emoji">{item.emoji}</span><span>{item.name}</span>{item.id === circleId && <span className="circle-indicator" />}</button>)}
        <div className="sidebar-bottom">
          <div className="sidebar-illustration"><span>✳</span><CookingPot size={46} strokeWidth={1.2} /><span>✳</span></div>
          <strong>Better, together.</strong>
          <p>Small gifts, shared dreams.</p>
          <div className="sidebar-heart"><Heart size={13} fill="currentColor" /> MADE FOR SHARING</div>
        </div>
        <div className="profile"><span className="profile-avatar">Y</span><span><strong>You</strong><small>Personal account</small></span><ChevronDown size={16} /></div>
      </aside>

      <main className="main">
        <header className="topbar">
          <div className="breadcrumb">Your circles <span>/</span> <strong>{circle.name}</strong></div>
          <div className="topbar-right"><span className="demo-pill"><span /> DEMO SPACE</span><span className="top-avatar">Y</span></div>
        </header>
        <div className="content">
          {storeError && <p className="error-text" role="alert">{storeError} Showing sample data instead.</p>}
          <div className="mobile-brand"><img className="brand-icon" src="/icon.svg" width="33" height="33" alt="" /> soup.</div>
          <div className="welcome-row">
            <div><div className="overline"><Sparkles size={14} /> YOUR SHARED SPACE</div><h1>Good things are<br /><em>better shared.</em></h1><p className="intro">A little place for shared dreams.</p></div>
            <div className="welcome-art" aria-hidden="true"><span className="art-sparkle one">✳</span><span className="art-sparkle two">✴</span><div className="steam">⌇ &nbsp;⌇ &nbsp;⌇</div><div className="pot"><span>♥</span></div><div className="pot-shadow" /></div>
          </div>

          {showGuide && <section className="how-it-works" aria-labelledby="how-it-works-title">
            <div className="how-it-works-heading"><h2 id="how-it-works-title">How SOUP works</h2><button className="icon-button" onClick={dismissGuide} aria-label="Dismiss How SOUP works"><X size={18} aria-hidden="true" /></button></div>
            <ol>
              <li>Pick a shared pot or expense.</li>
              <li>Pitch in or settle up with whatever token you hold.</li>
              <li>Pay by QR code or Blink link, and SOUP checks the payment on Solana.</li>
            </ol>
          </section>}
          {guideStorageError && <p className="guide-storage-error" role="status">Your browser could not save this preference, so the guide may appear again.</p>}

          <div className="circle-bar">
            <div className="circle-title"><div className="circle-icon">{circle.emoji}</div><div><span className="eyebrow">GATHERED AROUND</span><div className="circle-select-wrap"><select aria-label="Switch circle" value={circleId} onChange={(event) => { setCircleId(event.target.value); setActiveSplit(null); }}>{circles.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select><ChevronDown size={17} /></div><p>{circle.description}</p></div></div>
            <div className="circle-people"><Avatars circle={circle} ids={circle.members.map((member) => member.id)} /><span>{circle.members.length} friends<br /><small>in this circle</small></span><button className="settle-button" data-focus-trigger="manage" onClick={(event) => { manageTrigger.current = event.currentTarget; setEditing(true); }}>Manage</button></div>
          </div>

          <div className="overview-grid">
            <div className="overview-item"><div className="overview-icon peach-icon"><CookingPot size={19} /></div><div><span>IN THE POTS</span><strong>{money(saved)}</strong><small>Growing together <ArrowUpRight size={12} /></small></div></div>
            <div className="overview-item"><div className="overview-icon yellow-icon"><Wallet size={19} /></div><div><span>YOUR OPEN BALANCE</span><strong>{money(owed)}</strong><small>Across {circle.splits.filter((split) => split.status === "unsettled").length} shared bowls</small></div></div>
            <div className="overview-item last"><div className="overview-icon sage-icon"><Heart size={19} /></div><div><span>GOOD COMPANY</span><strong>{circle.members.length} friends</strong><small>Making it happen together</small></div></div>
          </div>

          <section className="section pots-section">
            <div className="section-heading"><div><div className="section-kicker"><span>01</span> DREAMING UP SOMETHING GOOD</div><h2>Communal pots <span>✳</span></h2><p>Big dreams start with a little from everyone.</p></div><span className="section-count">{circle.goals.length} ACTIVE POTS</span></div>
            <div className="goals-grid" role="region" tabIndex={0} aria-label="Communal pots">
              {circle.goals.map((goal) => {
                const progress = Math.min(100, Math.round(goal.savedUsd / goal.targetUsd * 100));
                return <article className="goal-card" key={goal.id}>
                  <div className={`goal-art ${goal.color}`}><span className="goal-emoji">{goal.emoji}</span><span className="goal-doodle doodle-two" aria-hidden="true">✦</span><span className="goal-tag">THE GOOD STUFF</span></div>
                  <div className="goal-body"><h3>{goal.name}</h3><p>{goal.description}</p><div className="progress-label"><strong>{money(goal.savedUsd)}</strong><span>of {money(goal.targetUsd)}</span></div>{Boolean(goal.demoSavedUsd) && <p>Includes {money(goal.demoSavedUsd ?? 0)} simulated</p>}<div className="progress-track"><div style={{ width: `${progress}%` }} /></div><div className="goal-meta"><Avatars circle={circle} ids={goal.contributors} small /><span>{progress}% there <span>·</span> {goal.due}</span></div><button className="settle-button pitch-button" data-focus-trigger={`pitch:${goal.id}`} onClick={(event) => { pitchTrigger.current = event.currentTarget; setPitchGoal(goal); }}>Pitch in</button></div>
                </article>;
              })}
            </div>
          </section>

          <section className="section bowls-section">
            <div className="section-heading"><div><div className="section-kicker"><span>02</span> A LITTLE GIVE AND TAKE</div><h2>Shared bowls <span>✳</span></h2><p>Keep the little things together.</p></div><span className="section-count">RECENT ACTIVITY</span></div>
            <div className="ledger">
              {circle.splits.map((split) => {
                const payer = circle.members.find((member) => member.id === split.paidBy);
                const payment = circle.settlements.find((entry) => entry.splitId === split.id)?.payment;
                return <div className="ledger-row" key={split.id}><div className="split-emoji">{split.emoji}</div><div className="split-name"><strong>{split.name}</strong><span>{payer?.name} paid · {split.date}</span></div><div className="split-total"><strong>{money(split.totalUsd)}</strong><span>total</span></div><div className="split-share"><strong>{money(split.yourShareUsd)}</strong><span>your share</span></div><div className="ledger-action">{split.status === "unsettled" ? <button className="settle-button" data-focus-trigger={`settle:${split.id}`} onClick={(event) => { settleTrigger.current = event.currentTarget; settleTriggerKey.current = `settle:${split.id}`; setActiveSplit(split); }}>{payment ? "Pending · View check" : <>Settle up <ArrowRight size={15} /></>}</button> : payment ? <button className="settle-button" data-focus-trigger={`settle:${split.id}`} onClick={(event) => { settleTrigger.current = event.currentTarget; settleTriggerKey.current = `settle:${split.id}`; setActiveSplit(split); }}>{payment.status === "DEMO" ? "Demo receipt" : "Receipt"}</button> : <span className="settled"><Check size={14} /> Settled</span>}</div></div>;
              })}
            </div>
          </section>
          <div className="bottom-note"><div><span className="bottom-note-icon"><Leaf size={18} /></span><span><strong>Good things grow when we share.</strong><small>Thanks for being here.</small></span></div><Heart size={20} /></div>
          <footer><span>Made with <Heart size={12} fill="currentColor" /> for your people.</span>{geckoLink}</footer>
        </div>
      </main>
      {activeSplit && activeSettlement && <SettlementModal circle={circle} split={activeSplit} settlement={activeSettlement} onClose={() => { setActiveSplit(null); restoreFocus(settleTrigger.current, settleTriggerKey.current); }} onUpdated={refreshCircles} onManageMember={(id, trigger) => { manageTrigger.current = trigger; setActiveSplit(null); setEditMember(id); setEditing(true); }} />}
      {editing && <CircleEditor circle={circle} memberId={editMember} onClose={() => { setEditing(false); setEditMember(undefined); restoreFocus(manageTrigger.current?.isConnected ? manageTrigger.current : settleTrigger.current, manageTrigger.current?.isConnected ? "manage" : settleTriggerKey.current ?? "manage"); }} onChange={(items) => { acceptServerLoad.current = false; setCircles(items); if (!items.some((item) => item.id === circleId)) { setCircleId(items[0].id); setEditing(false); } }} />}
      {pitchGoal && <PitchIn circle={circle} goal={pitchGoal} onClose={() => { setPitchGoal(null); restoreFocus(pitchTrigger.current, `pitch:${pitchGoal.id}`); }} onCreated={(items, id) => { acceptServerLoad.current = false; setCircles(items); setPitchGoal(null); setActiveSplit(items.find((entry) => entry.id === circleId)?.splits.find((entry) => entry.id === id) ?? null); }} />}
    </div>
  );
}
