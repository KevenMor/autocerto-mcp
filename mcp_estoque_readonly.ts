#!/usr/bin/env node
/**
 * MCP stdio SOMENTE LEITURA do AutoCerto — consulta de estoque/veículos para agentes.
 * Registra apenas as tools da allowlist abaixo (nenhuma grava, lança, exclui ou devolve).
 * Rode na máquina do escritório (IP residencial). Credenciais só por variáveis de ambiente.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

const ALLOW = new Set([
  "veiculos_listar_estoque",
  "veiculo_detalhe",
  "veiculo_fotos",
  "veiculo_acessos_site",
  "veiculo_historico_alteracoes",
  "veiculos_consulta_placa",
  "veiculos_listar_marcas",
  "veiculos_listar_modelos",
  "veiculos_listar_anos",
  "veiculos_listar_versoes",
  "veiculos_listar_opcoes",
  "integrador_resumo",
]);

// Filtra ANTES de criar o servidor: tudo que não está na allowlist é ignorado.
const proto = McpServer.prototype as unknown as { tool: (...a: unknown[]) => unknown };
const original = proto.tool;
proto.tool = function (this: unknown, ...args: unknown[]) {
  if (typeof args[0] === "string" && !ALLOW.has(args[0])) return undefined;
  return original.apply(this, args);
};

const { createAutoCertoMcpServer } = await import("./tools.js");
const server = createAutoCertoMcpServer();
await server.connect(new StdioServerTransport());
console.error(`autocerto-estoque (somente leitura) no stdio — ${ALLOW.size} tools permitidas`);
