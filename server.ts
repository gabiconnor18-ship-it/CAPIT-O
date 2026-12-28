/**
 * Entrada local/tradicional do servidor (dev com Vite + Docker).
 *
 * A API em si vive em `backend/app.ts` (sem listen) e é exportada aqui e
 * em `api/index.ts` (Vercel serverless). Este arquivo só sobe o HTTP
 * quando executado diretamente:
 *  - `npm run dev`        -> tsx server.ts (Vite em middleware mode)
 *  - `npm start`/Docker   -> node dist/server.cjs (serve dist/ estático)
 * Importar este módulo (testes/serverless) NÃO abre porta.
 */
import express from "express";
import path from "path";
import { fileURLToPath } from "url";
import app from "./backend/app.js";

export default app;

const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;

async function startServer() {
  if (process.env.NODE_ENV !== "production") {
    // Import dinâmico: o Vite não entra no caminho da função serverless
    // nem é carregado em produção/Docker.
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      if (req.path.startsWith("/api/")) {
        return res.status(404).json({ error: "Rota não encontrada." });
      }
      return res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(
      `[Full-Stack Server] Rodando com sucesso em http://localhost:${PORT}`
    );
  });
}

/**
 * True só quando este arquivo é o processo principal. Funciona nos três
 * formatos: tsx/ESM (import.meta.url), bundle CJS do esbuild/Docker
 * (__filename; import.meta vira objeto vazio) e nunca na Vercel.
 */
function isDirectRun(): boolean {
  if (process.env.VERCEL) return false;
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    const entryPath = path.resolve(entry);
    const metaUrl = (import.meta as { url?: string } | undefined)?.url;
    if (metaUrl) return entryPath === fileURLToPath(metaUrl);
    return (
      typeof __filename !== "undefined" &&
      entryPath === path.resolve(__filename)
    );
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  startServer().catch((error) => {
    console.error("Falha ao iniciar o servidor:", error);
    process.exit(1);
  });
}
