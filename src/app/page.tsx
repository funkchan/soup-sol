"use client";

import { useEffect, useState } from "react";
import {
  ArrowDownLeft, ArrowRight, ArrowUpRight, Check, ChevronDown,
  CookingPot, ExternalLink, Heart, Info, Leaf, LockKeyhole, ShieldCheck, Sparkles,
  UsersRound, Wallet, X,
} from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { tokens, type FxQuote, type TokenSymbol } from "@/lib/coingecko";
import { createSolanaPayUrl } from "@/lib/solana-pay";
import { circles as sampleCircles, type Circle, type Settlement, type Split } from "@/lib/schema";
import { CircleEditor } from "./circle-editor";

const money = (amount: number) => `$${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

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

function SettlementModal({ circle, split, settlement, onClose, onUpdated }: { circle: Circle; split: Split; settlement: Settlement; onClose: () => void; onUpdated: () => Promise<void> }) {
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
  const payer = circle.members.find((member) => member.id === split.paidBy);

  useEffect(() => {
    setOrigin(window.location.origin);
    const handleKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [onClose]);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/settlements/${encodeURIComponent(settlement.id)}`, { signal: controller.signal }).then(async (response) => {
      const data = await response.json() as { settlement?: Settlement; demoAllowed?: boolean; error?: string };
      if (!response.ok || !data.settlement) throw new Error(data.error ?? "Could not load settlement.");
      setStored(data.settlement);
      setDemoAllowed(Boolean(data.demoAllowed));
    }).catch((err: unknown) => { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Could not load settlement."); });
    return () => controller.abort();
  }, [settlement.id]);

  useEffect(() => {
    if (stored.payment) { setLoading(false); return; }
    const controller = new AbortController();
    setLoading(true);
    setQuote(null);
    setError("");
    async function load() {
      try {
        const query = symbol === "CUSTOM" ? `mint=${encodeURIComponent(mint.trim())}` : `token=${symbol}`;
        const response = await fetch(`/api/fx?${query}`, { signal: controller.signal });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not load a live quote.");
        setQuote(data as FxQuote);
      } catch (err) {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Could not load a live quote.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    const timer = window.setTimeout(() => { void load(); }, symbol === "CUSTOM" ? 350 : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [symbol, mint, stored.payment]);

  const decimals = symbol === "CUSTOM" ? quote?.decimals : tokens[symbol].decimals;
  const amount = quote && decimals !== undefined ? (settlement.amountUsd / quote.usd).toFixed(decimals).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "") : null;
  const payment = stored.payment;
  const payUrl = payment?.status === "PENDING" ? createSolanaPayUrl(stored, split.name) : null;
  const actionUrl = origin ? `${origin}/api/actions/settle/${encodeURIComponent(settlement.id)}` : "";

  async function prepare() {
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(`/api/settlements/${encodeURIComponent(settlement.id)}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(symbol === "CUSTOM" ? { mint: mint.trim(), autoShield } : { token: symbol, autoShield }),
      });
      const data = await response.json() as { settlement?: Settlement; demoAllowed?: boolean; error?: string };
      if (!response.ok || !data.settlement) throw new Error(data.error ?? "Could not prepare payment.");
      setStored(data.settlement); setDemoAllowed(Boolean(data.demoAllowed));
      await onUpdated();
    } catch (err) { setError(err instanceof Error ? err.message : "Could not prepare payment."); }
    finally { setBusy(false); }
  }

  async function verify(demo: boolean) {
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(`/api/settlements/${encodeURIComponent(settlement.id)}/verify`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ demo }) });
      const data = await response.json() as { settlement?: Settlement; error?: string };
      if (!response.ok || !data.settlement) throw new Error(data.error ?? "Could not verify payment.");
      setStored(data.settlement);
      if (data.settlement.payment?.status === "PENDING") setNotice("No matching confirmed payment yet.");
      await onUpdated();
    } catch (err) { setError(err instanceof Error ? err.message : "Could not verify payment."); }
    finally { setBusy(false); }
  }

  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <div className="modal-head">
          <div><span className="eyebrow">LET&apos;S SETTLE UP</span><h2 id="modal-title">A little less to owe.</h2></div>
          <button className="icon-button" onClick={onClose} aria-label="Close settlement preview"><X size={20} /></button>
        </div>
        <div className="settle-summary">
          <div className="split-emoji">{split.emoji}</div>
          <div><strong>{split.name}</strong><p>To {payer?.name} · your share</p></div>
          <strong className="settle-amount">{money(split.yourShareUsd)}</strong>
        </div>
        <div className="demo-notice"><Info size={17} /> <span><strong>Check the recipient.</strong> Seeded wallets are examples. Replace and verify them before sending funds.</span></div>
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
          {loading ? "Fetching a fresh quote…" : error ? <span className="error-text">{error}</span> : quote && amount ? <><span>Estimated amount</span><strong>{amount} {quote.symbol}</strong></> : null}
        </div>
        <div className={`guard-box ${quote?.guard === "SAFE" ? "guard-pass" : "guard-warning"}`}>
          <ShieldCheck size={19} />
          <div>
            <strong>Liquidity Guard <span>{loading ? "CHECKING" : quote?.guard ?? "UNAVAILABLE"}</span></strong>
            <p>{quote?.liquidityUsd != null ? `Largest reported pool: ${money(quote.liquidityUsd)}. 24h change: ${quote.change24h == null ? "unavailable" : `${quote.change24h.toFixed(2)}%`}.` : "A live pool check is required before previewing a payment request."} {quote?.guard === "CAUTION" ? "Consider USDC instead." : ""}</p>
          </div>
        </div>
        <label className="shield-note"><LockKeyhole size={15} /><input type="checkbox" checked={autoShield} onChange={(event) => setAutoShield(event.target.checked)} /><span><strong>USDC auto-shield</strong> · Use USDC if the selected token is blocked. No swap is performed.</span></label>
        <button className="settle-button" disabled={busy || loading || !quote || (quote.guard !== "SAFE" && quote.guard !== "CAUTION" && !(quote.guard === "BLOCKED" && autoShield))} onClick={() => void prepare()}>Create payment request</button>
        </>}
        {payment && <>
        <div className="quote-line"><span>Fixed payment amount</span><strong>{payment.amount} {payment.symbol}</strong></div>
        {payment.autoShielded && <div className="guard-box guard-pass">Auto-shielded to USDC</div>}
        <p className="modal-footnote">Quote fixed at ${payment.quoteUsd} per {payment.symbol} on {payment.quotedAt}. Payment requests cannot be edited once created.</p>
        <div className="preview-row">
          <div className="qr-box">{payUrl && <QRCodeSVG value={payUrl} size={180} marginSize={4} title="Solana Pay settlement QR code" />}</div>
          <div>
            <strong>Solana Pay</strong>
            <p>Scan with a Solana Pay wallet. Verify the destination before signing.</p>
            {actionUrl && <a className="preview-link" href={actionUrl} target="_blank" rel="noreferrer">View Blink metadata <ExternalLink size={13} /></a>}
          </div>
        </div>
        {payUrl && <><div className="pay-preview"><span>SOLANA PAY REQUEST</span><code>{payUrl}</code></div><div className="pay-preview"><span>RECIPIENT WALLET</span><code>{stored.recipient}</code></div><div className="editor-actions"><button className="settle-button" onClick={() => { void navigator.clipboard.writeText(payUrl).then(() => setNotice("Payment link copied."), () => setError("Could not copy the payment link.")); }}>Copy payment link</button><button className="settle-button" onClick={() => { void navigator.clipboard.writeText(stored.recipient).then(() => setNotice("Wallet address copied."), () => setError("Could not copy the wallet address.")); }}>Copy wallet</button></div></>}
        {payment.status === "PENDING" ? <div className="editor-actions"><button className="settle-button" disabled={busy} onClick={() => void verify(false)}>Verify on-chain</button>{demoAllowed && <button className="settle-button" disabled={busy} onClick={() => void verify(true)}>Demo Confirm (no payment)</button>}</div> : <p className="modal-footnote"><strong>{payment.status === "DEMO" ? "Demo confirmed — no on-chain payment" : "PAID"}</strong>{payment.signature && <> · <a href={`https://solscan.io/tx/${encodeURIComponent(payment.signature)}`} target="_blank" rel="noreferrer">View on Solscan</a></>}</p>}
        </>}
        {error && <p className="error-text" role="alert">{error}</p>}{notice && <p className="modal-footnote" role="status">{notice}</p>}
      </section>
    </div>
  );
}

export default function Home() {
  const [circles, setCircles] = useState(sampleCircles);
  const [storeError, setStoreError] = useState("");
  const [circleId, setCircleId] = useState(sampleCircles[0].id);
  const [activeSplit, setActiveSplit] = useState<Split | null>(null);
  const [editing, setEditing] = useState(false);
  const circle = circles.find((item) => item.id === circleId) ?? circles[0];
  useEffect(() => {
    const controller = new AbortController();
    async function loadCircles() {
      try {
        const response = await fetch("/api/circles", { signal: controller.signal });
        if (!response.ok) throw new Error("Could not load saved circles.");
        const data = await response.json() as { circles: Circle[] };
        if (!data.circles.length) throw new Error("The saved store has no circles.");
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
    const response = await fetch("/api/circles");
    if (!response.ok) throw new Error("Could not refresh circles.");
    const data = await response.json() as { circles: Circle[] };
    setCircles(data.circles);
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <a className="brand" href="/" aria-label="SOUP home"><span className="brand-icon"><CookingPot size={22} strokeWidth={2.2} /></span><span>soup<span className="brand-dot">.</span></span></a>
        <div className="sidebar-label">YOUR LITTLE CORNER</div>
        <div className="nav-active"><CookingPot size={18} /><span>Overview</span><span className="nav-dot" /></div>
        <div className="sidebar-separator" />
        <div className="sidebar-label circle-label">YOUR CIRCLES <UsersRound size={15} /></div>
        {circles.map((item) => <button key={item.id} className={`circle-nav ${item.id === circleId ? "selected" : ""}`} onClick={() => { setCircleId(item.id); setActiveSplit(null); }}><span className="circle-nav-emoji">{item.emoji}</span><span>{item.name}</span>{item.id === circleId && <span className="circle-indicator" />}</button>)}
        <div className="sidebar-bottom">
          <div className="sidebar-illustration"><span>✳</span><CookingPot size={46} strokeWidth={1.2} /><span>✳</span></div>
          <strong>Better, together.</strong>
          <p>Little contributions make lovely things happen.</p>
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
          <div className="mobile-brand"><CookingPot size={20} /> soup.</div>
          <div className="welcome-row">
            <div><div className="overline"><Sparkles size={14} /> YOUR SHARED SPACE</div><h1>Good things are<br /><em>better shared.</em></h1><p className="intro">A little place for the things you&apos;re making happen, together.</p></div>
            <div className="welcome-art" aria-hidden="true"><span className="art-sparkle one">✳</span><span className="art-sparkle two">✴</span><div className="steam">⌇ &nbsp;⌇ &nbsp;⌇</div><div className="pot"><span>♥</span></div><div className="pot-shadow" /></div>
          </div>

          <div className="circle-bar">
            <div className="circle-title"><div className="circle-icon">{circle.emoji}</div><div><span className="eyebrow">GATHERED AROUND</span><div className="circle-select-wrap"><select aria-label="Switch circle" value={circleId} onChange={(event) => { setCircleId(event.target.value); setActiveSplit(null); }}>{circles.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select><ChevronDown size={17} /></div><p>{circle.description}</p></div></div>
            <div className="circle-people"><Avatars circle={circle} ids={circle.members.map((member) => member.id)} /><span>{circle.members.length} friends<br /><small>in this circle</small></span><button className="settle-button" onClick={() => setEditing(true)}>Manage</button></div>
          </div>

          <div className="overview-grid">
            <div className="overview-item"><div className="overview-icon peach-icon"><CookingPot size={19} /></div><div><span>IN THE POTS</span><strong>{money(saved)}</strong><small>Growing together <ArrowUpRight size={12} /></small></div></div>
            <div className="overview-item"><div className="overview-icon yellow-icon"><Wallet size={19} /></div><div><span>YOUR OPEN BALANCE</span><strong>{money(owed)}</strong><small>Across {circle.splits.filter((split) => split.status === "unsettled").length} shared bowls</small></div></div>
            <div className="overview-item last"><div className="overview-icon sage-icon"><Heart size={19} /></div><div><span>GOOD COMPANY</span><strong>{circle.members.length} friends</strong><small>Making it happen together</small></div></div>
          </div>

          <section className="section pots-section">
            <div className="section-heading"><div><div className="section-kicker"><span>01</span> DREAMING UP SOMETHING GOOD</div><h2>Communal pots <span>✳</span></h2><p>Big dreams start with a little from everyone.</p></div><span className="section-count">{circle.goals.length} ACTIVE POTS</span></div>
            <div className="goals-grid">
              {circle.goals.map((goal) => {
                const progress = Math.min(100, Math.round(goal.savedUsd / goal.targetUsd * 100));
                return <article className="goal-card" key={goal.id}>
                  <div className={`goal-art ${goal.color}`}><span className="goal-doodle doodle-one">✳</span><span className="goal-emoji">{goal.emoji}</span><span className="goal-doodle doodle-two">✦</span><span className="goal-tag">THE GOOD STUFF</span></div>
                  <div className="goal-body"><h3>{goal.name}</h3><p>{goal.description}</p><div className="progress-label"><strong>{money(goal.savedUsd)}</strong><span>of {money(goal.targetUsd)}</span></div><div className="progress-track"><div style={{ width: `${progress}%` }} /></div><div className="goal-meta"><Avatars circle={circle} ids={goal.contributors} small /><span>{progress}% there <span>·</span> {goal.due}</span></div></div>
                </article>;
              })}
            </div>
          </section>

          <section className="section bowls-section">
            <div className="section-heading"><div><div className="section-kicker"><span>02</span> A LITTLE GIVE AND TAKE</div><h2>Shared bowls <span>✳</span></h2><p>Keep track of the little things, without keeping score.</p></div><span className="section-count">RECENT ACTIVITY</span></div>
            <div className="ledger">
              {circle.splits.map((split) => {
                const payer = circle.members.find((member) => member.id === split.paidBy);
                const payment = circle.settlements.find((entry) => entry.splitId === split.id)?.payment;
                return <div className="ledger-row" key={split.id}><div className="split-emoji">{split.emoji}</div><div className="split-name"><strong>{split.name}</strong><span>{payer?.name} paid · {split.date}</span></div><div className="split-total"><strong>{money(split.totalUsd)}</strong><span>total</span></div><div className="split-share"><strong>{money(split.yourShareUsd)}</strong><span>your share</span></div>{split.status === "unsettled" ? <button className="settle-button" onClick={() => setActiveSplit(split)}>Settle up <ArrowRight size={15} /></button> : payment ? <button className="settle-button" onClick={() => setActiveSplit(split)}>{payment.status === "DEMO" ? "Demo receipt" : "Receipt"}</button> : <span className="settled"><Check size={14} /> Settled</span>}</div>;
              })}
            </div>
          </section>
          <div className="bottom-note"><div><span className="bottom-note-icon"><Leaf size={18} /></span><span><strong>Good things grow when we share.</strong><small>Thanks for making this little corner a little warmer.</small></span></div><Heart size={20} /></div>
          <footer><span>Made with <Heart size={12} fill="currentColor" /> for your people.</span><span>Data powered by CoinGecko API <ArrowDownLeft size={12} /></span></footer>
        </div>
      </main>
      {activeSplit && activeSettlement && <SettlementModal circle={circle} split={activeSplit} settlement={activeSettlement} onClose={() => setActiveSplit(null)} onUpdated={refreshCircles} />}
      {editing && <CircleEditor circle={circle} onClose={() => setEditing(false)} onChange={(items) => { setCircles(items); if (!items.some((item) => item.id === circleId)) { setCircleId(items[0].id); setEditing(false); } }} />}
    </div>
  );
}
