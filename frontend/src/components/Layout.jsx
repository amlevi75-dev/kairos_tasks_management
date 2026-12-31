import { useState, useEffect, useRef } from "react";
import { useAuth, apiFetch, useBranding, fmtDateTime, useLang, PROJECTS_CHANGED } from "../App";
import { tr, trVal } from "../i18n";
import Icon from "./Icon";
import { SIG } from "../signals";

// Theme: the user's explicit choice wins; until they make one, follow the
// operating system's light/dark preference.
function getStoredTheme() {
  try {
    const saved = localStorage.getItem("tm_theme");
    if (saved === "dark" || saved === "light") return saved;
  } catch {}
  try { return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark"; }
  catch { return "dark"; }
}
function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
}
function saveTheme(theme) {
  try { localStorage.setItem("tm_theme", theme); } catch {}
}

export default function Layout({ children, navigate, currentPage, currentParams }) {
  const { user, setUser } = useAuth();
  const branding          = useBranding();
  const { lang, changeLang } = useLang();

  const [projects, setProjects]           = useState([]);
  const [notifications, setNotifications] = useState([]);
  const [showPortfolio, setShowPortfolio] = useState(false);
  const [showNotif, setShowNotif]         = useState(false);
  // Open by default on wide screens; under 60rem the sidebar overlays the
  // page, so it starts closed there.
  const [sidebarOpen, setSidebarOpen]     = useState(() => {
    try { return !window.matchMedia("(max-width: 60rem)").matches; } catch { return true; }
  });
  const [theme, setTheme]                 = useState(getStoredTheme);

  useEffect(() => { applyTheme(theme); }, [theme]);

  useEffect(() => {
    const loadProjects = () => {
      apiFetch("/projects").then(setProjects).catch(() => {});
      apiFetch("/portfolio/access").then(a => setShowPortfolio(a.allowed)).catch(() => {});
    };
    loadProjects();
    apiFetch("/users/notifications").then(setNotifications).catch(() => {});
    window.addEventListener(PROJECTS_CHANGED, loadProjects);
    return () => window.removeEventListener(PROJECTS_CHANGED, loadProjects);
  }, []);

  const unread  = notifications.filter(n => !n.read).length;
  const isAdmin = !!user?.is_admin;
  const isDark  = theme === "dark";
  // Automations is also open to anyone who owns at least one project (not
  // just system admins) — scoped server-side to just their own project(s);
  // System Users and Integrations stay strictly admin-only.
  const isProjectOwnerAnywhere = projects.some(p => p.role === "owner");
  const showAutomationsLink = isAdmin || isProjectOwnerAnywhere;

  const logout = async () => {
    await apiFetch("/auth/logout", { method:"POST" });
    setUser(null);
  };

  const markAllRead = async () => {
    await apiFetch("/users/notifications/read", { method:"POST" });
    setNotifications(n => n.map(x => ({ ...x, read:1 })));
  };

  const openNotification = async (notif) => {
    // Mark single notification as read
    if (!notif.read) {
      apiFetch(`/users/notifications/${notif.id}/read`, { method:"POST" }).catch(() => {});
      setNotifications(prev => prev.map(n => n.id === notif.id ? { ...n, read:1 } : n));
    }
    // Navigate to the task's project if we have the info
    if (notif.project_id) {
      navigate({ name:"project", params:{ projectId: notif.project_id } });
    }
    setShowNotif(false);
  };

  const toggleTheme = () => setTheme(t => {
    const next = t === "dark" ? "light" : "dark";
    saveTheme(next);
    return next;
  });

  // Direction comes from <html dir> (set in main.jsx); no local override here.
  return (
    <div className={`shell${sidebarOpen ? " is-open" : ""}`}>

      {/* ── Sidebar ── */}
      <aside id="app-sidebar" className="sidebar" aria-hidden={!sidebarOpen}>
        {/* Logo — from branding */}
        <div className="sidebar-brand">
          {branding.logo_svg ? (
            <img className="sidebar-logo" src={branding.logo_svg} alt={branding.app_name} />
          ) : (
            <div className="sidebar-logo sidebar-logo-letter" style={{ background:branding.primary_color }}>{branding.logo_letter}</div>
          )}
          <div className="sidebar-brand-text">
            <div className="sidebar-app">{branding.app_name}</div>
            <div className="sidebar-user">{user?.display_name}</div>
          </div>
        </div>

        {/* Nav */}
        <nav aria-label="Main" className="sidebar-nav">
          <NavItem label={tr("Dashboard")} icon="dashboard"
            active={currentPage==="dashboard"}
            onClick={()=>navigate({name:"dashboard",params:{}})} />
          <NavItem label={tr("My Tasks")} icon="list-check"
            active={currentPage==="mytasks"}
            onClick={()=>navigate({name:"mytasks",params:{}})} />
          {isProjectOwnerAnywhere && <NavItem label={tr("Cross-project")} icon="chart"
            active={currentPage==="cross-dashboard"}
            onClick={()=>navigate({name:"cross-dashboard",params:{}})} />}
          {showPortfolio && <NavItem label={tr("Portfolio")} icon="board"
            active={currentPage==="portfolio"}
            onClick={()=>navigate({name:"portfolio",params:{}})} />}

          {(isAdmin || showAutomationsLink) && <>
            <SectionLabel>{tr("Administration")}</SectionLabel>
            {isAdmin && <NavItem label={tr("System Users")} icon="users"
              active={currentPage==="admin-users"}
              onClick={()=>navigate({name:"admin-users",params:{}})} />}
            {showAutomationsLink && <NavItem label={tr("Automations")} icon="settings"
              active={currentPage==="automations"}
              onClick={()=>navigate({name:"automations",params:{}})} />}
            {isAdmin && <NavItem label={tr("Integrations")} icon="link"
              active={currentPage==="integrations"}
              onClick={()=>navigate({name:"integrations",params:{}})} />}
            {isAdmin && <NavItem label={tr("Campaign settings")} icon="clipboard"
              active={currentPage==="campaign-settings"}
              onClick={()=>navigate({name:"campaign-settings",params:{}})} />}
            {isAdmin && <NavItem label={tr("System")} icon="shield"
              active={currentPage==="system"}
              onClick={()=>navigate({name:"system",params:{}})} />}
          </>}

          <SectionLabel>{tr("Projects")}</SectionLabel>
          {projects.filter(p => !p.archived).map(p => {
            const pid             = p.id;
            const isActiveProject = currentPage==="project"          && Number(currentParams?.projectId)===pid;
            const isMembersPage   = currentPage==="project-users"    && Number(currentParams?.projectId)===pid;
            const isAnalyticsPage = currentPage==="project-analytics" && Number(currentParams?.projectId)===pid;
            const isExpanded      = isActiveProject || isMembersPage || isAnalyticsPage;
            return (
              <div key={pid}>
                <NavItem label={p.name} dot={p.color}
                  active={isActiveProject}
                  onClick={()=>navigate({name:"project",params:{projectId:pid}})} />
                {isExpanded && (
                  <>
                    {p.role !== "light_member" && <NavItem label={tr("Members")} icon="user" indent
                      active={isMembersPage}
                      onClick={()=>navigate({name:"project-users",params:{projectId:pid}})} />}
                    <NavItem label={tr("Analytics")} icon="chart" indent
                      active={isAnalyticsPage}
                      onClick={()=>navigate({name:"project-analytics",params:{projectId:pid}})} />
                  </>
                )}
              </div>
            );
          })}
          {projects.length===0 && (
            <div className="sidebar-empty">{tr("No projects yet")}</div>
          )}
        </nav>

        {/* Footer */}
        <div className="sidebar-foot">
          <FooterBtn icon="globe" label={lang==="he" ? "English" : "עברית"} onClick={()=>changeLang(lang==="he"?"en":"he")} />
          <FooterBtn icon={isDark?"sun":"moon"} label={isDark?tr("Light mode"):tr("Dark mode")} onClick={toggleTheme} />
          <FooterBtn icon="logout" label={tr("Sign Out")} onClick={logout} />
        </div>
      </aside>
      {sidebarOpen && <div className="shell-scrim" aria-hidden="true" onClick={()=>setSidebarOpen(false)} />}

      {/* ── Main ── */}
      <div className="shell-main">
        {/* Topbar */}
        <header className="topbar">
          <button className="icon-btn" onClick={()=>setSidebarOpen(o=>!o)}
            aria-label={sidebarOpen ? tr("Hide sidebar") : tr("Show sidebar")} aria-expanded={sidebarOpen} aria-controls="app-sidebar">
            <Icon name="list" size={18} />
          </button>
          <div className="topbar-spacer" />

          {/* Notification bell */}
          <div className="topbar-notif">
            <button className="icon-btn"
              aria-label={unread>0 ? tr("Notifications, {n} unread", { n: unread }) : tr("Notifications")}
              aria-expanded={showNotif} aria-haspopup="true"
              onClick={()=>{ setShowNotif(v=>!v); }}>
              <Icon name="bell" size={18} />
              {unread>0 && <span aria-hidden="true" className="badge-count num">{unread}</span>}
            </button>
            {showNotif && (
              <NotifPanel
                notifications={notifications}
                onOpen={openNotification}
                onMarkAllRead={markAllRead}
                onClose={()=>setShowNotif(false)}
              />
            )}
          </div>

          <div className="topbar-user">
            <span className="avatar" aria-hidden="true">{(user?.display_name || "?")[0].toUpperCase()}</span>
            <span>{user?.display_name}</span>
            {isAdmin && <span className="chip" style={{ "--c": SIG.amber }}>{tr("Admin")}</span>}
          </div>
        </header>

        <main className="shell-content">
          {children}
        </main>
      </div>
    </div>
  );
}

