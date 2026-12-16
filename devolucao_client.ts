import { Session } from "httpcloak";
import { canAutoLogin, ensureSession, missingAutoLoginVars, renewSession, resolveCookie, resolveProxyUrl } from "./api_client.js";

export const BASE_URL = "https://sistema.autocerto.com";
export const DEFAULT_VEICULO_ID = 5756596;
export const SALVAR_VENDA_URL = `${BASE_URL}/Administrativo/SalvarVendaNovo?Length=14`;
export const CANCELAR_DEVOLUCAO_URL = `${BASE_URL}/Administrativo/CancelarDevolucao`;

const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36";

export type Envelope<T = unknown> = {
  RedirectUrl: string | null;
  Success: boolean;
  Message: string;
  Modal: boolean;
  Obj: T | null;
  ValueResult: number;
  TextResult: string | null;
};

export type ConfirmarDevolucaoResult = Pick<
  Envelope,
  "Success" | "Message" | "ValueResult" | "TextResult"
>;

export type DevolucaoFormValues = Record<string, string>;

export type DevolucaoOverrides = {
  idVeiculo?: number;
  dataTransacao?: string;
  dataEntradaSaida?: string;
  observacao?: string;
  observacaoInterna?: string;
  lancamentoDevolucao?: 1 | 2 | 3;
  dataDevolucao?: string;
  renavan?: string;
  quilometragem?: string;
};

export type RequestOptions = {
  headers?: Record<string, string>;
  body?: string;
  accept?: string;
};

function cookieToMap(cookie: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const piece of cookie.split(";")) {
    const trimmed = piece.trim();
    const eq = trimmed.indexOf("=");
    if (eq > 0) map.set(trimmed.slice(0, eq), trimmed.slice(eq + 1));
  }
  return map;
}

function mapToCookie(map: Map<string, string>): string {
  return [...map.entries()].map(([name, value]) => `${name}=${value}`).join("; ");
}

// Selects sem opção escolhida (Vendedor, Midia, ClienteRevenda.Codigo, FormaPagamentoTransferencia,
// ClienteRevendaCRV.Codigo, Categoria/FormaPagamentoTransferenciaPropriedade, Procurador.Codigo) NÃO
// são enviados pelo navegador (jQuery serialize ignora select vazio); enviar "" gera HTTP 500.
export function buildDevolucaoForm(overrides: DevolucaoOverrides = {}): DevolucaoFormValues {
  const id = overrides.idVeiculo ?? DEFAULT_VEICULO_ID;
  const form: DevolucaoFormValues = {
    Codigo: "0",
    TransacaoComissao: "0",
    TransacaoTransferenciaPropriedade: "0",
    "Veiculo.Codigo": String(id),
    "Veiculo.Vendido": "False",
    "Veiculo.Status": "4",
    veiculoDescricao: "",
    ValorComissao: "0,00",
    "Veiculo.Renavan": overrides.renavan ?? "",
    // vazios = preenchidos por preencherFormulario com o relógio do servidor AutoCerto (BRT)
    DataTransacao: overrides.dataTransacao ?? "",
    DataEntradaSaida: overrides.dataEntradaSaida ?? "",
    Kilometragem: overrides.quilometragem ?? "",
    ClienteRevenda_Email: "",
    ClienteRevenda_RG: "",
    ClienteRevenda_Telefone1: "",
    ClienteRevenda_Telefone2: "",
    ClienteRevenda_Endereco: "",
    ValorTabela: "0,00",
    ValorDesconto: "0,00",
    ValorTransacao: "0,00",
    ValorTransferencia: "0,00",
    ObservacaoCRV: "",
    EnviarTransferenciaPropriedadeFinanceiro: "false",
    DataVencimentoTransferenciaPropriedade: "",
    Observacao: overrides.observacao ?? "",
    rbnLancamentoDevolucao: String(overrides.lancamentoDevolucao ?? 1),
    dataDevolucao: overrides.dataDevolucao ?? "",
    ObservacaoInterna: overrides.observacaoInterna ?? "",
  };
  return form;
}

