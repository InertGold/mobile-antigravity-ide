import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/plus-jakarta-sans/latin-500.css";
import "@fontsource/plus-jakarta-sans/latin-600.css";
import "@fontsource/plus-jakarta-sans/latin-700.css";
import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/latin-500.css";
import "@fontsource/jetbrains-mono/latin-600.css";
import "./index.css";
import { App } from "./App.tsx";

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Root element not found.");
}

createRoot(rootEl).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
