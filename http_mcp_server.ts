#!/usr/bin/env node
/**
 * MCP Streamable HTTP — AutoCerto Financeiro (para Grok / EasyPanel)
 *
 * Env:
 *   PORT / MCP_PORT          default 8787
 *   MCP_API_TOKEN            Bearer obrigatório (Authorization: Bearer ...)
 *   AUTOCERTO_COOKIE         cookie da sessão
 *   AUTOCERTO_COOKIE_FILE    caminho do arquivo de cookie
 */
import { randomBytes } from "node:crypto";
import express from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { ensureSession } from "./api_client.js";
import { createAutoCertoMcpServer } from "./tools.js";

const PORT = Number(process.env.PORT || process.env.MCP_PORT || 8787);
const TOKEN = (process.env.MCP_API_TOKEN || "").trim();

if (!TOKEN) {
  console.error("Defina MCP_API_TOKEN (Bearer) antes de subir o servidor.");
  process.exit(1);
}

const app = express();
app.use(express.json({ limit: "50mb" }));

app.get("/health", (_req, res) => {
  res.json({ ok: true, service: "autocerto-financeiro-mcp" });
});

function unauthorized(res: import("express").Response) {
  res.status(401).json({
    jsonrpc: "2.0",
    error: { code: -32001, message: "Unauthorized" },
    id: null,
  });
}

function checkAuth(req: import("express").Request): boolean {
  const header = req.header("authorization") || "";
  const bearer = header.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  const alt = req.header("x-api-token")?.trim();
  return bearer === TOKEN || alt === TOKEN;
}

app.post("/mcp", async (req, res) => {
  if (!checkAuth(req)) return unauthorized(res);

  const server = createAutoCertoMcpServer();
  try {
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
  } catch (error) {
    console.error("MCP error:", error);
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: "2.0",
        error: { code: -32603, message: "Internal server error" },
        id: null,
      });
    }
  }
});

app.get("/mcp", (_req, res) => {
  res.status(405).json({
    jsonrpc: "2.0",
    error: { code: -32000, message: "Method not allowed. Use POST /mcp." },
    id: null,
  });
});

app.delete("/mcp", (_req, res) => {
  res.status(405).json({
    jsonrpc: "2.0",
    error: { code: -32000, message: "Method not allowed." },
    id: null,
  });
});

app.listen(PORT, "0.0.0.0", () => {
  console.error(`autocerto-financeiro MCP HTTP on :${PORT}/mcp`);
  if (!process.env.MCP_API_TOKEN) {
    console.error("token fallback generated hint:", randomBytes(8).toString("hex"));
  }
  void ensureSession()
    .then(() => console.error("autocerto session ready"))
    .catch((e) => console.error("autocerto session warn:", e instanceof Error ? e.message : e));
});