export function formatMoneyBR(raw: string): string {
  const n = Number(raw.replace(/\./g, "").replace(",", "."));
  if (!Number.isFinite(n)) return raw;
  return n.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function serializeForm(values: DevolucaoFormValues): string {
  return new URLSearchParams(Object.entries(values)).toString();
}

export class AutoCertoDevolucaoClient {
  private readonly session: Session;
  private cookie: string;

  constructor(cookie?: string) {
    const resolved = cookie ?? resolveCookie();
    // Sem cookie mas com login automático configurado: a sessão é obtida na 1ª requisição.
    if (!resolved && !canAutoLogin()) {
      throw new Error(
        `Cookie AutoCerto não configurado e login automático indisponível (faltam: ${missingAutoLoginVars().join(", ")}). ` +
          "Defina essas variáveis, AUTOCERTO_COOKIE, AUTOCERTO_COOKIE_FILE ou crie .session-cookie",
      );
    }
    this.cookie = resolved;
    const proxy = resolveProxyUrl();
    this.session = new Session({
      preset: "chrome-latest",
      timeout: 30,
      ...(proxy ? { proxy } : {}),
    });
  }

  close(): void {
    this.session.close();
  }

  setCookie(cookie: string): void {
    this.cookie = cookie;
  }

  getCookie(): string {
    return this.cookie;
  }

  private makeHeaders(extra: Record<string, string> = {}): Record<string, string> {
    return {
      Cookie: this.cookie,
      "User-Agent": USER_AGENT,
      "Accept-Language": "pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7",
      "Accept-Encoding": "gzip, deflate, br",
      Referer: `${BASE_URL}/Veiculo/Detalhes/${DEFAULT_VEICULO_ID}`,
      "X-Requested-With": "XMLHttpRequest",
      ...extra,
    };
  }

  private async renewCookie(): Promise<void> {
    const response = await this.session.get(
      `${BASE_URL}/Veiculo/Detalhes/${DEFAULT_VEICULO_ID}`,
      this.makeHeaders({ "X-Requested-With": "XMLHttpRequest", Accept: "text/html" }),
    );
    const setCookies =
      typeof (response as { getHeaders?: (name: string) => string[] }).getHeaders === "function"
        ? (response as unknown as { getHeaders: (name: string) => string[] }).getHeaders("Set-Cookie")
        : [];
    if (setCookies.length === 0) return;
    const jar = cookieToMap(this.cookie);
    for (const entry of setCookies) {
      const pair = entry.split(";")[0].trim();
      const eq = pair.indexOf("=");
      if (eq > 0) jar.set(pair.slice(0, eq), pair.slice(eq + 1));
    }
    this.cookie = mapToCookie(jar);
  }

  /**
   * REGRA OBRIGATÓRIA DO PROJETO: sessão expirada → login automático (renewSession, single-flight)
   * e UMA repetição. Sem as variáveis de login, cai no renovo legado por Set-Cookie.
   */
  private async renewSessionCookie(): Promise<void> {
    if (canAutoLogin()) {
      this.cookie = await renewSession(this.cookie);
      return;
    }
    await this.renewCookie();
  }

  private async request(
    method: "GET" | "POST",
    url: string,
    options: RequestOptions = {},
    allowRetry = true,
  ): Promise<{ status: number; text: string }> {
    if (!this.cookie) {
      await ensureSession();
      this.cookie = resolveCookie();
    }
    const headers = this.makeHeaders({
      Accept: options.accept ?? "*/*",
      ...(method === "POST"
        ? { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" }
        : {}),
      ...options.headers,
    });
    const response = await this.session.request(method, url, {
      headers,
      ...(options.body !== undefined ? { body: options.body } : {}),
    });
    const status = response.statusCode ?? 0;
    if ((status === 401 || status === 403) && allowRetry) {
      await this.renewSessionCookie();
      return this.request(method, url, options, false);
    }
    if ((status === 401 || status === 403) && !canAutoLogin()) {
      throw new Error(
        `${method} ${url} falhou com HTTP ${status}: sessão expirada e login automático não configurado (faltam: ${missingAutoLoginVars().join(", ")}).`,
      );
    }
    if (status >= 400) {
      throw new Error(`${method} ${url} falhou com HTTP ${status}: ${response.text?.slice(0, 300)}`);
    }
    return { status, text: response.text ?? "" };
  }

  private async getJson<T>(url: string): Promise<T> {
    const response = await this.request("GET", url, {
      accept: "application/json, text/javascript, */*; q=0.01",
    });
    return JSON.parse(response.text) as T;
  }

  async obterFormularioInformacoesSaida(idVeiculo: number = DEFAULT_VEICULO_ID): Promise<string> {
    const response = await this.request("GET", `${BASE_URL}/Administrativo/RealizarVenda/${idVeiculo}`);
    return response.text;
  }

  /** Preenche o formulário com os valores reais da tela (Renavam, km, valores) quando não informados. */
  async preencherFormulario(form: DevolucaoFormValues, idVeiculo: number): Promise<DevolucaoFormValues> {
    const html = await this.obterFormularioInformacoesSaida(idVeiculo);
    const page: Record<string, string> = {};
    for (const m of html.matchAll(/<input\b[^>]*>/gi)) {
      const tag = m[0];
      const name = tag.match(/\bname="([^"]*)"/i)?.[1];
      const value = tag.match(/\bvalue="([^"]*)"/i)?.[1] ?? "";
      if (name && /type="text"/i.test(tag)) page[name] = value;
    }
    // Descrição e datas vêm da página (o relógio do container é UTC e geraria data/hora futura)
    const pageDate = (page["DataEntradaSaida"] ?? "").slice(0, 16);
    const out0 = { ...form };
    if (!out0.veiculoDescricao && page["veiculoDescricao"]) out0.veiculoDescricao = page["veiculoDescricao"];
    if (!out0.DataEntradaSaida && pageDate) out0.DataEntradaSaida = pageDate;
    if (!out0.DataTransacao && pageDate) out0.DataTransacao = pageDate.slice(0, 10);
    const keys = ["Veiculo.Renavan", "Kilometragem", "ValorTabela", "ValorTransacao", "ValorDesconto", "ValorComissao"];
    const out = out0;
    for (const k of keys) {
      const cur = out[k];
      if ((cur === undefined || cur === "" || cur === "0,00") && page[k]) out[k] = page[k];
    }
    // O navegador envia valores mascarados (maskMoney): 125.000,00 / 0,00
    for (const k of ["ValorTabela", "ValorTransacao", "ValorDesconto", "ValorComissao"]) {
      if (out[k]) out[k] = formatMoneyBR(out[k]);
    }
    return out;
  }

  async confirmarDevolucao(idVeiculo: number = DEFAULT_VEICULO_ID): Promise<ConfirmarDevolucaoResult> {
    return this.getJson<ConfirmarDevolucaoResult>(
      `${BASE_URL}/Administrativo/ConfirmarDevolucaoVeiculo/${idVeiculo}`,
    );
  }

  async obterResumoFinanceiro(idVeiculo: number = DEFAULT_VEICULO_ID): Promise<string> {
    const response = await this.request("GET", `${BASE_URL}/Veiculo/GetResumoFinanceiro?idVeiculo=${idVeiculo}`, {
      accept: "text/html, */*; q=0.01",
    });
    return response.text;
  }

  async devolverVeiculo(values: DevolucaoFormValues): Promise<Envelope> {
    const idRef = values["Veiculo.Codigo"] || String(DEFAULT_VEICULO_ID);
    const response = await this.request("POST", SALVAR_VENDA_URL, {
      headers: { Referer: `${BASE_URL}/Veiculo/Detalhes/${idRef}` },
      body: serializeForm(values),
      accept: "application/json, text/javascript, */*; q=0.01",
    });
    try {
      return JSON.parse(response.text) as Envelope;
    } catch {
      return {
        RedirectUrl: null,
        Success: false,
        Message: `Resposta não-JSON: ${response.text.slice(0, 300)}`,
        Modal: false,
        Obj: null,
        ValueResult: 0,
        TextResult: null,
      };
    }
  }

  async cancelarDevolucao(idVeiculo: number = DEFAULT_VEICULO_ID): Promise<Envelope> {
    const response = await this.request("POST", CANCELAR_DEVOLUCAO_URL, {
      body: new URLSearchParams({ id: String(idVeiculo) }).toString(),
      accept: "application/json, text/javascript, */*; q=0.01",
    });
    return JSON.parse(response.text) as Envelope;
  }
}
