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

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
