FROM node:20-slim
WORKDIR /app

# httpcloak (Go) valida TLS com as CAs do sistema; node:slim não as traz
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY api_client.ts auth_login.ts auth_codigo_cli.ts devolucao_client.ts compra_client.ts cliente_client.ts admin_client.ts leads_client.ts readonly_probe.ts tools.ts mcp_server.ts http_mcp_server.ts tsconfig.json ./
# todos os módulos AutoCerto num único MCP: tools.ts importa api/devolucao/compra/admin/leads

ENV NODE_ENV=production
ENV PORT=8787
ENV MCP_PORT=8787
EXPOSE 8787

CMD ["npx", "tsx", "http_mcp_server.ts"]
