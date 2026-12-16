#!/usr/bin/env node
/** MCP stdio — AutoCerto Financeiro (Cursor local) */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createAutoCertoMcpServer } from "./tools.js";

async function start() {
  const server = createAutoCertoMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("autocerto-financeiro MCP listening on stdio");
}

start().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
