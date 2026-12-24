import React from "react";
import ReactDOM from "react-dom/client";
import "./index.css";
import App from "./App";
import { applyDocLang } from "./i18n";

// Language/direction follow the saved choice (browser, then the user's
// account) — applied before the first render so there's no flash of the
// wrong layout. See i18n.js for how the choice is read and persisted.
applyDocLang();

// Theme likewise: the saved light/dark choice (or the OS preference) is set
// before the first paint, so the login screen matches it too. Layout.jsx
// owns the toggle once signed in and reads the same key.
try {
  const saved = localStorage.getItem("tm_theme");
  const theme = saved === "light" || saved === "dark" ? saved
    : (window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark");
  document.documentElement.setAttribute("data-theme", theme);
} catch {}

// Windows are modal: only their own buttons (X, Cancel, Save) close them. A click
// on the dimmed area around one is dropped here, before React sees it, so a
// missed click, or a text selection that ends outside, never loses a form.
// This covers every window that uses the .modal-overlay class.
window.addEventListener("click", e => {
  if (e.target instanceof Element && e.target.classList.contains("modal-overlay")) e.stopPropagation();
}, true);

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
