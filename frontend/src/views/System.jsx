import { tr, getLang } from "../i18n";
import { useState, useEffect, useRef } from "react";
import { apiFetch, fmtDate } from "../App";
import { SIG } from "../signals";
import { fmtSize } from "../components/campaignShared";

// Administrators only: are the services Kairos depends on working, how much is
// it used, and the AD and mail server settings.

const API = "/admin/system";
const STATE = {
  ok: ["Connected", SIG.green], down: ["Not connected", SIG.red], never: ["No signal yet", SIG.amber],
  unknown: ["Unknown", SIG.slate], off: ["Turned off", SIG.slate], checking: ["Checking…", SIG.slate],
};
const State = ({ is }) => <span className="chip" style={{ "--c": STATE[is][1] }}>{tr(STATE[is][0])}</span>;

function ago(seconds) {
  if (seconds == null) return "";
  if (seconds < 90) return tr("{n} seconds ago", { n: seconds });
  if (seconds < 5400) return tr("{n} minutes ago", { n: Math.round(seconds / 60) });
  if (seconds < 172800) return tr("{n} hours ago", { n: Math.round(seconds / 3600) });
  return tr("{n} days ago", { n: Math.round(seconds / 86400) });
}
const time = v => `${fmtDate(v)} ${new Date(v).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;

export default function System() {
  const [services, setServices] = useState(null);
  const [db, setDb] = useState(null);
  const [reach, setReach] = useState({});
  const [conn, setConn] = useState(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  const [ai, setAi] = useState(null);
  const asked = useRef(false);

  // If the server can't answer these, the usual reason is the database.
  const loadStatus = () => Promise.all([
    apiFetch(`${API}/services`).then(s => { setServices(s); return s; }),
    apiFetch(`${API}/database`).then(d => setDb({ ...d, state: "ok" })),
  ]).then(([s]) => { setError(""); return s; }, e => { setDb(d => ({ ...d, state: "down" })); setError(e.message); });
  const checkWorker = async () => {
    setChecking(true);
    try { setServices(await apiFetch(`${API}/services/check`, { method: "POST" })); setError(""); } catch (e) { setError(e.message); }
    setChecking(false);
  };
  const checkReach = group => {
    setReach(r => ({ ...r, [group]: { state: "checking" } }));
    return apiFetch(group === "ai" ? `${API}/ai/reach` : `${API}/connections/${group}/reach`).catch(e => ({ state: "down", detail: e.message })).then(x => setReach(r => ({ ...r, [group]: x })));
  };
  useEffect(() => {
    loadStatus().then(s => {
      // A silent worker is asked directly, once, so the first answer is a real one.
      if (s && s.worker.state !== "ok" && !asked.current) { asked.current = true; checkWorker(); }
    });
    apiFetch(`${API}/connections`).then(setConn).catch(e => setError(e.message));
    apiFetch(`${API}/ai`).then(setAi).catch(e => setError(e.message));
    checkReach("ad");
    checkReach("mail");
    checkReach("ai");
    const t = setInterval(() => { if (!document.hidden) loadStatus(); }, 30000);
    return () => clearInterval(t);
  }, []);
  const refresh = () => { loadStatus(); checkReach("ad"); checkReach("mail"); checkReach("ai"); checkWorker(); };
  const saved = (group, s) => { setConn(c => ({ ...c, [group]: s })); checkReach(group); };

  const serviceNote = (s, name) => {
    if (!s) return "";
    if (s.state === "never") return tr("Restart this service after updating Kairos, then allow a minute.");
    if (s.state === "unknown") return tr("Can't tell while the scheduler is silent. Use Check now.");
    const seen = [tr("Last signal {when}", { when: ago(s.age) }), s.host].filter(Boolean).join(" · ");
    return s.state === "down" ? `${name === "worker" ? tr("Jobs, automations and scheduled emails are waiting.") : tr("Scheduled templates and overdue rules aren't running.")} ${s.age != null ? seen : ""}` : seen;
  };
  const q = services?.queue;
  const rows = [
    [tr("Scheduler"), services?.scheduler.state, serviceNote(services?.scheduler, "scheduler")],
    [tr("Worker"), checking ? "checking" : services?.worker.state, checking ? tr("Waiting for the worker to answer…")
      : [serviceNote(services?.worker, "worker"), q?.waiting > 0 && tr(q.waiting === 1 ? "1 job waiting, since {when}" : "{n} jobs waiting, the oldest since {when}", { n: q.waiting, when: ago(q.oldest) })].filter(Boolean).join(" ")],
    [tr("Database"), db?.state, db?.host ? <><bdi dir="ltr">{db.host}:{db.port}</bdi>{db.state === "ok" && <> · {tr("answers in {n} ms", { n: db.ms })}</>}</> : ""],
    [tr("Active Directory"), reach.ad?.state, reachNote(reach.ad, conn?.ad.server)],
    [tr("Email"), reach.mail?.state, reachNote(reach.mail, conn?.mail.host && `${conn.mail.host}:${conn.mail.port}`)],
    [tr("AI (Ollama)"), reach.ai?.state, reachNote(reach.ai, ai?.url)],
  ];

  return <div className="dash sys">
    <header className="xd-head"><div><h1 className="dash-title">{tr("System")}</h1></div>
      <button type="button" className="btn btn-ghost" onClick={refresh} disabled={checking}>{checking ? tr("Checking…") : tr("Check now")}</button></header>
    {error && <p className="xd-error" role="alert">{error}</p>}
    <section className="table-card" aria-label={tr("Status")}>
      <table className="xd-table sys-status"><tbody>{rows.map(([name, state, note]) => <tr key={name}>
        <th scope="row">{name}</th><td><State is={state || "checking"} /></td><td className="sys-note">{note}</td></tr>)}</tbody></table>
    </section>
    <Logins />
    {db?.version && <Database db={db} />}
    {conn && <div className="sys-forms">
      <ConnectionForm group="ad" title={tr("Active Directory")} value={conn.ad} onSaved={s => saved("ad", s)} />
      <ConnectionForm group="mail" title={tr("Email")} value={conn.mail} onSaved={s => saved("mail", s)} />
      {ai && <AIForm value={ai} onSaved={s => { setAi(s); checkReach("ai"); }} />}
    </div>}
  </div>;
}

function reachNote(r, address) {
  if (!r || r.state === "checking") return "";
  if (r.state === "off") return tr("Not set up");
  return <><bdi dir="ltr">{address}</bdi>{r.state === "ok" ? <> · {tr("answers in {n} ms", { n: r.ms })}</> : <> · <bdi dir="ltr">{r.detail}</bdi></>}</>;
}

// ── Sign-ins ─────────────────────────────────────────────────────────────────
function Logins() {
  const [by, setBy] = useState("week");
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let stale = false;
    apiFetch(`${API}/logins?by=${by}`).then(d => { if (!stale) { setData(d); setError(""); } }).catch(e => { if (!stale) setError(e.message); });
    return () => { stale = true; };
  }, [by]);
  if (!data) return error ? <p className="xd-error" role="alert">{error}</p> : <span className="skeleton skeleton-card" />;
  const loc = getLang() === "he" ? "he-IL" : "en-GB";
  const label = p => {
    const d = new Date(`${p.start}T12:00:00`);
    if (data.by === "year") return String(d.getFullYear());
    return d.toLocaleDateString(loc, data.by === "month" ? { month: "short", year: "2-digit" } : { day: "numeric", month: "short" });
  };
  const max = Math.max(...data.periods.map(p => p.logins), 1);
  return <section aria-labelledby="sys-logins">
    <div className="dash-panel-head"><h2 id="sys-logins">{tr("Sign-ins")}</h2>
      <div className="seg" role="group" aria-label={tr("Sign-ins")}>{[["week", "Weeks"], ["month", "Months"], ["year", "Years"]].map(([v, l]) => <button key={v} type="button" aria-pressed={by === v} onClick={() => setBy(v)}>{tr(l)}</button>)}</div></div>
    <dl className="ledger sys-ledger">{[["week", "This week"], ["month", "This month"], ["year", "This year"]].map(([k, l]) => <div key={k} className="ledger-cell">
      <dt>{tr(l)}<span className="sys-people">{tr(data.totals[k].people === 1 ? "1 person" : "{n} people", { n: data.totals[k].people })}</span></dt><dd className="num">{data.totals[k].logins.toLocaleString("en-US")}</dd></div>)}</dl>
    <ol className="sys-bars" style={{ "--n": data.periods.length }}>{data.periods.map(p => <li key={p.start} title={`${label(p)}: ${tr("{n} sign-ins", { n: p.logins })}, ${tr("{n} people", { n: p.people })}`}>
      <span className="num sys-bar-n">{p.logins || ""}</span><span className="sys-bar" style={{ height: `${p.logins / max * 100}%` }} /><span className="sys-bar-label">{label(p)}</span></li>)}</ol>
    <p className="camp-quiet">{data.since ? tr("Counted since {date}. Someone who stays signed in for several days counts once.", { date: fmtDate(data.since) }) : tr("Counting starts with the next sign-in.")}</p>
  </section>;
}

// ── Database ─────────────────────────────────────────────────────────────────
function Database({ db }) {
  const facts = [
    ["Server", <bdi dir="ltr">{db.host}:{db.port}</bdi>], ["Database name", db.name], ["User", db.user],
    ["Version", <bdi dir="ltr">PostgreSQL {db.version.split(" ")[0]}</bdi>], ["Size", <bdi dir="ltr">{fmtSize(db.size)}</bdi>], ["Running since", time(db.started_at)],
    ["Encryption", db.encrypted ? tr("Encrypted") : tr("Not encrypted (sslmode: {mode})", { mode: db.sslmode })],
    ["Connections in this Kairos", tr("{n} of {max} in use", { n: db.pool_used, max: db.pool_max })],
    ["Connections on the server", tr("{n} of {max} in use", { n: db.connections, max: db.max_connections })],
  ];
  return <section aria-labelledby="sys-db">
    <div className="dash-panel-head"><h2 id="sys-db">{tr("Database")}</h2></div>
    <dl className="sys-facts">{facts.map(([k, v]) => <div key={k}><dt>{tr(k)}</dt><dd>{v}</dd></div>)}</dl>
    <p className="camp-quiet">{tr("These details come from config.yaml on the server and can only be changed there.")}</p>
  </section>;
}

// ── AD and mail settings ─────────────────────────────────────────────────────
const FIELDS = {
  ad: [["server", "Server", "ldaps://dc01.company.local"], ["domain", "Domain", "company.local"], ["base_dn", "Base DN", "DC=company,DC=local"],
    ["user", "Service account", "svc_kairos@company.local", "Used to find people's names and emails. Read access is enough."]],
  mail: [["host", "Server", "mail.company.local"], ["port", "Port", "25"], ["from_address", "From address", "kairos@company.local"],
    ["user", "Account", "", "Leave empty if the server accepts mail from Kairos without signing in."]],
};
// Online services: what each one calls its user name and key. No `user` means
// the service uses a fixed one, which the server fills in.
const SERVICES = {
  sendgrid: { name: "SendGrid", key: "API key" },
  resend: { name: "Resend", key: "API key" },
  brevo: { name: "Brevo", user: "SMTP login (email address)", key: "SMTP key", note: "Brevo needs an SMTP key here. Its API key doesn't work for this." },
  mailjet: { name: "Mailjet", user: "API key", key: "Secret key" },
  postmark: { name: "Postmark", user: "SMTP token: access key", key: "SMTP token: secret key" },
  gmail: { name: "Gmail / Google Workspace", user: "Email address", key: "App password", note: "Your normal Google password doesn't work. Create an app password in the Google account." },
  other: { name: "Other service", user: "User name or email address", key: "API key or password", server: true },
};
const STEP = { connect: "Connection", signin: "Sign-in", search: "Finding people", send: "Test message" };
const RESULT = {
  "connect.encrypted": "Connected, encrypted", "connect.plain": "Connected, but not encrypted. Passwords cross the network as plain text; use ldaps://.",
  "connect.ok": "Connected", "connect.unreachable": "The server doesn't answer at this address and port", "connect.error": "The connection failed",
  "signin.ok": "The account was accepted", "signin.no_account": "No service account, so Kairos can't look people up", "signin.refused": "The account was refused",
  "signin.bad_password": "Wrong password", "signin.no_user": "This account doesn't exist", "signin.password_expired": "The account's password has expired",
  "signin.disabled": "The account is disabled", "signin.account_expired": "The account has expired", "signin.must_change": "The account must change its password first",
  "signin.locked": "The account is locked", "signin.not_now": "The account isn't allowed to sign in at this hour", "signin.not_here": "The account isn't allowed to sign in from this server",
  "signin.bad_certificate": "The server's certificate isn't valid, so the key was not sent",
  "signin.no_signin": "This server doesn't offer sign-in on this port", "signin.error": "The sign-in failed",
  "search.ok": "People were found", "search.no_base": "The base DN doesn't exist", "search.no_users": "No people were found under the base DN",
  "send.ok": "Accepted for delivery", "send.sender_refused": "The server doesn't allow this From address", "send.recipient_refused": "The server refused the recipient", "send.error": "Sending failed",
};

function ConnectionForm({ group, title, value, onSaved }) {
  const start = () => ({ ...Object.fromEntries(FIELDS[group].map(([k]) => [k, String(value[k] ?? "")])), password: "", ...(group === "ad" ? { enabled: !!value.enabled } : { service: value.service }) });
  const [form, setForm] = useState(start);
  const [sendTo, setSendTo] = useState("");
  const [busy, setBusy] = useState("");
  const [test, setTest] = useState(null);
  const [message, setMessage] = useState(null);
  const [offerForce, setOfferForce] = useState(false);
  useEffect(() => { setForm(start()); }, [value]);
  const set = (k, v) => { setForm(f => ({ ...f, [k]: v })); setOfferForce(false); setMessage(null); };
  const run = async (what, fn) => {
    setBusy(what);
    setMessage(null);
    setTest(null);
    setOfferForce(false);
    try { await fn(); } catch (e) { setMessage({ bad: true, text: e.message }); }
    setBusy("");
  };
  const body = extra => JSON.stringify({ ...form, ...(group === "mail" && { port: Number(form.port) || 25 }), ...extra });
  const onTest = () => run("test", async () => setTest(await apiFetch(`${API}/connections/${group}/test`, { method: "POST", body: body(group === "mail" ? { send_to: sendTo } : {}) })));
  const save = force => {
    if (group === "ad" && !form.enabled && value.enabled && !confirm(tr("With AD turned off, people can't sign in with their AD password. Save?"))) return;
    run("save", async () => {
      const r = await apiFetch(`${API}/connections/${group}`, { method: "PUT", body: body({ force }) });
      if (!r.saved) { setTest(r.test); setOfferForce(true); setMessage({ bad: true, text: tr("Not saved, because the check failed.") }); return; }
      onSaved(r.settings);
      setMessage({ text: tr("Saved. In use everywhere within 15 seconds.") });
    });
  };
  const reset = () => {
    if (!confirm(tr("Forget these settings and use the ones in config.yaml again?"))) return;
    run("reset", async () => { onSaved(await apiFetch(`${API}/connections/${group}`, { method: "DELETE" })); setMessage({ text: tr("Using config.yaml again") }); });
  };
  const id = k => `sys-${group}-${k}`;
  // Moving to another kind of mail server starts with empty connection fields,
  // and going back brings the saved ones again.
  const pickService = service => {
    const back = service === value.service;
    setForm(f => ({ ...f, service, password: "", user: back ? String(value.user ?? "") : "", host: back ? String(value.host ?? "") : "", port: back ? String(value.port) : service === "exchange" ? "25" : "587" }));
    setTest(null);
    setMessage(null);
    setOfferForce(false);
  };
  const online = group === "mail" && form.service !== "exchange" ? SERVICES[form.service] : null;
  const fields = !online ? FIELDS[group] : [
    ...(online.server ? FIELDS.mail.slice(0, 2) : []),
    ...(online.user ? [["user", online.user, ""]] : []),
  ];
  const secret = online ? online.key : "Password";
  const keepsSecret = value.has_password && (group === "ad" || form.service === value.service);
  const field = ([k, label, ph, note]) => <div key={k} className="form-group"><label className="form-label" htmlFor={id(k)}>{tr(label)}</label>
    <input id={id(k)} className="input" dir="ltr" autoComplete="off" spellCheck={false} inputMode={k === "port" ? "numeric" : undefined} style={k === "port" ? { maxWidth: 110 } : undefined} placeholder={ph} value={form[k]} onChange={e => set(k, e.target.value)} />
    {note && <p className="field-note">{tr(note)}</p>}</div>;
  return <form className="side-card sys-form" autoComplete="off" aria-label={title} onSubmit={e => { e.preventDefault(); save(false); }}>
    <h2>{title}</h2>
    <p className="camp-quiet">{value.saved_here ? tr("Changed here by {name} on {date}", { name: value.updated_by, date: fmtDate(value.updated_at) }) : tr("From config.yaml. Saving here takes its place.")}</p>
    {group === "ad" && <label className="check"><input type="checkbox" checked={form.enabled} onChange={e => set("enabled", e.target.checked)} /> {tr("Let people sign in with their AD password")}</label>}
    {value.online_ignored && <p className="field-note" role="note">{tr("The online email service saved here is no longer used, because it is turned off in config.yaml. Saving a server here replaces it.")}</p>}
    {group === "mail" && value.online_allowed !== false && <div className="type-pick sys-kind" role="radiogroup" aria-label={tr("Send mail through")}>
      <label><input type="radio" name="mail-kind" checked={!online} onChange={() => pickService("exchange")} /><span><strong>{tr("Exchange server")}</strong><small>{tr("Your own mail server")}</small></span></label>
      <label><input type="radio" name="mail-kind" checked={!!online} onChange={() => pickService(value.service !== "exchange" ? value.service : "sendgrid")} /><span><strong>{tr("Online email service")}</strong><small>{tr("Needs internet access from the Kairos server")}</small></span></label>
    </div>}
    {online && <div className="form-group"><label className="form-label" htmlFor={id("service")}>{tr("Service")}</label>
      <select id={id("service")} className="select" value={form.service} onChange={e => pickService(e.target.value)}>{Object.entries(SERVICES).map(([k, s]) => <option key={k} value={k}>{tr(s.name)}</option>)}</select>
      {online.note && <p className="field-note">{tr(online.note)}</p>}</div>}
    {fields.map(field)}
    {(online || form.user.trim()) && <div className="form-group"><label className="form-label" htmlFor={id("password")}>{tr(secret)}</label>
      <input id={id("password")} className="input" dir="ltr" type="password" autoComplete="new-password" placeholder={keepsSecret ? tr("Leave empty to keep the current one") : ""} value={form.password} onChange={e => set("password", e.target.value)} /></div>}
    {online && field(["from_address", "From address", "kairos@company.com", "The service must have verified this address or its domain."])}
    {online && <p className="field-note">{tr("Notification emails contain task titles and comments. With an online service they leave your network.")}</p>}
    {group === "mail" && <div className="form-group"><label className="form-label" htmlFor={id("to")}>{tr("Send a test message to (optional)")}</label>
      <input id={id("to")} className="input" dir="ltr" type="email" value={sendTo} onChange={e => setSendTo(e.target.value)} /></div>}
    {test && <ul className="sys-steps">{test.steps.map(s => <li key={s.step}><span className={s.ok ? "is-good" : "is-late"}>{s.ok ? "✓" : "✕"}</span>
      <div><strong>{tr(STEP[s.step])}</strong>: {tr(RESULT[`${s.step}.${s.code}`] || s.code)}{s.detail && <div className="side-path" dir="ltr">{s.detail}</div>}</div></li>)}</ul>}
    {message && <p className={message.bad ? "xd-error" : "is-good"} role="status">{message.text}</p>}
    <div className="sys-actions">
      <button className="btn btn-primary" disabled={!!busy}>{busy === "save" ? tr("Checking…") : tr("Save")}</button>
      <button type="button" className="btn btn-ghost" onClick={onTest} disabled={!!busy}>{busy === "test" ? tr("Checking…") : tr("Test")}</button>
      {offerForce && <button type="button" className="link-btn" onClick={() => save(true)}>{tr("Save anyway")}</button>}
      {value.saved_here && <button type="button" className="link-btn" onClick={reset} disabled={!!busy}>{tr("Back to config.yaml")}</button>}
    </div>
  </form>;
}

// ── AI settings ──────────────────────────────────────────────────────────────
const AI_STEP = { connect: "Connection", model: "Model", answer: "Test answer" };
const AI_RESULT = { "connect.ok": "Connected", "connect.unreachable": "The server doesn't answer at this address", "model.ok": "The model is on the server",
  "model.missing": "This model isn't on the server", "answer.error": "No usable answer" };

function AIForm({ value, onSaved }) {
  const start = () => ({ enabled: value.enabled, url: value.url, model: value.model, context: String(value.context), timeout: String(value.timeout) });
  const [form, setForm] = useState(start);
  const [models, setModels] = useState(null);
  const [busy, setBusy] = useState("");
  const [test, setTest] = useState(null);
  const [message, setMessage] = useState(null);
  const [offerForce, setOfferForce] = useState(false);
  useEffect(() => { setForm(start()); }, [value]);
  const set = (k, v) => { setForm(f => ({ ...f, [k]: v })); setOfferForce(false); setMessage(null); };
  const send = (path, method, extra) => apiFetch(`${API}/ai${path}`, { method, body: JSON.stringify({ ...form, context: Number(form.context) || 8192, timeout: Number(form.timeout) || 90, ...extra }) });
  const run = async (what, fn) => {
    setBusy(what);
    setMessage(null);
    setTest(null);
    setOfferForce(false);
    try { await fn(); } catch (e) { setMessage({ bad: true, text: e.message }); }
    setBusy("");
  };
  const loadModels = () => run("models", async () => {
    const names = await send("/models", "POST");
    setModels(names);
    if (!names.length) setMessage({ bad: true, text: tr("There are no models on this server yet.") });
    else if (!names.includes(form.model)) setForm(f => ({ ...f, model: names[0] }));
  });
  const save = force => run("save", async () => {
    const r = await send("", "PUT", { force });
    if (!r.saved) { setTest(r.test); setOfferForce(true); setMessage({ bad: true, text: tr("Not saved, because the check failed.") }); return; }
    onSaved(r.settings);
    setMessage({ text: tr("Saved. In use everywhere within 15 seconds.") });
  });
  const reset = () => {
    if (!confirm(tr("Forget these settings and use the ones in config.yaml again?"))) return;
    run("reset", async () => { onSaved(await apiFetch(`${API}/ai`, { method: "DELETE" })); setMessage({ text: tr("Using config.yaml again") }); });
  };
  const u = value.usage;
  const number = (k, label, note) => <div className="form-group"><label className="form-label" htmlFor={`sys-ai-${k}`}>{tr(label)}</label>
    <input id={`sys-ai-${k}`} className="input" dir="ltr" inputMode="numeric" style={{ maxWidth: 110 }} value={form[k]} onChange={e => set(k, e.target.value.replace(/\D/g, ""))} /><p className="field-note">{tr(note)}</p></div>;
  return <form className="side-card sys-form" autoComplete="off" aria-label={tr("AI (Ollama)")} onSubmit={e => { e.preventDefault(); save(false); }}>
    <h2>{tr("AI (Ollama)")}</h2>
    <p className="camp-quiet">{value.saved_here ? tr("Changed here by {name} on {date}", { name: value.updated_by, date: fmtDate(value.updated_at) }) : tr("From config.yaml. Saving here takes its place.")}</p>
    <label className="check"><input type="checkbox" checked={form.enabled} onChange={e => set("enabled", e.target.checked)} /> {tr("Offer AI help: task summaries, and tasks from pasted text")}</label>
    <div className="form-group"><label className="form-label" htmlFor="sys-ai-url">{tr("Server")}</label>
      <input id="sys-ai-url" className="input" dir="ltr" spellCheck={false} placeholder="http://ollama-server:11434" value={form.url} onChange={e => { set("url", e.target.value); setModels(null); }} /></div>
    <div className="form-group"><label className="form-label" htmlFor="sys-ai-model">{tr("Model")}</label>
      <div className="ai-model">{models?.length ? <select id="sys-ai-model" className="select" dir="ltr" value={form.model} onChange={e => set("model", e.target.value)}>{models.map(m => <option key={m}>{m}</option>)}</select>
        : <input id="sys-ai-model" className="input" dir="ltr" spellCheck={false} placeholder="qwen3:14b" value={form.model} onChange={e => set("model", e.target.value)} />}
        <button type="button" className="btn btn-ghost" onClick={loadModels} disabled={!!busy || !form.url.trim()}>{busy === "models" ? tr("Checking…") : tr("Show models")}</button></div></div>
    {number("context", "Context size (tokens)", "More allows longer texts, and needs more video memory. If other systems use the same model, use their size too, so Ollama doesn't reload it each time.")}
    {number("timeout", "Longest wait (seconds)", "The first answer after a quiet period is slower, because Ollama loads the model.")}
    {u && u.summaries + u.texts + u.failed > 0 && <p className="camp-quiet">{tr("Last 30 days: {summaries} summaries, {texts} texts, {created} of {proposed} proposed tasks created, {failed} failed. A typical answer took {seconds} seconds.", { ...u, seconds: u.seconds ?? 0 })}</p>}
    {test && <ul className="sys-steps">{test.steps.map(s => <li key={s.step}><span className={s.ok ? "is-good" : "is-late"}>{s.ok ? "✓" : "✕"}</span>
      <div><strong>{tr(AI_STEP[s.step])}</strong>: {s.seconds != null ? tr("{n} seconds. Is this good Hebrew?", { n: s.seconds }) : tr(AI_RESULT[`${s.step}.${s.code}`] || s.code)}{s.detail && <div className={s.step === "answer" ? undefined : "side-path"} dir="auto">{tr(s.detail)}</div>}</div></li>)}</ul>}
    {message && <p className={message.bad ? "xd-error" : "is-good"} role="status">{message.text}</p>}
    <div className="sys-actions">
      <button className="btn btn-primary" disabled={!!busy}>{busy === "save" ? tr("Checking…") : tr("Save")}</button>
      <button type="button" className="btn btn-ghost" onClick={() => run("test", async () => setTest(await send("/test", "POST")))} disabled={!!busy}>{busy === "test" ? tr("Checking…") : tr("Test")}</button>
      {offerForce && <button type="button" className="link-btn" onClick={() => save(true)}>{tr("Save anyway")}</button>}
      {value.saved_here && <button type="button" className="link-btn" onClick={reset} disabled={!!busy}>{tr("Back to config.yaml")}</button>}
    </div>
  </form>;
}