// ── Sub-components ────────────────────────────────────────────────────────────

function SectionLabel({ children }) {
  return (
    <div className="sidebar-section">{children}</div>
  );
}

function NavItem({ label, icon, dot, active, onClick, indent }) {
  return (
    <button type="button" onClick={onClick} aria-current={active ? "page" : undefined}
      className={`nav-item${indent ? " is-indent" : ""}${active ? " is-active" : ""}`}>
      {dot
        ? <span aria-hidden="true" className="nav-dot" style={{ background:dot }} />
        : <Icon name={icon} size={indent ? 14 : 16} />
      }
      <span className="nav-label">{label}</span>
    </button>
  );
}

function FooterBtn({ icon, label, onClick }) {
  return (
    <button type="button" onClick={onClick} className="footer-btn">
      <Icon name={icon} />
      {label}
    </button>
  );
}

function NotifPanel({ notifications, onOpen, onMarkAllRead, onClose }) {
  const unread = notifications.filter(n => !n.read).length;
  const panelRef = useRef(null);

  // Close on outside click or Escape
  useEffect(() => {
    const handler = (e) => { if (panelRef.current && !panelRef.current.contains(e.target)) onClose(); };
    const onKey   = (e) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("mousedown", handler);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", handler); document.removeEventListener("keydown", onKey); };
  }, []);

  return (
    <div ref={panelRef} role="region" aria-label={tr("Notifications")} className="notif">
      <div className="notif-head">
        <span className="notif-title">
          {tr("Notifications")} {unread>0 && <span className="chip num" style={{ "--c":"var(--sig-red)" }}>{unread}</span>}
        </span>
        {unread>0 && (
          <button onClick={onMarkAllRead} className="link-btn">{tr("Mark all read")}</button>
        )}
      </div>

      {notifications.length===0 && (
        <div className="notif-empty">
          <Icon name="check-circle" size={22} style={{ color:"var(--sig-green)" }} />
          {tr("All caught up")}
        </div>
      )}

      {notifications.map(n => {
        const isClickable = !!n.project_id;
        const Row = isClickable ? "button" : "div";
        return (
          <Row key={n.id}
            type={isClickable ? "button" : undefined}
            onClick={isClickable ? () => onOpen(n) : undefined}
            className={`notif-row${isClickable ? " pick-row" : ""}${n.read ? "" : " is-unread"}`}
          >
            {!n.read && <span className="sr-only">{tr("Unread: ")}</span>}
            <div className="notif-body">
              <div className="notif-msg">{n.message}</div>
              <div className="notif-meta">
                <span className="num">{fmtDateTime(n.created_at)}</span>
                {isClickable && !n.read && (
                  <span className="notif-open">{tr("Open")}</span>
                )}
              </div>
            </div>
          </Row>
        );
      })}
    </div>
  );
}
