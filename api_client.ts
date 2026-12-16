import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  ProxyAgent,
  fetch as undiciFetch,
  FormData as UndiciFormData,
  type RequestInit as UndiciRequestInit,
} from "undici";

const BASE_URL = process.env.AUTOCERTO_BASE_URL?.trim() || "https://sistema.autocerto.com";

/** Proxy de saída (residencial/BR). Nginx na VPS não ajuda — o WAF bloqueia o IP de origem. */
const PROXY_URL = (
  process.env.AUTOCERTO_PROXY ||
  process.env.HTTPS_PROXY ||
  process.env.HTTP_PROXY ||
  ""
).trim();
const proxyDispatcher = PROXY_URL ? new ProxyAgent(PROXY_URL) : undefined;

function readCookieFile(path: string): string {
  if (!existsSync(path)) return "";
  return readFileSync(path, "utf8").trim();
}

function cookieCandidates(): string[] {
  const dir = dirname(fileURLToPath(import.meta.url));
  return [
    process.env.AUTOCERTO_COOKIE_FILE?.trim() || "",
    join(dir, ".session-cookie"),
    join(homedir(), "Documents", "avante7", "scripts", "autocerto_financeiro_api", ".session-cookie"),
  ].filter(Boolean);
}

function loadCookie(required = true): string {
  const fromEnv = process.env.AUTOCERTO_COOKIE?.trim();
  if (fromEnv) return fromEnv;

  for (const path of cookieCandidates()) {
    const fromFile = readCookieFile(path);
    if (fromFile) return fromFile;
  }

  if (!required) return "";
  if (process.env.AUTOCERTO_USER && process.env.AUTOCERTO_PASS && process.env.CAPSOLVER_API_KEY) {
    return "";
  }
  throw new Error(
    "Defina AUTOCERTO_COOKIE / .session-cookie, ou AUTOCERTO_USER+AUTOCERTO_PASS+CAPSOLVER_API_KEY",
  );
}

let sessionCookie = loadCookie(false);

/** Cookie atual (env, AUTOCERTO_COOKIE_FILE ou .session-cookie). Reavalia a cada chamada. */
export function resolveCookie(): string {
  return sessionCookie || loadCookie(false);
}

/** Proxy de saída configurado (AUTOCERTO_PROXY / HTTPS_PROXY / HTTP_PROXY), ou "". */
export function resolveProxyUrl(): string {
  return PROXY_URL;
}

/**
 * REGRA OBRIGATÓRIA DO PROJETO: o login/renovação automático vale para TODAS as tools do
 * MCP AutoCerto (financeiro, veículos, documentos, devolução, admin e leads). Todo cliente
 * que recebe sessão inválida deve chamar renewSession() e repetir a requisição UMA vez.
 * O único POST de autenticação do projeto está em auth_login.ts (fora da guarda read-only).
 */
export function canAutoLogin(): boolean {
  return Boolean(
    process.env.AUTOCERTO_USER?.trim() &&
      process.env.AUTOCERTO_PASS?.trim() &&
      process.env.CAPSOLVER_API_KEY?.trim(),
  );
}

/** Nomes (nunca valores) das variáveis que faltam para o login automático. */
export function missingAutoLoginVars(): string[] {
  return ["AUTOCERTO_USER", "AUTOCERTO_PASS", "CAPSOLVER_API_KEY"].filter((k) => !process.env[k]?.trim());
}

let renewInFlight: Promise<string> | null = null;

/**
 * Faz o login automático (CapSolver) e atualiza o cookie em memória, em process.env e no
 * arquivo. Single-flight: chamadas concorrentes (ex.: 6 GETs em paralelo) compartilham UM
 * único login. `staleCookie` evita relogar quando outra chamada já renovou a sessão.
 */
export async function renewSession(staleCookie?: string): Promise<string> {
  if (!canAutoLogin()) {
    throw new Error(
      `Sessão AutoCerto expirada e o login automático não está configurado (faltam: ${missingAutoLoginVars().join(", ")}). ` +
        `Defina essas variáveis no ambiente do MCP ou rode "npm run login".`,
    );
  }
  const current = resolveCookie();
  if (staleCookie && current && current !== staleCookie) return current; // já renovada por outra chamada
  if (!renewInFlight) {
    renewInFlight = (async () => {
      const { loginAutoCerto } = await import("./auth_login.ts");
      const cookie = await loginAutoCerto();
      sessionCookie = cookie;
      process.env.AUTOCERTO_COOKIE = cookie;
      return cookie;
    })().finally(() => {
      renewInFlight = null;
    });
  }
  return renewInFlight;
}

export async function ensureSession(): Promise<void> {
  if (sessionCookie) return;
  // Reaproveita a sessão salva (env/arquivo) antes de relogar: cada login novo pode exigir
  // código de e-mail. Se ela estiver vencida, a requisição detecta e chama renewSession().
  const salvo = loadCookie(false);
  if (salvo) {
    sessionCookie = salvo;
    return;
  }
  if (!canAutoLogin()) {
    sessionCookie = loadCookie(true);
    return;
  }
  await renewSession();
}

const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36";

export type TransactionType = 1 | 2;

export interface SelectOption {
  Value: string;
  Caption: string;
  Class: string | null;
}

export interface AutoCompleteOption {
  id: string;
  text: string;
}

export type VehicleTypeCode = 1 | 2 | 3;

export interface VehicleCadastroBootstrap {
  codigo: number;
  novo: boolean;
  tipo: number;
  folderTemp: string;
  urlEstoque: string;
}

export interface PlateLookupVehicle {
  TipoVeiculo?: { Codigo?: number; Descricao?: string };
  Marca?: { Codigo?: number; Descricao?: string };
  Modelo?: { Codigo?: number; Descricao?: string };
  VersaoCompleta?: { Codigo?: number; Descricao?: string } | null;
  AnoFabricacao?: number;
  AnoModelo?: number;
  Combustivel?: { Codigo?: number; Descricao?: string } | null;
  Cor?: { Codigo?: number; Descricao?: string } | null;
  Cambio?: { Codigo?: number; Descricao?: string } | null;
  Portas?: number | string;
  Chassi?: string;
  Renavan?: string;
  Opcionais?: Array<{ Opcional?: { Codigo?: number } }>;
  CategoriaVeiculo?: { Codigo?: number } | null;
}

export interface CreateVehicleInput {
  plate?: string;
  zeroKm?: boolean;
  fromPlate?: boolean;
  allowDuplicatePlate?: boolean;
  vehicleType?: VehicleTypeCode;
  brandCode?: string;
  modelCode?: string;
  yearManufacture?: string | number;
  yearModel?: string | number;
  versionCode?: string;
  categoryCode?: string;
  fuelCode?: string;
  colorCode?: string;
  transmissionCode?: string;
  doors?: string | number;
  mileage?: string | number;
  hideMileage?: boolean;
  chassis?: string;
  renavam?: string;
  cylinders?: string;
  price?: string;
  classifiedPrice?: string;
  observation?: string;
  observationClassifieds?: string;
  sameClassifiedObservation?: boolean;
  optionalIds?: Array<string | number>;
  video?: string;
  code?: number;
  folderTemp?: string;
}

export interface CreateVehicleResult extends ApiEnvelope<unknown> {
  vehicleId?: number;
  plate?: string;
  filledFromPlate?: boolean;
}

export function normalizePlate(plate: string): string {
  const raw = plate.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (raw.length === 7) return `${raw.slice(0, 3)}-${raw.slice(3)}`;
  return plate.trim().toUpperCase();
}

