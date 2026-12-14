/// <reference types="vitest/config" />
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// 開発用のサーバー（npm run dev）でも、/api/ を中継して同じオリジンにする。
// 中継先は docker compose の nginx（8080番）。API は PC に公開していない（SC3-41）ので、nginx を通して API へ届く。
// 届く先はコンテナの API なので、backend/ を直したら docker compose up -d --build api で作り直す。
// 文字で書いた中継先には、Vite が Host をその住所に書き換えて送る（changeOrigin）ので、nginx の Host 名の確かめも通る。
// docker compose の画面では nginx が同じ役をする（frontend/nginx.conf）。中継する範囲は nginx の location /api/ と
// そろえる（"/api" だと /api-keys のような画面の URL まで API へ送ってしまう）
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: { "/api/": "http://127.0.0.1:8080" },
  },
  test: {
    environment: "jsdom",
    restoreMocks: true,
    // vi.stubGlobal で差し替えた fetch を、テストごとに元に戻す
    unstubGlobals: true,
    setupFiles: ["./src/test-setup.ts"],
  },
});
