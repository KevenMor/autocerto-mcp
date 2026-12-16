/**
 * Login AutoCerto + CapSolver (reCAPTCHA v2 invisible) via proxy residencial.
 *
 * Env:
 *   AUTOCERTO_USER / AUTOCERTO_PASS
 *   CAPSOLVER_API_KEY
 *   AUTOCERTO_PROXY (opcional, recomendado na VPS)
 *   AUTOCERTO_COOKIE_FILE (onde gravar o cookie; default .session-cookie)
 *   AUTOCERTO_DEVICE_FILE (cookie "ac-aparelho" = dispositivo confiável; default .device-cookie
 *                          ao lado do COOKIE_FILE) ou AUTOCERTO_APARELHO (valor direto)
 *
 * O AutoCerto só pede o código de e-mail em "computador ou celular novo", identificado pelo
 * cookie `ac-aparelho`. Ele é gravado depois da 1ª confirmação e reenviado em todo login.
 */
import { writeFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ProxyAgent, fetch as undiciFetch, type RequestInit as UndiciRequestInit } from "undici";

const BASE = process.env.AUTOCERTO_BASE_URL?.trim() || "https://sistema.autocerto.com";
const LOGIN_URL = `${BASE}/auth/Login`;
const AUTH_URL = `${BASE}/Auth/Autenticar`;
const SITE_KEY = process.env.AUTOCERTO_RECAPTCHA_SITEKEY?.trim() || "6LfPI70tAAAAAHobC3DFO41BjqEsoieBdz6KevxE";
const CAP_KEY = process.env.CAPSOLVER_API_KEY?.trim() || "";
const PROXY = (
  process.env.AUTOCERTO_PROXY ||
  process.env.HTTPS_PROXY ||
  process.env.HTTP_PROXY ||
  ""
).trim();
const USER = process.env.AUTOCERTO_USER?.trim() || "";
const PASS = process.env.AUTOCERTO_PASS?.trim() || "";
const COOKIE_FILE =
  process.env.AUTOCERTO_COOKIE_FILE?.trim() ||
  join(dirname(fileURLToPath(import.meta.url)), ".session-cookie");

const DEVICE_FILE =
  process.env.AUTOCERTO_DEVICE_FILE?.trim() || join(dirname(COOKIE_FILE), ".device-cookie");
const DEVICE_COOKIE = "ac-aparelho";
const DEVICE_RE = new RegExp(`(?:^|;\\s*)${DEVICE_COOKIE}=([^;\\s]+)`);

/** Valor do cookie de dispositivo confiável salvo (env > arquivo próprio > cookie de sessão salvo). */
function lerAparelho(): string {
  const env = process.env.AUTOCERTO_APARELHO?.trim();
  if (env) return env;
  for (const f of [DEVICE_FILE, COOKIE_FILE]) {
    try {
      if (!existsSync(f)) continue;
      const m = DEVICE_RE.exec(readFileSync(f, "utf8"));
      if (m) return m[1];
    } catch {
      /* tenta o próximo */
    }
  }
  return "";
}

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36";

function dispatcher() {
  return PROXY ? new ProxyAgent(PROXY) : undefined;
}

async function request(url: string, init: UndiciRequestInit = {}) {
  const d = dispatcher();
  return undiciFetch(url, {
    ...init,
    ...(d ? { dispatcher: d } : {}),
  });
}

async function capsolverCreate(task: Record<string, unknown>): Promise<string> {
  const res = await fetch("https://api.capsolver.com/createTask", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ clientKey: CAP_KEY, task }),
  });
  const data = (await res.json()) as { errorId?: number; errorDescription?: string; taskId?: string };
  if (data.errorId || !data.taskId) {
    throw new Error(`CapSolver createTask: ${data.errorDescription || JSON.stringify(data)}`);
  }
  return data.taskId;
}

