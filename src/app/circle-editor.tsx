"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { apiError, friendlyError } from "@/lib/client-errors";
import type { Circle, Goal, Member, Split } from "@/lib/schema";

type Kind = "circle" | "members" | "goals" | "splits";
type Item = Circle | Member | Goal | Split;
type Field = { key: string; label: string; type?: string; options?: { value: string; label: string }[] };

export function CircleEditor({ circle, onChange, onClose, memberId }: { circle: Circle; onChange: (circles: Circle[]) => void; onClose: () => void; memberId?: string }) {
  const [kind, setKind] = useState<Kind>(memberId ? "members" : "circle");
  const [selected, setSelected] = useState(memberId ?? circle.id);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const errorMessage = useRef<HTMLParagraphElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => { if (error) errorMessage.current?.focus(); }, [error]);
  useEffect(() => { setConfirmDelete(false); }, [kind, selected]);
  const entries: Item[] = kind === "circle" ? [circle] : circle[kind];
  const current = entries.find((item) => item.id === selected);
  const people = circle.members.map((person) => ({ value: person.id, label: person.name }));
  const fields: Record<Kind, Field[]> = {
    circle: [{ key: "name", label: "Name" }, { key: "description", label: "Description" }, { key: "emoji", label: "Emoji" }],
    members: [{ key: "name", label: "Name" }, { key: "initials", label: "Initials" }, { key: "color", label: "Color" }, { key: "wallet", label: "Solana wallet" }],
    goals: [{ key: "name", label: "Name" }, { key: "description", label: "Description" }, { key: "targetUsd", label: "Target USD", type: "number" }, { key: "emoji", label: "Emoji" }, { key: "color", label: "Color", options: ["peach", "yellow", "sage"].map((value) => ({ value, label: value })) }, { key: "due", label: "Due" }],
    splits: [{ key: "name", label: "Name" }, { key: "emoji", label: "Emoji" }, { key: "paidBy", label: "Paid by", options: people }, { key: "date", label: "Date" }, { key: "totalUsd", label: "Total USD", type: "number" }, { key: "yourShareUsd", label: "Your share USD", type: "number" }],
  };
  const defaults: Record<string, string | number> = { emoji: "🍲", color: kind === "members" ? "#d7a07d" : "peach", savedUsd: 0, targetUsd: 100, totalUsd: 1, yourShareUsd: 1, date: new Date().toLocaleDateString(), status: "unsettled", paidBy: people[0]?.value ?? "" };
  const values = current ? Object.fromEntries(Object.entries(current)) : defaults;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const body: Record<string, unknown> = {};
    for (const field of fields[kind]) body[field.key] = field.type === "number" ? Number(form.get(field.key)) : form.get(field.key);
    if (kind === "goals") body.contributors = form.getAll("contributors");
    if (kind === "circle" && !current) {
      body.member = { name: form.get("memberName"), initials: form.get("memberInitials"), color: "#d7a07d", wallet: form.get("memberWallet") };
    }
    await mutate(current ? "PATCH" : "POST", body);
  }

  async function mutate(method: "POST" | "PATCH" | "DELETE", body?: unknown) {
    setBusy(true);
    setError("");
    const base = kind === "circle" ? "/api/circles" : `/api/circles/${encodeURIComponent(circle.id)}/${kind}`;
    const url = current ? `${base}/${encodeURIComponent(current.id)}` : base;
    try {
      const response = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) });
      const data = await response.json().catch(() => null) as { circles?: Circle[]; error?: string } | null;
      if (!response.ok || !data?.circles) throw new Error(apiError(response, data?.error, "Could not save changes."));
      onChange(data.circles);
      if (kind === "circle" && !current) onClose();
      else if (method === "DELETE") { setKind("circle"); setSelected(circle.id); }
      else if (!current) setSelected(data.circles.find((entry) => entry.id === circle.id)?.[kind as "members" | "goals" | "splits"].at(-1)?.id ?? "");
    } catch (err) {
      setError(friendlyError(err, "Could not save changes."));
    } finally { setBusy(false); }
  }

  return <dialog ref={dialog} className="modal native-modal" aria-labelledby="editor-title" onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); onClose(); } }} onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <div className="modal-head"><h2 id="editor-title">Manage your circle</h2><button className="icon-button" onClick={onClose} aria-label="Close editor">×</button></div>
    <label className="editor-label">What to manage<select value={kind} onChange={(event) => { const next = event.target.value as Kind; setKind(next); setSelected(next === "circle" ? circle.id : ""); setError(""); }}>
      <option value="circle">Circles</option><option value="members">Members</option><option value="goals">Pots</option><option value="splits">Splits</option>
    </select></label>
    <label className="editor-label">Choose an item<select value={selected} onChange={(event) => setSelected(event.target.value)}><option value="">Create new</option>{entries.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}</select></label>
    <form key={`${kind}-${selected}`} onSubmit={(event) => void save(event)}>
      {fields[kind].map((field) => <label className="editor-label" key={field.key}>{field.label}{field.options ? <select name={field.key} defaultValue={String(values[field.key] ?? "")} required>{field.options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select> : <input name={field.key} type={field.type ?? "text"} step={field.type === "number" ? "any" : undefined} defaultValue={String(values[field.key] ?? "")} required={field.key !== "description" && field.key !== "due"} />}</label>)}
      {kind === "goals" && <fieldset className="editor-label"><legend>Contributors</legend>{people.map((person) => <label key={person.value}><input type="checkbox" name="contributors" value={person.value} defaultChecked={current ? (current as Goal).contributors.includes(person.value) : false} /> {person.label} </label>)}</fieldset>}
      {kind === "circle" && !current && <><label className="editor-label">First member name<input name="memberName" required /></label><label className="editor-label">Initials<input name="memberInitials" required /></label><label className="editor-label">First member Solana wallet<input name="memberWallet" required /></label></>}
      {error && <p ref={errorMessage} className="error-text" role="alert" tabIndex={-1}>{error}</p>}
      <div className="editor-actions"><button className="settle-button" disabled={busy} type="submit">{current ? "Save changes" : "Create"}</button>{current && !confirmDelete && <button className="settle-button" disabled={busy} type="button" onClick={() => setConfirmDelete(true)}>Delete</button>}</div>
      {confirmDelete && <div role="alert"><p>Delete this item?</p><div className="editor-actions"><button type="button" className="settle-button" disabled={busy} onClick={() => { setConfirmDelete(false); void mutate("DELETE"); }}>Yes, delete</button><button type="button" className="settle-button" onClick={() => setConfirmDelete(false)}>Cancel</button></div></div>}
    </form>
  </dialog>;
}
