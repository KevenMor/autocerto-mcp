/**
 * Sonda SOMENTE-LEITURA do AutoCerto (produção).
 *
 * Garantias impostas em código:
 *  - só método GET, com UMA exceção estreita: POST em exatamente dois caminhos de
 *    PESQUISA (POST_READ_WHITELIST). Qualquer outro método/caminho lança erro antes
 *    de tocar a rede;
 *  - caminhos com verbos de escrita/ação/saída são recusados (assertReadOnly);
 *  - NÃO segue redirects (redirecionamento para login vira erro explícito);
 *  - o cookie nunca é impresso.
 *
 * Sessão (REGRA OBRIGATÓRIA DO PROJETO: login automático vale para TODAS as tools):
 *  - a sonda nunca autentica por conta própria. Quando a sessão expira (redirect para login ou
 *    401/403 que não seja WAF), ela delega a renewSession() de api_client.ts — o ÚNICO ponto de
 *    login do projeto (auth_login.ts, fora desta guarda) — e repete a requisição UMA vez;
 *  - renovação é single-flight (chamadas paralelas compartilham um único login);
 *  - bloqueio do WAF Akamai NÃO dispara renovação (relogar não resolve bloqueio de IP).
 *
 * Uso (da máquina local, nunca da VPS — o WAF bloqueia IP de datacenter):
 *   npx tsx readonly_probe.ts /home/IndexLeads [--save /tmp/ac_probe]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ProxyAgent, fetch as undiciFetch } from "undici";
import { canAutoLogin, ensureSession, missingAutoLoginVars, renewSession, resolveCookie, resolveProxyUrl } from "./api_client.ts";

const BASE_URL = process.env.AUTOCERTO_BASE_URL?.trim() || "https://sistema.autocerto.com";

/** Verbos de escrita/ação/saída de sessão. Casa em qualquer ponto do caminho (case-insensitive). */
export const DENY_PATH =
  /(Salvar|Excluir|Exclusao|Cancelar|Inativar|Alterar|Ativar|Pausar|Importar|Upload|Enviar|Finalizar|Transferir|Reabrir|Reparcelamento|MarcarComo|Clonar|Devolver|Devolucao|Autenticar|Login|Logoff|Logout|Sair|RealizarVenda|ConfirmarDevolucao|Delete|Remove|Remover|Criar|Gravar|Atualizar|Publicar|Sincronizar|Vender|Baixar|Estornar)/i;

/**
 * GETs de leitura aparente que podem ter efeito colateral (marcar lead como lido,
 * gerar exportação). Recusados mesmo sendo GET, a pedido do dono do sistema.
 */
export const DENY_SIDE_EFFECT_GET = /^\/Lead\/(Aberto|Conversa|Detalhes|ConsultaExportar|ConsultaIds)\b/i;

export class ReadOnlyViolation extends Error {}

/**
 * POSTs que são PESQUISAS (só leem). O sistema usa POST porque o filtro vai no corpo.
 * Lista fechada: comparação exata do caminho (sem query), nada de prefixo/regex.
 */
export const POST_READ_WHITELIST: ReadonlySet<string> = new Set(["/Cliente/Pesquisar", "/LogSistema/Consultar"]);

export function assertReadOnly(method: string, path: string): void {
  const m = method.toUpperCase();
  if (!path.startsWith("/")) {
    throw new ReadOnlyViolation(`Bloqueado: caminho deve ser relativo ao host (recebido: ${path.slice(0, 60)}).`);
  }
  const bare = path.split("?")[0];
  if (m !== "GET" && !(m === "POST" && POST_READ_WHITELIST.has(bare))) {
    throw new ReadOnlyViolation(`Bloqueado: ${method} ${bare} não é permitido (somente GET e as pesquisas POST da lista fechada).`);
  }
  if (DENY_SIDE_EFFECT_GET.test(bare)) {
    throw new ReadOnlyViolation(`Bloqueado: ${bare} pode marcar lead como lido/exportar; não é chamado sem autorização explícita.`);
  }
  const hit = bare.match(DENY_PATH);
  if (hit) {
    throw new ReadOnlyViolation(`Bloqueado: caminho contém verbo de escrita/ação "${hit[1]}" (${bare}).`);
  }
}

export interface ProbeResponse {
  status: number;
  contentType: string;
  body: string;
}

const proxyUrl = resolveProxyUrl();
const dispatcher = proxyUrl ? new ProxyAgent(proxyUrl) : undefined;

const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36";

export interface ProbeOptions {
  ajax?: boolean;
  /** Corpo urlencoded; só aceito nos POSTs da lista fechada. */
  form?: URLSearchParams;
}

/** GET somente-leitura. */
export function probeGet(path: string, opts: { ajax?: boolean } = {}): Promise<ProbeResponse> {
  return probeRequest("GET", path, opts);
}

/** Resultado de UMA tentativa: resposta válida ou sinal de sessão expirada (não é erro de WAF). */
type Attempt = { expired: false; response: ProbeResponse } | { expired: true; reason: string };