async function capsolverPoll(taskId: string): Promise<string> {
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 2500));
    const res = await fetch("https://api.capsolver.com/getTaskResult", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clientKey: CAP_KEY, taskId }),
    });
    const data = (await res.json()) as {
      status?: string;
      errorId?: number;
      errorDescription?: string;
      solution?: { gRecaptchaResponse?: string };
    };
    if (data.status === "ready" && data.solution?.gRecaptchaResponse) {
      return data.solution.gRecaptchaResponse;
    }
    if (data.status === "failed" || (data.errorId && data.errorId !== 0)) {
      throw new Error(`CapSolver: ${data.errorDescription || JSON.stringify(data)}`);
    }
  }
  throw new Error("CapSolver timeout");
}

async function solveRecaptcha(): Promise<string> {
  if (!CAP_KEY) throw new Error("Defina CAPSOLVER_API_KEY");
  const taskId = await capsolverCreate({
    type: "ReCaptchaV2TaskProxyLess",
    websiteURL: LOGIN_URL,
    websiteKey: SITE_KEY,
    isInvisible: true,
  });
  return capsolverPoll(taskId);
}

function mergeCookies(...parts: string[]): string {
  const map = new Map<string, string>();
  for (const part of parts) {
    for (const piece of part.split(";")) {
      const trimmed = piece.trim();
      if (!trimmed || !trimmed.includes("=")) continue;
      // only name=value pairs from Cookie header fragments / Set-Cookie first segment
      const eq = trimmed.indexOf("=");
      const name = trimmed.slice(0, eq).trim();
      const value = trimmed.slice(eq + 1).trim();
      if (!name || /^(Path|Domain|Expires|Max-Age|HttpOnly|Secure|SameSite)$/i.test(name)) continue;
      map.set(name, value);
    }
  }
  return [...map.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

function setCookieToHeader(setCookies: string[]): string {
  return setCookies.map((c) => c.split(";")[0].trim()).filter(Boolean).join("; ");
}

/**
 * O AutoCerto passou a exigir confirmação de e-mail após a senha
 * (RedirectUrl "/Auth/ConfirmarEmail"). Enquanto houver prazo de tolerância,
 * a própria tela oferece "Pular por enquanto"; sem ele o cookie de login
 * ainda não é uma sessão válida (302 -> /auth).
 */
async function pularConfirmacaoEmail(cookie: string): Promise<string> {
  const jar = new Map<string, string>();
  const absorb = (header: string) => {
    for (const piece of header.split(";")) {
      const t = piece.trim();
      const i = t.indexOf("=");
      if (i > 0) jar.set(t.slice(0, i), t.slice(i + 1));
    }
  };
  const header = () => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
  absorb(cookie);

  const page = await request(`${BASE}/Auth/ConfirmarEmail`, {
    headers: { "User-Agent": UA, Cookie: header() },
    redirect: "manual",
  });
  absorb(setCookieToHeader(page.headers.getSetCookie?.() || []));
  const html = await page.text();
  const token = html.match(
    /action="\/Auth\/ConfirmarEmailPular"[\s\S]*?name="__RequestVerificationToken"[^>]*value="([^"]+)"/,
  )?.[1];
  if (!token) {
    throw new Error(
      "AutoCerto exige o código de 6 dígitos enviado por e-mail (prazo para pular esgotado). " +
        "Confirme o e-mail uma vez pelo navegador ou implemente a leitura do código.",
    );
  }

  const skip = await request(`${BASE}/Auth/ConfirmarEmailPular`, {
    method: "POST",
    headers: {
      "User-Agent": UA,
      Accept: "application/json, text/javascript, */*; q=0.01",
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      "X-Requested-With": "XMLHttpRequest",
      Origin: BASE,
      Referer: `${BASE}/Auth/ConfirmarEmail`,
      Cookie: header(),
    },
    body: new URLSearchParams({ __RequestVerificationToken: token }).toString(),
    redirect: "manual",
  });
  absorb(setCookieToHeader(skip.headers.getSetCookie?.() || []));
  const skipText = await skip.text();
  let skipJson: { Success?: boolean; Message?: string } = {};
  try {
    skipJson = JSON.parse(skipText);
  } catch {
    /* tratado abaixo */
  }
  if (!skipJson.Success) {
    throw new Error(`Falha ao pular confirmação de e-mail: ${skipJson.Message || skipText.slice(0, 200)}`);
  }
  return header();
}

