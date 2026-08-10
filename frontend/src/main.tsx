import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { telegram } from "./telegram";
import "./styles.css";

telegram.ready();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