async function sendOnce(method: "GET" | "POST", path: string, opts: ProbeOptions, cookie: string): Promise<Attempt> {
  const isPost = method === "POST";
  const res = await undiciFetch(`${BASE_URL}${path}`, {
    method,
    redirect: "manual",
    headers: {
      Accept: opts.ajax || isPost ? "application/json, text/javascript, */*; q=0.01" : "text/html,application/xhtml+xml,*/*;q=0.8",
      "Accept-Language": "pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7",
      Cookie: cookie,
      "User-Agent": USER_AGENT,
      ...(opts.ajax || isPost ? { "X-Requested-With": "XMLHttpRequest" } : {}),
      ...(isPost ? { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" } : {}),
    },
    ...(isPost ? { body: (opts.form ?? new URLSearchParams()).toString() } : {}),
    ...(dispatcher ? { dispatcher } : {}),
  });

  const body = await res.text();
  if (res.status >= 300 && res.status < 400) {
    const loc = res.headers.get("location") ?? "";
    if (/\/auth\b|login|Autenticar|Account/i.test(loc)) {
      return { expired: true, reason: `redirect para login (HTTP ${res.status})` };
    }
    return { expired: false, response: { status: res.status, contentType: `redirect:${loc.split("?")[0]}`, body: "" } };
  }
  if (res.status === 401 || res.status === 403) {
    if (/Access Denied|Reference\s*#|Akamai|Permission to access/i.test(body)) {
      throw new Error("WAF Akamai bloqueou o IP. Rode da máquina local ou defina AUTOCERTO_PROXY.");
    }
    return { expired: true, reason: `sessão inválida (HTTP ${res.status})` };
  }
  return { expired: false, response: { status: res.status, contentType: res.headers.get("content-type") ?? "", body } };
}

/**
 * Requisição somente-leitura (GET, ou POST de pesquisa da lista fechada).
 * Sessão ausente/expirada → login automático (renewSession) e UMA repetição; só então lança.
 */
export async function probeRequest(method: "GET" | "POST", path: string, opts: ProbeOptions = {}): Promise<ProbeResponse> {
  assertReadOnly(method, path);
  if (method === "GET" && opts.form) throw new ReadOnlyViolation("Bloqueado: GET não aceita corpo.");
  await ensureSession();
  let cookie = resolveCookie();
  if (!cookie) throw new Error("Sem cookie de sessão AutoCerto (AUTOCERTO_COOKIE / .session-cookie) e login automático indisponível.");

  const first = await sendOnce(method, path, opts, cookie);
  if (!first.expired) return first.response;

  if (!canAutoLogin()) {
    throw new Error(
      `Sessão AutoCerto expirada (${first.reason}) e o login automático não está configurado (faltam: ${missingAutoLoginVars().join(", ")}).`,
    );
  }
  cookie = await renewSession(cookie);
  const second = await sendOnce(method, path, opts, cookie);
  if (second.expired) throw new Error(`Sessão AutoCerto continua inválida após o login automático (${second.reason}).`);
  return second.response;
}

export interface ExtractedRefs {
  scripts: string[];
  forms: { action: string; method: string }[];
  ajaxUrls: string[];
  links: string[];
}

/** Extrai referências de rede de um HTML/JS (URLs de script, forms, $.ajax/fetch/getJSON, hrefs internos). */
export function extractRefs(html: string): ExtractedRefs {
  const uniq = (a: string[]) => [...new Set(a)].sort();
  const scripts = uniq([...html.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)].map((m) => m[1]));
  const forms = [...html.matchAll(/<form\b([^>]*)>/gi)].map((m) => ({
    action: /action=["']([^"']*)["']/i.exec(m[1])?.[1] ?? "",
    method: (/method=["']([^"']*)["']/i.exec(m[1])?.[1] ?? "GET").toUpperCase(),
  }));
  const ajaxUrls = uniq([
    ...[...html.matchAll(/\b(?:url|href|action)\s*[:=]\s*["'](\/[A-Za-z][^"']{2,160})["']/g)].map((m) => m[1]),
    ...[...html.matchAll(/\$\.(?:get|getJSON|post|ajax)\(\s*["'](\/[^"']+)["']/g)].map((m) => m[1]),
    ...[...html.matchAll(/fetch\(\s*["'](\/[^"']+)["']/g)].map((m) => m[1]),
    ...[...html.matchAll(/["'](\/(?:Veiculo|Cliente|Lead|Leads|Home|home|Administrativo|Integracao|Relatorio|Documento)\/[A-Za-z0-9_\/.-]+)["']/g)].map((m) => m[1]),
  ]);
  const links = uniq([...html.matchAll(/<a\b[^>]*href=["'](\/[^"'#]+)["']/gi)].map((m) => m[1]));
  return { scripts, forms, ajaxUrls, links };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const path = args[0];
  if (!path) {
    console.error("Uso: npx tsx readonly_probe.ts <caminho> [--save <dir>] [--ajax]");
    process.exit(2);
  }
  const saveIdx = args.indexOf("--save");
  const saveDir = saveIdx >= 0 ? args[saveIdx + 1] : undefined;

  const r = await probeGet(path, { ajax: args.includes("--ajax") });
  console.log(`GET ${path.split("?")[0]} -> HTTP ${r.status} ${r.contentType} (${r.body.length} bytes)`);

  if (saveDir) {
    mkdirSync(saveDir, { recursive: true });
    const name = path.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "") || "root";
    writeFileSync(join(saveDir, `${name}.txt`), r.body);
    console.log(`salvo em ${join(saveDir, `${name}.txt`)}`);
  }
  if (/html/i.test(r.contentType)) {
    const refs = extractRefs(r.body);
    console.log(JSON.stringify({ ...refs, links: refs.links.slice(0, 80) }, null, 2));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  });
}
