/**
 * Confirmação de e-mail do AutoCerto com código de 6 dígitos (uso operacional, em duas etapas).
 *
 *   tsx auth_codigo_cli.ts iniciar          → faz login (dispara o e-mail), salva estado em AUTOCERTO_CODE_STATE
 *                                             e imprime o formulário do código (sem tokens)
 *   tsx auth_codigo_cli.ts enviar 123456    → envia o código, valida a sessão e grava o cookie
 *
 * Env: as mesmas de auth_login.ts (AUTOCERTO_USER/PASS, CAPSOLVER_API_KEY, AUTOCERTO_PROXY, AUTOCERTO_COOKIE_FILE).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { ProxyAgent, fetch as undiciFetch } from "undici";
import { autenticarParcial, paginaConfirmarEmail, validarEGravarSessao } from "./auth_login.js";

const BASE = process.env.AUTOCERTO_BASE_URL?.trim() || "https://sistema.autocerto.com";
const STATE = process.env.AUTOCERTO_CODE_STATE?.trim() || "/tmp/ac_code_state.json";
const PROXY = (process.env.AUTOCERTO_PROXY || process.env.HTTPS_PROXY || process.env.HTTP_PROXY || "").trim();
const UA_CLI = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36";

function attr(tag: string, name: string): string | undefined {
  return new RegExp(`\\b${name}="([^"]*)"`, "i").exec(tag)?.[1];
}

function resumoFormularios(html: string) {
  return [...html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)].map((f) => ({
    action: attr(f[1], "action"),
    method: attr(f[1], "method"),
    inputs: [...f[2].matchAll(/<input\b([^>]*)>/gi)].map((i) => ({
      name: attr(i[1], "name"),
      type: attr(i[1], "type"),
      id: attr(i[1], "id"),
      maxlength: attr(i[1], "maxlength"),
      value: attr(i[1], "name") === "__RequestVerificationToken" ? "<token>" : attr(i[1], "value"),
    })),
    botoes: [...f[2].matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/gi)].map((b) => b[1].replace(/<[^>]+>/g, "").trim()),
  }));
}

async function iniciar() {
  const p = await autenticarParcial();
  console.log("redirectUrl:", p.redirectUrl);
  const pg = await paginaConfirmarEmail(p.cookie);
  console.log("ConfirmarEmail HTTP", pg.status, "bytes", pg.html.length);
  writeFileSync(STATE, JSON.stringify({ cookie: pg.cookie, html: pg.html, at: Date.now() }), { mode: 0o600 });
  console.log(JSON.stringify(resumoFormularios(pg.html), null, 2));
  const texto = pg.html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  console.log("texto da página:", texto.slice(0, 600));
}

async function enviar(codigo: string) {
  if (!/^\d{6}$/.test(codigo)) throw new Error("O código deve ter 6 dígitos.");
  const st = JSON.parse(readFileSync(STATE, "utf8")) as { cookie: string; html: string };
  // formulário do código = o que NÃO é o de "pular"
  const forms = [...st.html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)].filter(
    (f) => !/ConfirmarEmailPular/i.test(attr(f[1], "action") || ""),
  );
  const f = forms.find((x) => /<input\b/i.test(x[2]));
  if (!f) throw new Error("Não achei o formulário do código na página de confirmação.");
  const action = attr(f[1], "action") || "/Auth/ConfirmarEmail";
  const body = new URLSearchParams();
  let campoCodigo = "";
  for (const i of f[2].matchAll(/<input\b([^>]*)>/gi)) {
    const name = attr(i[1], "name");
    const type = (attr(i[1], "type") || "text").toLowerCase();
    if (!name) continue;
    if (type === "hidden") body.append(name, attr(i[1], "value") || "");
    else if (!campoCodigo && ["text", "tel", "number", "password"].includes(type)) {
      campoCodigo = name;
      body.append(name, codigo);
    }
  }
  if (!campoCodigo) throw new Error("Formulário sem campo de código reconhecível; rode 'iniciar' e confira o resumo.");
  console.log("POST", action, "campos:", [...body.keys()].join(","));
  const r = await undiciFetch(new URL(action, BASE).toString(), {
    method: "POST",
    headers: {
      "User-Agent": UA_CLI,
      Accept: "application/json, text/javascript, */*; q=0.01",
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      "X-Requested-With": "XMLHttpRequest",
      Origin: BASE,
      Referer: `${BASE}/Auth/ConfirmarEmail`,
      Cookie: st.cookie,
    },
    body: body.toString(),
    redirect: "manual",
    ...(PROXY ? { dispatcher: new ProxyAgent(PROXY) } : {}),
  });
  const texto = await r.text();
  console.log("HTTP", r.status, texto.slice(0, 400));
  let cookie = st.cookie;
  const sc = r.headers.getSetCookie?.() || [];
  if (sc.length) {
    const jar = new Map(cookie.split(";").map((c) => c.trim().split(/=(.*)/s).slice(0, 2) as [string, string]));
    for (const c of sc) {
      const [kv] = c.split(";");
      const i = kv.indexOf("=");
      if (i > 0) jar.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim());
    }
    cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
  }
  await validarEGravarSessao(cookie);
  console.log("SESSAO_OK cookie gravado");
}

async function reenviar() {
  const st = JSON.parse(readFileSync(STATE, "utf8")) as { cookie: string; html: string };
  const f = [...st.html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)].find((x) => /ConfirmarEmailReenviar/i.test(attr(x[1], "action") || ""));
  const token = f ? /name="__RequestVerificationToken"[^>]*value="([^"]+)"/.exec(f[2])?.[1] : undefined;
  if (!token) throw new Error("Formulário de reenvio não encontrado; rode 'iniciar'.");
  const r = await undiciFetch(`${BASE}/Auth/ConfirmarEmailReenviar`, {
    method: "POST",
    headers: {
      "User-Agent": UA_CLI,
      Accept: "application/json, text/javascript, */*; q=0.01",
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      "X-Requested-With": "XMLHttpRequest",
      Origin: BASE,
      Referer: `${BASE}/Auth/ConfirmarEmail`,
      Cookie: st.cookie,
    },
    body: new URLSearchParams({ __RequestVerificationToken: token }).toString(),
    redirect: "manual",
    ...(PROXY ? { dispatcher: new ProxyAgent(PROXY) } : {}),
  });
  console.log("reenviar HTTP", r.status, (await r.text()).slice(0, 400));
}

const [cmd, arg] = process.argv.slice(2);
(cmd === "iniciar" ? iniciar() : cmd === "reenviar" ? reenviar() : cmd === "enviar" ? enviar(arg || "") : Promise.reject(new Error("uso: iniciar | reenviar | enviar <código>")))
  .catch((e) => {
    console.error("ERRO:", e instanceof Error ? e.message : e);
    process.exit(1);
  });