function guessMimeFromFilename(filename: string): string {
  const ext = filename.split(".").pop()?.toLowerCase() || "";
  const map: Record<string, string> = {
    pdf: "application/pdf",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    jfif: "image/jpeg",
    png: "image/png",
    bmp: "image/bmp",
    tiff: "image/tiff",
    tif: "image/tiff",
  };
  return map[ext] || "application/octet-stream";
}

/** Extrai defaults do loadSelect(url, null, "#Campo", valorPadrao, ...) no HTML do modal. */
export function parseLoadSelectDefaults(html: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const match of html.matchAll(
    /loadSelect2?\([^,]+,\s*null\s*,\s*["']#([^"']+)["']\s*,\s*([^,\)]+)/g,
  )) {
    const field = match[1];
    const raw = match[2].trim().replace(/^['"]|['"]$/g, "");
    if (raw && raw !== "null" && raw !== "undefined") out[field] = raw;
  }
  return out;
}

export function brasiliaDateDdMmYyyy(date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).formatToParts(date);
  const day = parts.find((p) => p.type === "day")?.value ?? "01";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  const year = parts.find((p) => p.type === "year")?.value ?? "1970";
  return `${day}/${month}/${year}`;
}

export function parseVehicleIdFromRedirect(url: string | null | undefined): number | undefined {
  if (!url) return undefined;
  const match = url.match(/\/Veiculo\/(?:Detalhes|Cadastro|Editar)\/(\d+)/i) ||
    url.match(/[?&](?:id|codigo)=(\d+)/i);
  return match ? Number(match[1]) : undefined;
}

function nonzeroCode(code: number | string | undefined | null): string | undefined {
  if (code === undefined || code === null || code === "" || code === 0 || code === "0") return undefined;
  return String(code);
}

export function mergePlateLookupIntoCreateInput(
  lookup: PlateLookupVehicle,
  overrides: CreateVehicleInput = {},
): CreateVehicleInput {
  const optionalIds =
    overrides.optionalIds ??
    (lookup.Opcionais || [])
      .map((o) => o.Opcional?.Codigo)
      .filter((c): c is number => typeof c === "number" && c > 0);

  return {
    ...overrides,
    vehicleType: overrides.vehicleType ??
      ((lookup.TipoVeiculo?.Codigo as VehicleTypeCode | undefined) || 1),
    brandCode: overrides.brandCode ?? nonzeroCode(lookup.Marca?.Codigo),
    modelCode: overrides.modelCode ?? nonzeroCode(lookup.Modelo?.Codigo),
    yearManufacture: overrides.yearManufacture ?? lookup.AnoFabricacao,
    yearModel: overrides.yearModel ?? lookup.AnoModelo,
    versionCode: overrides.versionCode ?? nonzeroCode(lookup.VersaoCompleta?.Codigo),
    categoryCode: overrides.categoryCode ?? nonzeroCode(lookup.CategoriaVeiculo?.Codigo),
    fuelCode: overrides.fuelCode ?? nonzeroCode(lookup.Combustivel?.Codigo),
    colorCode: overrides.colorCode ?? nonzeroCode(lookup.Cor?.Codigo),
    transmissionCode: overrides.transmissionCode ?? nonzeroCode(lookup.Cambio?.Codigo),
    doors: overrides.doors ?? nonzeroCode(lookup.Portas as number | string | undefined),
    chassis: overrides.chassis ?? lookup.Chassi ?? undefined,
    renavam: overrides.renavam ?? lookup.Renavan ?? undefined,
    optionalIds,
  };
}

export interface ApiEnvelope<T> {
  RedirectUrl: string | null;
  Success: boolean;
  Message: string;
  Modal?: boolean;
  Obj: T;
  ValueResult: number;
  TextResult: string | null;
  ValuesResults?: number[];
  ModalConfirmarcao?: boolean;
  SuperOfertaIcarros?: boolean;
}

export interface DocumentoVeiculo {
  id: string;
  descricao: string;
  tipo: string;
  inseridoEm: string;
  inseridoPor: string;
  urlVisualizacao: string | null;
}

export interface FinancialSummary {
  Patrimonio: number;
  VendaBruta: number;
  VendaLiquida: number;
  Receitas: number;
  Despesas: number;
  TotalLiquido: number;
  Competencia: string | null;
  ContasReceber: number;
  ContasPagar: number;
  PagamentosVencidos: number;
  ReceitasVencidas: number;
  DataUltimoDiaMes: string | null;
  DataDiaAnterior: string | null;
  DataDiaAtual: string | null;
  ExibirTransferencia: boolean;
}

export interface TransactionRow {
  id: number;
  dueDate: string;
  issueDate: string;
  paymentDate: string;
  competence: string;
  description: string;
  vehicle: string | null;
  marker: string;
  consigned: string;
  category: string;
  subcategory: string;
  supplier: string;
  document: string;
  bank: string;
  paymentMethod: string;
  paid: boolean;
  audited: boolean;
  observation: string;
  addedToCost: boolean;
  vehicleCode: string;
  amount: number;
  paidAmount: number;
  receiptUrl: string;
}

export interface TransactionSearchParams {
  code?: string;
  type?: 0 | TransactionType;
  paid?: -1 | 0 | 1;
  startDate?: string;
  endDate?: string;
  paymentStartDate?: string;
  paymentEndDate?: string;
  competenceStart?: string;
  competenceEnd?: string;
  audited?: -1 | 0 | 1;
  description?: string;
  filter?: 1 | 2 | 3;
  initialAmount?: string;
  finalAmount?: string;
  category?: string;
  account?: string;
  supplier?: string;
  paymentMethod?: string;
  vehicle?: string;
  employee?: string;
  length?: number;
}

export interface TransactionSearchResult {
  rows: TransactionRow[];
  total: number;
  rawHtml: string;
}

export interface AttachmentInput {
  /** Nome do arquivo, ex: nota.jpg */
  filename: string;
  /** Conteúdo em base64 (aceita data URL data:image/jpeg;base64,...) */
  contentBase64?: string;
  /** URL pública da foto/PDF para baixar e anexar */
  imageUrl?: string;
  mimeType?: string;
}

export interface SaveTransactionInput {
  type: TransactionType;
  categoryCode: string;
  accountCode: string;
  paymentMethodCode: string;
  description: string;
  subtotal: string;
  transactionDate: string;
  competence: string;
  code?: number;
  folderTempAnexos?: string;
  /** Fotos/PDFs da nota — enviados via /Documento/UploadAnexos antes do save */
  attachments?: AttachmentInput[];
  paid?: boolean;
  interest?: string;
  discount?: string;
  observation?: string;
  registrationDate?: string;
  dischargeDate?: string;
  ofxCode?: string;
  financialCode?: string;
  installments?: number;
  installmentValue?: string;
  firstInstallmentDate?: string;
  vehiclePaymentMethodCode?: string;
  vehicleTransactionId?: string;
  vehicleTransactionType?: string;
  masterTransactionId?: string;
  amount?: string;
  vehiclePurchased?: number;
  returnFinancingCode?: number;
  returnFinancingValue?: string;
  partialPayment?: boolean;
  expenseType?: "true" | "False";
  vehicleCode?: string;
  clientCode?: string;
  employeeCode?: string;
  rateioType?: 0 | 1;
  costInVehicle?: boolean;
  repeat?: 0 | 1 | 2 | 3;
  installmentNumber?: string;
  paymentDate?: string;
  statusVehicle?: number;
  audited?: boolean;
}

export type SaveTransactionResult = ApiEnvelope<null>;

export function decodeHtml(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(Number.parseInt(code, 16)))
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