/** Passo da senha (+captcha). Devolve o cookie parcial e o RedirectUrl (ex.: /Auth/ConfirmarEmail). */
export async function autenticarParcial(): Promise<{ cookie: string; redirectUrl: string }> {
  if (!USER || !PASS) throw new Error("Defina AUTOCERTO_USER e AUTOCERTO_PASS");

  const page = await request(LOGIN_URL, {
    headers: {
      "User-Agent": UA,
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "pt-BR,pt;q=0.9",
    },
  });
  if (!page.ok) throw new Error(`Login page HTTP ${page.status}`);
  const aparelho = lerAparelho();
  const preCookies = mergeCookies(
    setCookieToHeader(page.headers.getSetCookie?.() || []),
    aparelho ? `${DEVICE_COOKIE}=${aparelho}` : "",
  );
  await page.text();

  const captchaToken = await solveRecaptcha();
  const body = new URLSearchParams({
    captchaGoogle: captchaToken,
    login: USER,
    senha: PASS,
  });

  const auth = await request(AUTH_URL, {
    method: "POST",
    headers: {
      "User-Agent": UA,
      Accept: "application/json, text/javascript, */*; q=0.01",
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      "X-Requested-With": "XMLHttpRequest",
      Origin: BASE,
      Referer: LOGIN_URL,
      Cookie: preCookies,
    },
    body: body.toString(),
  });

  const text = await auth.text();
  let parsed: { Success?: boolean; Message?: string; RedirectUrl?: string | null };
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`Auth respondeu não-JSON: ${text.slice(0, 200)}`);
  }
  if (!parsed.Success) {
    throw new Error(`Login falhou: ${parsed.Message || text.slice(0, 200)}`);
  }

  const authCookies = setCookieToHeader(auth.headers.getSetCookie?.() || []);
  const cookie = mergeCookies(preCookies, authCookies);
  if (!cookie.includes(".AspNet.ApplicationCookie=")) {
    throw new Error("Login OK mas cookie .AspNet.ApplicationCookie ausente");
  }
  return { cookie, redirectUrl: parsed.RedirectUrl || "" };
}

/** HTML da tela de confirmação de e-mail (formulário do código de 6 dígitos). */
export async function paginaConfirmarEmail(cookie: string): Promise<{ status: number; html: string; cookie: string }> {
  const page = await request(`${BASE}/Auth/ConfirmarEmail`, {
    headers: { "User-Agent": UA, Cookie: cookie },
    redirect: "manual",
  });
  const novo = mergeCookies(cookie, setCookieToHeader(page.headers.getSetCookie?.() || []));
  return { status: page.status, html: await page.text(), cookie: novo };
}

/** Sessão só vale se uma página autenticada responde 200 (302 -> /auth = não logado). Grava o cookie. */
export async function validarEGravarSessao(cookie: string): Promise<string> {
  const probe = await request(`${BASE}/Financeiro/Consulta`, {
    headers: { "User-Agent": UA, Cookie: cookie },
    redirect: "manual",
  });
  await probe.text();
  if (probe.status !== 200) {
    throw new Error(
      `Login não gerou sessão válida (/Financeiro/Consulta HTTP ${probe.status} -> ${probe.headers.get("location") || "?"})`,
    );
  }
  mkdirSync(dirname(COOKIE_FILE), { recursive: true });
  writeFileSync(COOKIE_FILE, cookie, { mode: 0o600 });
  const aparelho = DEVICE_RE.exec(cookie)?.[1];
  if (aparelho) writeFileSync(DEVICE_FILE, `${DEVICE_COOKIE}=${aparelho}`, { mode: 0o600 });
  return cookie;
}

export async function loginAutoCerto(): Promise<string> {
  const parcial = await autenticarParcial();
  let cookie = parcial.cookie;
  if (/ConfirmarEmail/i.test(parcial.redirectUrl)) {
    cookie = await pularConfirmacaoEmail(cookie);
  }
  return validarEGravarSessao(cookie);
}

async function main() {
  const cookie = await loginAutoCerto();
  console.log("login_ok cookie_len=", cookie.length, "file=", COOKIE_FILE);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
