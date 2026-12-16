# AutoCerto — MCP de estoque (SOMENTE LEITURA) para agentes

Roda na máquina do escritório (IP residencial). Não definir `AUTOCERTO_PROXY` (só serve para quem está fora do Brasil/datacenter).

## Instalar
```
cd financeiro_api
npm install
```
Requer Node 18+ (testado em 20).

## Credenciais
Variáveis de ambiente (nunca em arquivo versionado): `AUTOCERTO_USER`, `AUTOCERTO_PASS`, `CAPSOLVER_API_KEY`.
O login é automático (renova a sessão sozinho; resolve o reCAPTCHA via CapSolver). A sessão fica em `.session-cookie` ao lado do `api_client.ts` (ou `AUTOCERTO_COOKIE_FILE`). Não versionar.

## Registrar o MCP no agente (stdio)
```json
{
  "mcpServers": {
    "autocerto-estoque": {
      "command": "npx",
      "args": ["tsx", "mcp_estoque_readonly.ts"],
      "cwd": "<caminho>/financeiro_api",
      "env": { "AUTOCERTO_USER": "...", "AUTOCERTO_PASS": "...", "CAPSOLVER_API_KEY": "..." }
    }
  }
}
```
Windows: `command` = `npx.cmd` se necessário.

## Tools expostas (12, todas leitura)
- `veiculos_listar_estoque` — status 0 todos / 1 ativos / 3 inativos; filtros busca, placa, anoDe/anoAte, precoDe/precoAte
- `veiculo_detalhe`, `veiculo_fotos`, `veiculo_acessos_site`, `veiculo_historico_alteracoes` (por idVeiculo)
- `veiculos_consulta_placa`, `veiculos_listar_marcas|modelos|anos|versoes|opcoes` (catálogo/FIPE)
- `integrador_resumo`

NÃO expostas de propósito: financeiro (lançar/editar/excluir), devolução, cadastro de veículo/cliente, leads, compra, documentos.
Para ver tudo (uso interno): `npm run mcp` (`mcp_server.ts`) — tem tools que gravam em produção.

## Regras
- Produção: nada de mutação. Cadência baixa (não martelar o AutoCerto; WAF 403 = bloqueio de IP, não renovar sessão).
- Busca de veículo exige ≥ 3 caracteres.
- Em 401/403 de sessão o cliente renova login sozinho (1 tentativa).