export function stripTags(value: string): string {
  return decodeHtml(value.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

export function parseBrazilianNumber(value: string): number {
  const cleaned = value.replace(/[^\d,.-]/g, "").trim();
  if (cleaned.length === 0) return 0;
  const normalized = cleaned.includes(",") ? cleaned.replace(/\./g, "").replace(",", ".") : cleaned;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
}

function parseFlag(value: string): boolean {
  return value.trim().toLowerCase() === "sim";
}

export function getAttr(attrs: string, name: string): string | undefined {
  const match = attrs.match(new RegExp(`${name}\\s*=\\s*"([^"]*)"`, "i"));
  return match?.[1];
}

export function parseTransactionSearchHtml(html: string): TransactionSearchResult {
  const tbody = html.match(/<tbody[^>]*>([\s\S]*?)<\/tbody>/i)?.[1] ?? "";
  const rows: TransactionRow[] = [];

  for (const rowMatch of tbody.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const rowHtml = rowMatch[1];
    const cells = Array.from(rowHtml.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi), (cell) => stripTags(cell[1]));
    const id = Number(rowHtml.match(/name="idTransacao"[^>]*value="(\d+)"/i)?.[1] ?? 0);
    if (id === 0 || cells.length < 23) continue;

    rows.push({
      id,
      dueDate: cells[2],
      issueDate: cells[3],
      paymentDate: cells[4],
      competence: cells[5],
      description: cells[6],
      vehicle: cells[7] || null,
      marker: cells[8],
      consigned: cells[9],
      category: cells[10],
      subcategory: cells[11],
      supplier: cells[12],
      document: cells[13],
      bank: cells[14],
      paymentMethod: cells[15],
      paid: parseFlag(cells[16]),
      audited: parseFlag(cells[17]),
      observation: cells[18],
      addedToCost: parseFlag(cells[19]),
      vehicleCode: cells[20],
      amount: parseBrazilianNumber(cells[21]),
      paidAmount: parseBrazilianNumber(cells[22]),
      receiptUrl: rowHtml.match(/href="(\/financeiro\/ImpressaoReciboFinanceiro\/\d+)"/i)?.[1] ?? "",
    });
  }

  return { rows, total: rows.length, rawHtml: html };
}

export function parseFormFields(html: string): Record<string, string> {
  const fields: Record<string, string> = {};

  for (const match of html.matchAll(/<input\b([^>]*)>/gi)) {
    const attrs = match[1];
    const name = getAttr(attrs, "name");
    if (!name) continue;
    const type = (getAttr(attrs, "type") ?? "text").toLowerCase();
    const value = decodeHtml(getAttr(attrs, "value") ?? "");
    if ((type === "hidden" || type === "checkbox") && (fields[name] === "true" || fields[name] === "True")) {
      continue;
    }
    if (type === "radio" || type === "checkbox") {
      if (/\bchecked\b/i.test(attrs)) fields[name] = value || "true";
      else if (!(name in fields)) fields[name] = "";
      continue;
    }
    fields[name] = value;
  }

  for (const match of html.matchAll(/<select\b([^>]*)>([\s\S]*?)<\/select>/gi)) {
    const name = getAttr(match[1], "name");
    if (!name) continue;
    const options = Array.from(match[2].matchAll(/<option\b([^>]*)>([\s\S]*?)<\/option>/gi));
    const selected = options.find((option) => /\bselected\b/i.test(option[1])) ?? options[0];
    if (selected) {
      fields[name] = decodeHtml(getAttr(selected[1], "value") ?? stripTags(selected[2]));
    }
  }

  for (const match of html.matchAll(/<textarea\b([^>]*)>([\s\S]*?)<\/textarea>/gi)) {
    const name = getAttr(match[1], "name");
    if (name) fields[name] = stripTags(match[2]);
  }

  return fields;
}

function dateOnly(value: string): string {
  return value.split(" ")[0] ?? "";
}

export function formFieldsToSaveInput(fields: Record<string, string>, fallbackId?: number): SaveTransactionInput {
  return {
    code: Number(fields.Codigo ?? fallbackId ?? 0) || 0,
    type: Number(fields.tipoTransacao ?? "1") as TransactionType,
    categoryCode: fields["CategoriaTransacao.Codigo"] ?? "",
    accountCode: fields["ContaBancaria.Codigo"] ?? "",
    paymentMethodCode: fields["FormaPagamento.Codigo"] ?? "",
    description: fields.Descricao ?? "",
    subtotal: fields.SubTotal ?? "0,00",
    transactionDate: dateOnly(fields.DataTransacao ?? ""),
    competence: dateOnly(fields.Competencia ?? ""),
    paid: (fields.Pago ?? "false").toLowerCase() === "true",
    interest: fields.ValorJuros ?? "0,00",
    discount: fields.ValorDesconto ?? "0,00",
    observation: fields.Observacao ?? "",
    registrationDate: fields.DataCadastro ?? "",
    dischargeDate: fields.DataBaixa ?? "",
    ofxCode: fields.CodigoOfx ?? "",
    financialCode: fields["Financeira.Codigo"] ?? "",
    installments: Number(fields.NumeroParcelas ?? 0),
    installmentValue: fields.ValorParcela ?? "0,00",
    firstInstallmentDate: fields.DataPrimeiraParcela ?? "",
    vehiclePaymentMethodCode: fields["FormaPagamentoTransacaoVeiculo.Codigo"] ?? "",
    vehicleTransactionId: fields.IdTransacaoVeiculo ?? "",
    vehicleTransactionType: fields.TipoTransacaoVeiculo ?? "Transacao",
    masterTransactionId: fields.IdTransacaoMaster ?? "",
    amount: fields.Valor ?? "0",
    vehiclePurchased: Number(fields.VeiculoComprado ?? 0),
    returnFinancingCode: Number(fields.CodigoRetornoFinanciamento ?? 0),
    returnFinancingValue: fields.ValorRetornoFinanciamento ?? "0,00",
    partialPayment: (fields.PagamentoParcial ?? "False").toLowerCase() === "true",
    expenseType: (fields.rbnTipoDespesa === "true" ? "true" : "False") as "true" | "False",
    vehicleCode: fields["Veiculo.Codigo"] ?? "",
    clientCode: fields["ClienteRevenda.Codigo"] ?? "",
    employeeCode: fields["Funcionario.Codigo"] ?? "",
    rateioType: Number(fields.tipoRateio ?? 1) as 0 | 1,
    costInVehicle: (fields.CustoVeiculo ?? "false").toLowerCase() === "true",
    repeat: Number(fields.RepetirTransacao ?? 0) as 0 | 1 | 2 | 3,
    installmentNumber: fields.NumeroParcela ?? "01",
    paymentDate: fields.DataPagamento ?? "",
    statusVehicle: Number(fields.statusVeiculo ?? 1),
    audited: (fields.Auditado ?? "False").toLowerCase() === "true",
  };
}

export class AutoCertoClient {
  private baseHeaders(): Record<string, string> {
    if (!sessionCookie) {
      throw new Error("Sem cookie de sessão AutoCerto — rode ensureSession() / login automático.");
    }
    return {
      Accept: "*/*",
      "Accept-Language": "pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7",
      Cookie: sessionCookie,
      Origin: BASE_URL,
      Referer: `${BASE_URL}/Financeiro/Consulta`,
      "User-Agent": USER_AGENT,
      "X-Requested-With": "XMLHttpRequest",
    };
  }

  private async request(path: string, init: RequestInit = {}, retried = false): Promise<Response> {
    await ensureSession();
    const headers = { ...this.baseHeaders(), ...(init.headers as Record<string, string> | undefined) };
    const url = `${BASE_URL}${path}`;
    const undiciInit: UndiciRequestInit = {
      method: init.method,
      headers,
      body: init.body as UndiciRequestInit["body"],
      ...(proxyDispatcher ? { dispatcher: proxyDispatcher } : {}),
    };
    const response = (await undiciFetch(url, undiciInit)) as unknown as Response;

    if (response.status === 401 || response.status === 403) {
      const body = await response.text().catch(() => "");
      if (/Access Denied|Reference\s*#|Akamai|Permission to access/i.test(body)) {
        throw new Error(
          "AutoCerto bloqueou o IP deste servidor (WAF 403). Defina AUTOCERTO_PROXY com um proxy residencial BR; nginx/domínio na VPS não contorna isso.",
        );
      }
      if (!retried && canAutoLogin()) {
        await renewSession(headers.Cookie);
        return this.request(path, init, true);
      }
      throw new Error("Sessão expirada: login automático indisponível ou falhou.");
    }
    if (!response.ok) {
      const errBody = await response.text().catch(() => "");
      throw new Error(`AutoCerto HTTP ${response.status} em ${path}: ${errBody.slice(0, 800)}`);
    }
    return response;
  }

  private async getJson<T>(path: string): Promise<T> {
    const response = await this.request(path, {
      headers: { Accept: "application/json, text/javascript, */*; q=0.01" },
    });
    const text = await response.text();
    try {
      return JSON.parse(text) as T;
    } catch {
      if (/401|Unauthorized|login|Autenticar|Access Denied/i.test(text)) {
        throw new Error(`Sessão inválida em ${path} — tente de novo (login automático).`);
      }
      throw new Error(
        `AutoCerto respondeu HTML (não JSON) em ${path}. Este endpoint pode ser um formulário, não uma API JSON.`,
      );
    }
  }

  private async postJson<T>(path: string, body: unknown = {}): Promise<T> {
    const response = await this.request(path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        Accept: "application/json, text/javascript, */*; q=0.01",
      },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    try {
      return text ? (JSON.parse(text) as T) : ({} as T);
    } catch {
      if (/401|Unauthorized|login|Autenticar|Access Denied/i.test(text)) {
        throw new Error(`Sessão inválida em ${path} — tente de novo (login automático).`);
      }
      throw new Error(`AutoCerto respondeu HTML (não JSON) em ${path}.`);
    }
  }

  /**
   * Acesso autenticado de baixo nível (cookie + login automático + proxy) para módulos auxiliares
   * como compra_client.ts. Não faz parsing; quem chama decide o que fazer com a resposta.
   */
  async authedRequest(path: string, init: RequestInit = {}): Promise<Response> {
    return this.request(path, init);
  }

  private async postForm<T>(path: string, params: URLSearchParams): Promise<T> {
    const response = await this.request(path, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
      body: params.toString(),
    });
    return (await response.json()) as T;
  }

  private async postMultipart<T>(path: string, form: UndiciFormData, retried = false): Promise<T> {
    await ensureSession();
    const headers: Record<string, string> = {
      ...this.baseHeaders(),
      Accept: "application/json, text/javascript, */*; q=0.01",
    };
    // Boundary is set automatically — do not force Content-Type
    delete headers["Content-Type"];

    const response = (await undiciFetch(`${BASE_URL}${path}`, {
      method: "POST",
      headers,
      body: form,
      ...(proxyDispatcher ? { dispatcher: proxyDispatcher } : {}),
    })) as unknown as Response;

    if (response.status === 401 || response.status === 403) {
      const body = await response.text().catch(() => "");
      if (/Access Denied|Reference\s*#|Akamai|Permission to access/i.test(body)) {
        throw new Error(
          "AutoCerto bloqueou o IP deste servidor (WAF 403). Defina AUTOCERTO_PROXY com um proxy residencial BR.",
        );
      }
      if (!retried && canAutoLogin()) {
        await renewSession(headers.Cookie);
        return this.postMultipart(path, form, true);
      }
      throw new Error("Sessão expirada no upload de anexo.");
    }
    if (!response.ok) {
      throw new Error(`AutoCerto HTTP ${response.status} em ${path}`);
    }
    return (await response.json()) as T;
  }

  async resolveAttachmentBytes(att: AttachmentInput): Promise<{ bytes: Buffer; filename: string; mimeType: string }> {
    const filename = (att.filename || "anexo.jpg").replace(/[^\w.\-() ]+/g, "_");
    let mimeType = att.mimeType || guessMimeFromFilename(filename);
    let bytes: Buffer;

    if (att.contentBase64?.trim()) {
      const raw = att.contentBase64.trim();
      const dataUrl = raw.match(/^data:([^;]+);base64,(.+)$/i);
      if (dataUrl) {
        mimeType = att.mimeType || dataUrl[1] || mimeType;
        bytes = Buffer.from(dataUrl[2], "base64");
      } else {
        bytes = Buffer.from(raw.replace(/\s+/g, ""), "base64");
      }
    } else if (att.imageUrl?.trim()) {
      const url = att.imageUrl.trim();
      const res = (await undiciFetch(url, {
        ...(proxyDispatcher ? { dispatcher: proxyDispatcher } : {}),
        headers: { "User-Agent": USER_AGENT, Accept: "*/*" },
      })) as unknown as Response;
      if (!res.ok) throw new Error(`Falha ao baixar anexo (${res.status}): ${url}`);
      const ct = res.headers.get("content-type");
      if (ct && !att.mimeType) mimeType = ct.split(";")[0].trim() || mimeType;
      bytes = Buffer.from(await res.arrayBuffer());
    } else {
      throw new Error("Anexo precisa de contentBase64 ou imageUrl");
    }

    if (!bytes.length) throw new Error(`Anexo vazio: ${filename}`);
    return { bytes, filename, mimeType };
  }

  /**
   * Upload de anexo do financeiro.
   * Novo lançamento: folderTemp=UUID, id=0. Existente: folderTemp="", id=código.
   */
  async uploadAttachment(
    att: AttachmentInput,
    opts: { folderTemp?: string; transactionId?: number; tipo?: number } = {},
  ): Promise<ApiEnvelope<string[]>> {
    const { bytes, filename, mimeType } = await this.resolveAttachmentBytes(att);
    const transactionId = opts.transactionId ?? 0;
    const folderTemp =
      opts.folderTemp ?? (transactionId > 0 ? "" : randomUUID());

    const form = new UndiciFormData();
    form.set("folderTemp", folderTemp);
    form.set("id", String(transactionId));
    form.set("tipo", String(opts.tipo ?? 1));
    const file =
      typeof File !== "undefined"
        ? new File([bytes], filename, { type: mimeType })
        : new Blob([bytes], { type: mimeType });
    form.append("files[]", file, filename);

    const result = await this.postMultipart<ApiEnvelope<string[]>>("/Documento/UploadAnexos", form);
    if (!result.Success) {
      throw new Error(result.Message || "Falha no upload do anexo");
    }
    return result;
  }

  async uploadAttachments(
    attachments: AttachmentInput[],
    opts: { folderTemp?: string; transactionId?: number; tipo?: number } = {},
  ): Promise<{ folderTemp: string; files: string[] }> {
    if (!attachments.length) {
      return { folderTemp: opts.folderTemp ?? "", files: [] };
    }
    const transactionId = opts.transactionId ?? 0;
    const folderTemp =
      opts.folderTemp ?? (transactionId > 0 ? "" : randomUUID());
    const files: string[] = [];
    for (const att of attachments) {
      const uploaded = await this.uploadAttachment(att, {
        folderTemp,
        transactionId,
        tipo: opts.tipo,
      });
      files.push(...(uploaded.Obj ?? []));
    }
    return { folderTemp, files };
  }

  listAttachmentNames(html: string): string[] {
    const names = new Set<string>();
    for (const m of html.matchAll(/data-nome=["']([^"']+)["']/gi)) names.add(m[1]);
    for (const m of html.matchAll(/>\s*([^<>\n]+\.(?:pdf|jpe?g|png|bmp|tiff|jfif))\s*</gi)) {
      names.add(m[1].trim());
    }
    return [...names];
  }

  async getFilterAccounts(): Promise<SelectOption[]> {
    return this.getJson<SelectOption[]>("/Agencia/ObterContasFiltro?todas=false");
  }

  async getAccounts(): Promise<SelectOption[]> {
    return this.getJson<SelectOption[]>("/Agencia/ObterContasSelect/");
  }

  async getPaymentMethods(): Promise<SelectOption[]> {
    return this.getJson<SelectOption[]>("/Financeiro/ObterFormadePagamento/1");
  }

  async getCategories(filterType: 0 | TransactionType): Promise<SelectOption[]> {
    return this.getJson<SelectOption[]>(`/CategoriaTransacao/ObterCategoriasFiltro/${filterType}`);
  }

  async getFormCategories(transactionType: TransactionType): Promise<SelectOption[]> {
    return this.getJson<SelectOption[]>(`/CategoriaTransacao/ObterCategoriasSelect/${transactionType}`);
  }

  async getSummary(): Promise<ApiEnvelope<FinancialSummary>> {
    return this.getJson<ApiEnvelope<FinancialSummary>>("/Financeiro/ResumoFinanceiro");
  }

  async searchVehicles(query: string, statusVehicle = 1, page?: number): Promise<AutoCompleteOption[]> {
    const params = new URLSearchParams({ q: query });
    if (page !== undefined) params.set("page", String(page));
    params.set("parametro", String(statusVehicle));
    return this.getJson<AutoCompleteOption[]>(`/Veiculo/ObterVeiculosAutoCompletePorStatus/?${params}`);
  }

  async searchClientsOrSuppliers(query: string, page?: number): Promise<AutoCompleteOption[]> {
    const params = new URLSearchParams({ q: query });
    if (page !== undefined) params.set("page", String(page));
    return this.getJson<AutoCompleteOption[]>(`/Cliente/ObterTodosClientesAutoComplete/?${params}`);
  }

  async searchEmployees(query: string, page?: number): Promise<AutoCompleteOption[]> {
    const params = new URLSearchParams({ q: query });
    if (page !== undefined) params.set("page", String(page));
    return this.getJson<AutoCompleteOption[]>(`/Usuario/ObterUsuariosAutoComplete/?${params}`);
  }

  buildSearchBody(params: TransactionSearchParams = {}): URLSearchParams {
    const body = new URLSearchParams({
      codigoTransacao: params.code ?? "",
      tipoTransacaoFiltro: String(params.type ?? 1),
      pago: String(params.paid ?? -1),
      dataInicial: params.startDate ?? "",
      dataFinal: params.endDate ?? "",
      dataInicialPagto: params.paymentStartDate ?? "",
      dataFinalPagto: params.paymentEndDate ?? "",
      competenciaInicial: params.competenceStart ?? "",
      competenciaFinal: params.competenceEnd ?? "",
      auditado: String(params.audited ?? -1),
      descricao: params.description ?? "",
      filtro: String(params.filter ?? 1),
      valorInicial: params.initialAmount ?? "0,00",
      valorFinal: params.finalAmount ?? "0,00",
    });

    const optionalFields: Array<[keyof TransactionSearchParams, string]> = [
      ["category", "categoria"],
      ["account", "contaBancariaConsulta"],
      ["supplier", "fornecedorFiltro"],
      ["paymentMethod", "FormaPagamentoConsulta"],
      ["vehicle", "filtroVeiculo"],
      ["employee", "filtroFuncionario"],
    ];

    for (const [key, field] of optionalFields) {
      const value = params[key];
      if (typeof value === "string" && value.length > 0) body.set(field, value);
    }

    return body;
  }

  async searchTransactions(params: TransactionSearchParams = {}): Promise<TransactionSearchResult> {
    const length = params.length ?? 10;
    const response = await this.request(`/Financeiro/Consultar?Length=${length}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
      body: this.buildSearchBody(params).toString(),
    });
    return parseTransactionSearchHtml(await response.text());
  }

  async getNewTransactionForm(type: TransactionType): Promise<string> {
    const response = await this.request(`/Financeiro/NovaTransacao/${type}`);
    return response.text();
  }

  async getEditTransactionForm(code: number): Promise<string> {
    const response = await this.request(`/Financeiro/EditarTransacao/${code}`);
    return response.text();
  }

  async getAttachments(code: number, folderTemp = ""): Promise<string> {
    const response = await this.request(
      `/Documento/ObterAnexos?id=${code}&tipo=1&folderTemp=${encodeURIComponent(folderTemp)}`,
    );
    return response.text();
  }

  buildSaveBody(input: SaveTransactionInput): URLSearchParams {
    const code = input.code ?? 0;
    const isUpdate = code > 0;
    const folderTempAnexos = input.folderTempAnexos ?? (isUpdate ? "" : randomUUID());

    const body = new URLSearchParams({
      confirmacaoCadastro: "false",
      folderTempAnexos,
      Codigo: String(code),
      Auditado: input.audited ? "True" : "False",
      DataCadastro: input.registrationDate ?? "",
      DataBaixa: input.dischargeDate ?? "",
      CodigoOfx: input.ofxCode ?? "",
      "Financeira.Codigo": input.financialCode ?? "",
      NumeroParcelas: String(input.installments ?? 0),
      ValorParcela: input.installmentValue ?? (isUpdate ? "0,00" : "0"),
      DataPrimeiraParcela: input.firstInstallmentDate ?? "",
      "FormaPagamentoTransacaoVeiculo.Codigo": input.vehiclePaymentMethodCode ?? "",
      IdTransacaoVeiculo: input.vehicleTransactionId ?? "",
      TipoTransacaoVeiculo: input.vehicleTransactionType ?? "Transacao",
      IdTransacaoMaster: input.masterTransactionId ?? "",
      Valor: input.amount ?? (isUpdate ? input.subtotal : "0"),
      VeiculoComprado: String(input.vehiclePurchased ?? 0),
      CodigoRetornoFinanciamento: String(input.returnFinancingCode ?? 0),
      ValorRetornoFinanciamento: input.returnFinancingValue ?? (isUpdate ? "0,00" : "0"),
      PagamentoParcial: input.partialPayment ? "True" : "False",
      statusVeiculo: String(input.statusVehicle ?? 1),
      "Veiculo.Codigo": input.vehicleCode ?? "",
      tipoTransacao: String(input.type),
      "CategoriaTransacao.Codigo": input.categoryCode,
      "ContaBancaria.Codigo": input.accountCode,
      rbnTipoDespesa: input.expenseType ?? "true",
      "ClienteRevenda.Codigo": input.clientCode ?? "",
      "Funcionario.Codigo": input.employeeCode ?? "",
      Descricao: input.description,
      tipoRateio: String(input.rateioType ?? 1),
      SubTotal: input.subtotal,
      DataTransacao: input.transactionDate,
      "FormaPagamento.Codigo": input.paymentMethodCode,
      Pago: input.paid ? "true" : "false",
      Competencia: input.competence,
      ValorJuros: input.interest ?? "0,00",
      ValorDesconto: input.discount ?? "0,00",
      DataPagamento: input.paymentDate ?? "",
    });

    if (input.costInVehicle) body.append("CustoVeiculo", "true");
    body.append("CustoVeiculo", "false");
    body.append("ExibirFinanceiro", "True");
    body.append("RepetirTransacao", String(input.repeat ?? 0));
    body.append("NumeroParcela", input.installmentNumber ?? "01");
    body.append("files[]", "");
    body.append("Observacao", input.observation ?? "");

    return body;
  }

  async saveTransaction(input: SaveTransactionInput): Promise<SaveTransactionResult & { attachments?: string[] }> {
    const attachments = input.attachments ?? [];
    let folderTempAnexos = input.folderTempAnexos;
    let uploadedFiles: string[] | undefined;

    if (attachments.length) {
      const uploaded = await this.uploadAttachments(attachments, {
        folderTemp: folderTempAnexos || randomUUID(),
        transactionId: 0,
      });
      folderTempAnexos = uploaded.folderTemp;
      uploadedFiles = uploaded.files;
    }

    const saved = await this.postForm<SaveTransactionResult>(
      "/Financeiro/SalvarTransacao?Length=10",
      this.buildSaveBody({ ...input, folderTempAnexos }),
    );
    return uploadedFiles ? { ...saved, attachments: uploadedFiles } : saved;
  }

  /** Anexa arquivo(s) a um lançamento já existente (UploadAnexos com id da transação). */
  async attachToTransaction(
    transactionId: number,
    attachments: AttachmentInput[],
  ): Promise<{ Success: boolean; files: string[]; names: string[] }> {
    const uploaded = await this.uploadAttachments(attachments, { transactionId, folderTemp: "" });
    const html = await this.getAttachments(transactionId);
    return {
      Success: true,
      files: uploaded.files,
      names: this.listAttachmentNames(html),
    };
  }

  async updateTransactionFromForm(
    code: number,
    changes: Partial<SaveTransactionInput> = {},
  ): Promise<SaveTransactionResult & { payment?: ApiEnvelope<null> }> {
    const wantsPaid = changes.paid === true;
    const paymentDate = changes.paymentDate;
    const { paid: _paid, paymentDate: _paymentDate, ...otherChanges } = changes;

    let saved: SaveTransactionResult = {
      Success: true,
      Message: "",
      RedirectUrl: null,
      Obj: null,
      ValueResult: code,
      TextResult: null,
    };

    if (Object.keys(otherChanges).length > 0) {
      const html = await this.getEditTransactionForm(code);
      const loadDefaults = parseLoadSelectDefaults(html);
      const selectIdToFieldName: Record<string, string> = {
        Categoria: "CategoriaTransacao.Codigo",
        ContaBancaria: "ContaBancaria.Codigo",
        FormaPagamento: "FormaPagamento.Codigo",
        ClienteRevenda: "ClienteRevenda.Codigo",
        Funcionario: "Funcionario.Codigo",
        Veiculo: "Veiculo.Codigo",
      };
      const rawFields = parseFormFields(html);
      for (const [selectId, fieldName] of Object.entries(selectIdToFieldName)) {
        if (!rawFields[fieldName] && loadDefaults[selectId]) rawFields[fieldName] = loadDefaults[selectId];
      }
      const current = formFieldsToSaveInput(rawFields, code);
      // Não manda Pago=true via SalvarTransacao — isso estoura 500; use SalvarPagamento.
      const merged: SaveTransactionInput = {
        ...current,
        ...otherChanges,
        code,
        paid: false,
        dischargeDate: "",
        paymentDate: "",
      };
      // Se subtotal mudou mas amount não foi explicitamente informado, sincroniza amount com o novo subtotal.
      if (otherChanges.subtotal !== undefined && otherChanges.amount === undefined) {
        merged.amount = otherChanges.subtotal;
      }
      saved = await this.saveTransaction(merged);
    }

    if (wantsPaid) {
      const payment = await this.markPaid(code, {
        paymentDate,
        accountCode: changes.accountCode,
        paymentMethodCode: changes.paymentMethodCode,
      });
      return { ...saved, payment: payment as ApiEnvelope<null> };
    }

    return saved;
  }

  async deleteTransaction(code: number): Promise<ApiEnvelope<null>> {
    return this.getJson<ApiEnvelope<null>>(`/Financeiro/ExcluirTransacao/${code}`);
  }

  async deleteTransactions(codes: number[]): Promise<ApiEnvelope<null>> {
    return this.getJson<ApiEnvelope<null>>(
      `/Financeiro/ExcluirTransacaoSelecionadas?idTransacoes=${encodeURIComponent(codes.join(","))}`,
    );
  }

  /**
   * Marca lançamento como pago.
   * Fluxo real do portal: GET modal /Financeiro/MarcarComoPago/{id} → POST /Financeiro/SalvarPagamento.
   */
  async markPaid(
    code: number,
    opts: {
      paymentDate?: string;
      accountCode?: string;
      paymentMethodCode?: string;
      interest?: string;
      discount?: string;
      observation?: string;
    } = {},
  ): Promise<ApiEnvelope<null>> {
    const response = await this.request(`/Financeiro/MarcarComoPago/${code}`, {
      headers: { Accept: "text/html, */*; q=0.01" },
    });
    const html = await response.text();
    if (/Access Denied|login|Autenticar/i.test(html) && html.length < 5000) {
      throw new Error("Sessão expirada ao abrir modal de pagamento.");
    }

    const fields = parseFormFields(html);
    const loadDefaults = parseLoadSelectDefaults(html);
    const today = brasiliaDateDdMmYyyy();

    const body = new URLSearchParams({
      idTransacoes: fields.idTransacoes ?? "",
      codigo: fields.codigo || String(code),
      folderTempAnexos: fields.folderTempAnexos || "",
      Descricao: fields.Descricao ?? "",
      SubTotal: fields.SubTotal ?? "0,00",
      DataPagto: opts.paymentDate || fields.DataPagto || today,
      ValorDesconto: opts.discount ?? fields.ValorDesconto ?? "0,00",
      ValorJuros: opts.interest ?? fields.ValorJuros ?? "0,00",
      lblValorRecebido: fields.lblValorRecebido || fields.SubTotal || "0,00",
      ContaBancariaPagto:
        opts.accountCode ||
        fields.ContaBancariaPagto ||
        loadDefaults.ContaBancariaPagto ||
        "",
      FormaPagamentoPagto:
        opts.paymentMethodCode ||
        fields.FormaPagamentoPagto ||
        loadDefaults.FormaPagamentoPagto ||
        "",
      Observacao: opts.observation ?? fields.Observacao ?? "",
    });
    body.append("files[]", "");

    if (!body.get("ContaBancariaPagto") || !body.get("FormaPagamentoPagto")) {
      throw new Error(
        "Conta ou forma de pagamento ausentes no modal. Passe accountCode e paymentMethodCode.",
      );
    }

    return this.postForm<ApiEnvelope<null>>("/Financeiro/SalvarPagamento?Length=10", body);
  }

  async markAudited(code: number): Promise<unknown> {
    return this.getJson<unknown>(`/Financeiro/MarcarComoAuditado/${code}`);
  }

  async markAuditedSelected(codes: number[]): Promise<unknown> {
    return this.getJson<unknown>(
      `/Financeiro/MarcarComoAuditadoSelecionados?idTransacoes=${encodeURIComponent(codes.join(","))}`,
    );
  }

  async partialPayment(code: number): Promise<string> {
    const response = await this.request(`/Financeiro/PagamentoParcial/${code}`);
    return response.text();
  }

  async installments(code: number): Promise<string> {
    const response = await this.request(`/Financeiro/Reparcelamento/${code}`);
    return response.text();
  }

  async cloneTransaction(code: number): Promise<string> {
    const response = await this.request(`/Financeiro/ClonarTransacao/${code}`);
    return response.text();
  }

  receiptUrl(code: number): string {
    return `${BASE_URL}/financeiro/ImpressaoReciboFinanceiro/${code}`;
  }

  async downloadReceipt(code: number): Promise<Buffer> {
    const response = await this.request(`/Financeiro/ImpressaoReciboFinanceiro?id=${code}`);
    return Buffer.from(await response.arrayBuffer());
  }

  // ---- Veículos (estoque / cadastro) ----

  async getVehicleCadastroBootstrap(): Promise<VehicleCadastroBootstrap> {
    const response = await this.request("/Veiculo/Cadastro");
    const html = await response.text();
    const raw = html.match(/id="acCvDadosJson">(\{[\s\S]*?\})<\/script>/)?.[1];
    if (!raw) throw new Error("Não foi possível ler o bootstrap de /Veiculo/Cadastro");
    const dados = JSON.parse(raw) as {
      codigo: number;
      novo: boolean;
      tipo: number;
      folderTemp: string;
      urlEstoque?: string;
    };
    return {
      codigo: dados.codigo ?? 0,
      novo: dados.novo !== false,
      tipo: dados.tipo ?? 1,
      folderTemp: dados.folderTemp || randomUUID(),
      urlEstoque: dados.urlEstoque ?? "/Veiculo/Lista",
    };
  }

  async lookupVehicleByPlate(plate: string): Promise<ApiEnvelope<PlateLookupVehicle | null>> {
    const params = new URLSearchParams({ placa: normalizePlate(plate) });
    return this.getJson<ApiEnvelope<PlateLookupVehicle | null>>(
      `/Veiculo/ConsultaDadosVeiculoPlaca?${params}`,
    );
  }

  async vehicleExistsByPlate(plate: string): Promise<ApiEnvelope<null>> {
    const params = new URLSearchParams({ placa: normalizePlate(plate) });
    return this.getJson<ApiEnvelope<null>>(`/Veiculo/ExisteVeiculoPorPlaca?${params}`);
  }

  async listVehicleBrands(vehicleType: VehicleTypeCode = 1): Promise<SelectOption[]> {
    return this.getJson<SelectOption[]>(`/Veiculo/ObterMarcasPorTipo/${vehicleType}`);
  }

  async listVehicleModels(brandCode: string): Promise<SelectOption[]> {
    return this.getJson<SelectOption[]>(`/Veiculo/ObterModelosPorMarca/${brandCode}`);
  }

  async listVehicleManufactureYears(): Promise<SelectOption[]> {
    return this.getJson<SelectOption[]>("/Veiculo/ObterAnoFabricacao/");
  }

  async listVehicleModelYears(manufactureYear: string | number): Promise<SelectOption[]> {
    return this.getJson<SelectOption[]>(`/Veiculo/ObterAnoModelo/${manufactureYear}`);
  }

  async listVehicleVersions(modelCode: string, modelYear: string | number): Promise<SelectOption[]> {
    const params = new URLSearchParams({
      modelo: String(modelCode),
      anoModelo: String(modelYear),
    });
    return this.getJson<SelectOption[]>(`/Veiculo/ObterVersoes/?${params}`);
  }

  async listVehicleCategories(vehicleType: VehicleTypeCode = 1): Promise<SelectOption[]> {
    return this.getJson<SelectOption[]>(`/Veiculo/ObterCategoriaVeiculo/${vehicleType}`);
  }

  async suggestVehicleCategory(input: {
    vehicleType?: VehicleTypeCode;
    modelCode: string;
    versionCode?: string;
    modelYear?: string | number;
  }): Promise<number> {
    const params = new URLSearchParams({
      idTipoVeiculo: String(input.vehicleType ?? 1),
      idModelo: String(input.modelCode),
      idVersao: String(input.versionCode ?? 0),
      anoModelo: String(input.modelYear ?? 0),
    });
    const code = await this.getJson<number | string>(`/Veiculo/SugerirCategoriaVeiculo?${params}`);
    return Number(code) || 0;
  }

  async listVehicleFuels(): Promise<SelectOption[]> {
    return this.getJson<SelectOption[]>("/Veiculo/ObterCombustivel/");
  }

  async listVehicleColors(): Promise<SelectOption[]> {
    return this.getJson<SelectOption[]>("/Veiculo/ObterCor/");
  }

  async listVehicleTransmissions(): Promise<SelectOption[]> {
    return this.getJson<SelectOption[]>("/Veiculo/ObterCambio/");
  }

  async listVehicleDoors(): Promise<SelectOption[]> {
    return this.getJson<SelectOption[]>("/Veiculo/ObterPortas/");
  }

  buildVehicleSaveBody(
    input: CreateVehicleInput,
    bootstrap: VehicleCadastroBootstrap,
  ): URLSearchParams {
    const plate = input.plate ? normalizePlate(input.plate) : "";
    const zeroKm = Boolean(input.zeroKm);
    const mileageDigits = String(input.mileage ?? "").replace(/\D/g, "");
    const price = input.price?.trim() ? input.price.trim() : "0,00";
    const classifiedPrice = input.classifiedPrice?.trim()
      ? input.classifiedPrice.trim()
      : "0,00";

    const body = new URLSearchParams({
      Codigo: String(input.code ?? 0),
      folderTemp: input.folderTemp || bootstrap.folderTemp,
      fotosDel: "",
      posicoes: "",
      alteracaoFoto: "0",
      paginaRetorno: "",
      codigoAvaliacaoVeiculo: "0",
      isZeroKM: zeroKm ? "true" : "false",
      Placa: plate,
      "TipoVeiculo.Codigo": String(input.vehicleType ?? 1),
      "Marca.Codigo": String(input.brandCode ?? ""),
      "Modelo.Codigo": String(input.modelCode ?? ""),
      AnoFabricacao: String(input.yearManufacture ?? ""),
      AnoModelo: String(input.yearModel ?? ""),
      "VersaoCompleta.Codigo": String(input.versionCode ?? ""),
      "CategoriaVeiculo.Codigo": String(input.categoryCode ?? ""),
      Video: input.video ?? "",
      "Combustivel.Codigo": String(input.fuelCode ?? ""),
      "Cor.Codigo": String(input.colorCode ?? ""),
      Cilindrada: input.cylinders ?? "",
      "Cambio.Codigo": String(input.transmissionCode ?? ""),
      kilometragem: mileageDigits,
      Portas: String(input.doors ?? ""),
      Chassi: input.chassis ?? "",
      Renavan: input.renavam ?? "",
      Preco: price,
      PrecoClassificados: classifiedPrice,
      Observacao: input.observation ?? "",
      ObservacaoClassificados: input.observationClassifieds ?? "",
    });

    if (input.hideMileage) body.append("isKMVisivel", "true");
    if (input.sameClassifiedObservation !== false) {
      body.append("isObservacaoPadraoClassificados", "true");
    }
    for (const id of input.optionalIds ?? []) {
      if (id) body.append("opcionais", String(id));
    }
    return body;
  }

  async createVehicle(input: CreateVehicleInput): Promise<CreateVehicleResult> {
    const bootstrap = await this.getVehicleCadastroBootstrap();
    let filledFromPlate = false;
    let merged: CreateVehicleInput = { ...input };
    let versionOptions: SelectOption[] | undefined;

    if (input.plate && input.fromPlate !== false) {
      const lookup = await this.lookupVehicleByPlate(input.plate);
      if (lookup.Success && lookup.Obj) {
        filledFromPlate = true;
        merged = mergePlateLookupIntoCreateInput(lookup.Obj, input);
      } else if (!input.brandCode || !input.modelCode) {
        throw new Error(
          lookup.Message ||
            "Placa não localizada. Informe marca/modelo/versão manualmente ou use veiculos_consulta_placa.",
        );
      }
    }

    if (!merged.zeroKm && !merged.plate) {
      throw new Error("Informe a placa (ou zeroKm=true).");
    }
    if (!merged.brandCode || !merged.modelCode || !merged.yearManufacture || !merged.yearModel) {
      throw new Error("Faltam marca, modelo ou anos (fabricação/modelo).");
    }

    const blank = (v: unknown) =>
      v === undefined || v === null || v === "" || v === 0 || v === "0";

    if (blank(merged.versionCode) && (merged.vehicleType ?? 1) !== 2) {
      versionOptions = await this.listVehicleVersions(
        String(merged.modelCode),
        merged.yearModel!,
      );
      if (versionOptions.length === 1) {
        merged.versionCode = versionOptions[0].Value;
      } else if (versionOptions.length === 0) {
        throw new Error("Nenhuma versão FIPE encontrada para este modelo/ano. Informe versionCode.");
      } else {
        throw new Error(
          `Há ${versionOptions.length} versões possíveis. Passe versionCode. Opções: ${JSON.stringify(
            versionOptions.map((v) => ({ id: v.Value, text: v.Caption })),
          )}`,
        );
      }
    }

    if (blank(merged.doors) && (merged.vehicleType ?? 1) === 1) {
      merged.doors = "4";
    }

    if (blank(merged.transmissionCode) && merged.versionCode) {
      const versions =
        versionOptions ??
        (await this.listVehicleVersions(String(merged.modelCode), merged.yearModel!));
      const caption =
        versions.find((v) => v.Value === String(merged.versionCode))?.Caption?.toUpperCase() || "";
      if (caption.includes("CVT")) merged.transmissionCode = "3";
      else if (caption.includes("AUTOM")) merged.transmissionCode = "1";
      else if (caption.includes("MANUAL")) merged.transmissionCode = "4";
    }

    if (
      blank(merged.fuelCode) ||
      blank(merged.colorCode) ||
      blank(merged.transmissionCode) ||
      blank(merged.doors)
    ) {
      throw new Error(
        "Faltam combustível, cor, câmbio ou portas. Use veiculos_listar_opcoes ou informe fuelCode/colorCode/transmissionCode/doors.",
      );
    }

    if (blank(merged.categoryCode)) {
      const suggested = await this.suggestVehicleCategory({
        vehicleType: (merged.vehicleType ?? 1) as VehicleTypeCode,
        modelCode: String(merged.modelCode),
        versionCode: merged.versionCode,
        modelYear: merged.yearModel,
      });
      if (suggested) merged.categoryCode = String(suggested);
    }
    if (blank(merged.categoryCode)) {
      throw new Error("Informe categoryCode (carroceria). Use veiculos_listar_opcoes kind=category.");
    }

    if (merged.plate && !merged.allowDuplicatePlate) {
      const exists = await this.vehicleExistsByPlate(merged.plate);
      if (exists.Success && exists.ValueResult === 1) {
        throw new Error(
          "Já existe veículo com esta placa. Passe allowDuplicatePlate=true para cadastrar mesmo assim.",
        );
      }
    }

    const body = this.buildVehicleSaveBody(merged, bootstrap);
    const result = await this.postForm<ApiEnvelope<unknown>>("/Veiculo/Salvar", body);
    let vehicleId = parseVehicleIdFromRedirect(result.RedirectUrl);
    const plate = merged.plate ? normalizePlate(merged.plate) : undefined;

    if (result.Success && plate && !vehicleId) {
      const found = await this.searchVehicles(plate.replace("-", ""), 1);
      const hit =
        found.find((v) => normalizePlate(v.text).includes(normalizePlate(plate))) || found[0];
      if (hit?.id) vehicleId = Number(hit.id) || undefined;
    }

    return {
      ...result,
      vehicleId,
      plate,
      filledFromPlate,
    };
  }

  async ativarAnuncioSite(vehicleId: number): Promise<unknown> {
    return this.postJson<unknown>(`/veiculo/AtivarAnuncioSite/${vehicleId}`);
  }

  async pausarAnuncioSite(vehicleId: number): Promise<unknown> {
    return this.postJson<unknown>(`/veiculo/PausarAnuncioSite/${vehicleId}`);
  }

  async listarDocumentosVeiculo(vehicleId: number): Promise<DocumentoVeiculo[]> {
    const response = await this.request(`/DocumentoVeiculo/GetByVeiculo?idVeiculo=${vehicleId}`, {
      headers: { Accept: "text/html, */*; q=0.01" } as Record<string, string>,
    });
    const html = await response.text();
    const docs: DocumentoVeiculo[] = [];
    for (const rowMatch of html.matchAll(/<tr[^>]*data-id="(\d+)"[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const id = rowMatch[1];
      const cells = Array.from(rowMatch[2].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi), (c) => stripTags(decodeHtml(c[1])).trim());
      const pdfMatch = rowMatch[2].match(/href="([^"]*\.pdf[^"]*)"/i);
      docs.push({
        id,
        descricao: cells[0] ?? "",
        tipo: cells[1] ?? "",
        inseridoEm: cells[2] ?? "",
        inseridoPor: cells[3] ?? "",
        urlVisualizacao: pdfMatch?.[1] ?? null,
      });
    }
    return docs;
  }

  async salvarDocumentoVeiculo(params: {
    vehicleId: number;
    descricao: string;
    tipoDocumento: "Outros" | "Entrada" | "Saida";
    fileBuffer?: Buffer;
    fileName?: string;
    mimeType?: string;
  }): Promise<ApiEnvelope<unknown>> {
    const form = new UndiciFormData();
    form.append("Codigo", "0");
    form.append("idVeiculo", String(params.vehicleId));
    form.append("Descricao", params.descricao);
    form.append("TipoDocumento", params.tipoDocumento);
    if (params.fileBuffer && params.fileName) {
      const mime = params.mimeType ?? guessMimeFromFilename(params.fileName);
      form.append("file", new Blob([params.fileBuffer], { type: mime }), params.fileName);
    }
    return this.postMultipart<ApiEnvelope<unknown>>("/DocumentoVeiculo/Salvar?Length=16", form);
  }
}

async function main(): Promise<void> {
  const client = new AutoCertoClient();

  const [summary, accounts, paymentMethods, incomeCategories, expenseCategories] = await Promise.all([
    client.getSummary(),
    client.getAccounts(),
    client.getPaymentMethods(),
    client.getFormCategories(1),
    client.getFormCategories(2),
  ]);

  console.log("Resumo financeiro:", JSON.stringify(summary.Obj, null, 2));
  console.log("Contas:", JSON.stringify(accounts, null, 2));
  console.log("Formas de pagamento:", JSON.stringify(paymentMethods, null, 2));
  console.log(`Categorias receita: ${incomeCategories.length}; categorias despesa: ${expenseCategories.length}`);

  const [vehicles, clients, employees] = await Promise.all([
    client.searchVehicles("AAA-1234", 1),
    client.searchClientsOrSuppliers("PPL"),
    client.searchEmployees("ANA"),
  ]);
  console.log("Veículos:", JSON.stringify(vehicles));
  console.log("Clientes/fornecedores:", JSON.stringify(clients.slice(0, 5)));
  console.log("Funcionários:", JSON.stringify(employees));

  const search = await client.searchTransactions({
    type: 1,
    startDate: "01/11/2026",
    endDate: "23/11/2026",
    length: 10,
  });

  console.log(`Transações encontradas: ${search.total}`);
  for (const row of search.rows.slice(0, 5)) {
    console.log(JSON.stringify({
      id: row.id,
      dueDate: row.dueDate,
      description: row.description,
      category: row.category,
      amount: row.amount,
      paid: row.paid,
    }));
  }

  console.log("Mutations disponíveis: saveTransaction, updateTransactionFromForm, deleteTransaction");
}

const isDirectRun =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
