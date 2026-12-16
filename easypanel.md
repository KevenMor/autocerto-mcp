# Deploy — AutoCerto MCP (VPS / EasyPanel Traefik)

## Atenção — WAF AutoCerto
O IP da VPS (`72.60.49.205`) recebe **403 Access Denied** do WAF do AutoCerto.
Nginx/Traefik **não resolvem**: só mudam a entrada (Grok→MCP). O bloqueio é na **saída** (MCP→AutoCerto).

Solução 24/7 na VPS: proxy residencial BR em `AUTOCERTO_PROXY`, ex.:
`http://user:pass@br.proxy.exemplo:8080` ou `socks5://user:pass@host:1080`

## Runtime VPS (bloqueado pelo WAF do AutoCerto)
- Host: `72.60.49.205`
- Swarm service: `conexoesapp_pplmotorsadm`
- Image: `easypanel/conexoesapp/pplmotorsadm:latest`
- Code: `/opt/pplmotorsadm`
- Port: `8787`
- URL: https://conexoesapp-pplmotorsadm.kgn6uc.easypanel.host

## Env (no service)
```
PORT=8787
MCP_PORT=8787
MCP_API_TOKEN=<token>
AUTOCERTO_COOKIE=<cookie .AspNet.ApplicationCookie>
```

## Grok (Remote MCP)
```json
{
  "type": "mcp",
  "server_url": "https://conexoesapp-pplmotorsadm.kgn6uc.easypanel.host/mcp",
  "server_label": "autocerto-financeiro",
  "authorization": "Bearer <MCP_API_TOKEN>"
}
```

## Update
```bash
cd /opt/pplmotorsadm
docker build -t easypanel/conexoesapp/pplmotorsadm:latest .
docker service update --force --image easypanel/conexoesapp/pplmotorsadm:latest conexoesapp_pplmotorsadm
```
