// ブラウザが最初に動かすファイル（index.html から読む）。画面の全体（App.tsx）を #root に描く
import "./index.css";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";

import { App } from "./App";

const root = document.getElementById("root");
if (root === null) throw new Error("index.html に #root がありません");

createRoot(root).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);
