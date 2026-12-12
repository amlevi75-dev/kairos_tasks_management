import { useState, useEffect } from "react";
import { apiFetch, useBranding, useLang } from "../App";
import Icon from "../components/Icon";
import { tr } from "../i18n";
// SSO is a full-page redirect, so it needs a plain URL, not apiFetch.
const API_BASE = window.location.port === "5173" ? "http://localhost:8000/api" : "/api";
export default function LoginPage({
  onLogin
}) {
  const branding = useBranding();
  const {
    lang,
    changeLang
  } = useLang();
  const [form, setForm] = useState({
    username: "",
    password: ""
  });
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [sso, setSso] = useState({
    enabled: false,
    allow_local: true,
    button_label: ""
  });

  // Only show the SSO button when the server says it is configured.
  useEffect(() => {
    apiFetch("/auth/sso/status").then(setSso).catch(() => {});
  }, []);
  const submit = async () => {
    if (!form.username || !form.password) {
      setError(tr("Enter username and password"));
      return;
    }
    setLoading(true);
    setError("");
    try {
      const data = await apiFetch("/auth/login", {
        method: "POST",
        body: JSON.stringify(form)
      });
      onLogin(data.user);
    } catch (e) {
      setError(e.message || tr("Login failed"));
    } finally {
      setLoading(false);
    }
  };
  return <div className="login">
      <button type="button" onClick={() => changeLang(lang === "he" ? "en" : "he")} className="btn btn-ghost btn-sm login-lang">
        <Icon name="globe" size={14} /> {lang === "he" ? tr("English") : "עברית"}
      </button>

      <section className="login-field">
        <div className="login-field-inner">
          {branding.logo_svg ? <img className="login-logo" src={branding.logo_svg} alt="" /> : <div className="login-logo login-logo-letter" style={{
          background: branding.primary_color
        }}>{branding.logo_letter}</div>}
          <h1 className="login-name">{branding.app_name}</h1>
          <p className="login-tagline">{tr("Task & Project Management")}</p>
        </div>
      </section>

      <main className="login-side">
        <form className="login-form" noValidate onSubmit={e => {
        e.preventDefault();
        submit();
      }}>
          <h2 className="login-title">{tr("Sign in with your company account")}</h2>

          <div className="form-group">
            <label className="form-label" htmlFor="login-username">{tr("Username")}</label>
            <input id="login-username" className="input" autoComplete="username" placeholder="john.doe" value={form.username} aria-invalid={!!error && !form.username} onChange={e => setForm(f => ({
            ...f,
            username: e.target.value
          }))} onKeyDown={e => e.key === "Enter" && (e.preventDefault(), submit())} />
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="login-password">{tr("Password")}</label>
            <input id="login-password" className="input" type="password" autoComplete="current-password" placeholder="••••••••" value={form.password} aria-invalid={!!error && !form.password} onChange={e => setForm(f => ({
            ...f,
            password: e.target.value
          }))} onKeyDown={e => e.key === "Enter" && (e.preventDefault(), submit())} />
          </div>

          {error && <div className="login-error" role="alert">{error}</div>}

          <button type="button" className="btn btn-primary login-submit" onClick={submit} disabled={loading} aria-busy={loading}>
            {loading ? tr("Signing in…") : tr("Sign In")}
          </button>

          {sso.enabled && <>
              <div className="login-or"><span>{tr("or")}</span></div>
              <a href={`${API_BASE}/auth/sso/login`} className="btn btn-ghost login-sso">
                <Icon name="shield" size={15} /> {tr(sso.button_label) || tr("Sign in with company account")}
              </a>
            </>}

          <p className="login-foot">{tr("Authenticated via Active Directory")}</p>
        </form>
      </main>
    </div>;
}
