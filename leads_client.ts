/**
 * Leitura de LEADS do AutoCerto (somente leitura).
 *
 * Toda chamada passa por readonly_probe.ts (GET-only + lista fechada de POSTs de pesquisa).
 * NÃO abre detalhe/conversa de lead (/Lead/Aberto|Conversa|Detalhes), que pode marcar o
 * lead como lido, e NÃO exporta (ConsultaExportar). Contratos: ENDPOINTS_ADMIN_LEADS.md §1.
 */
import { probeGet, type ProbeResponse } from "./readonly_probe.ts";

export type Scalar = string | number | boolean | undefined | null;
export type Query = Record<string, Scalar | Scalar[]>;

/** Monta query string. Arrays viram chaves repetidas (jQuery traditional:true); vazios são omitidos. */
export function buildQuery(params: Query): string {
  const usp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    const list = Array.isArray(v) ? v : [v];
    for (const item of list) {
      if (item === undefined || item === null || item === "") continue;
      usp.append(k, String(item));
    }
  }
  const s = usp.toString();
  return s ? `?${s}` : "";
}

/** Converte a resposta em JSON ou explica por que não é JSON (HTML de login, 500, etc.). */
export function parseJsonResponse<T>(r: ProbeResponse, what: string): T {
  if (r.status !== 200) throw new Error(`${what}: HTTP ${r.status}`);
  try {
    return JSON.parse(r.body) as T;
  } catch {
    throw new Error(`${what}: resposta não é JSON (${r.contentType || "sem content-type"}, ${r.body.length} bytes)`);
  }
}

async function getJson<T>(path: string, params: Query = {}): Promise<T> {
  return parseJsonResponse<T>(await probeGet(path + buildQuery(params), { ajax: true }), path);
}

export interface LeadEnvelope {
  ok: boolean;
  mensagem: string | null;
  [k: string]: unknown;
}

export const LEAD_PASTAS = [
  "pend", "semv", "semapoio", "pri", "and", "atr", "ag", "agatr", "aghoje", "agfut", "aprov", "todos", "hoje",
] as const;
export type LeadPasta = (typeof LEAD_PASTAS)[number];

export interface ListaPaginaParams {
  pasta: LeadPasta;
  busca?: string;
  vendedores?: string[];
  midias?: string[];
  temperaturas?: string[];
  marcadores?: string[];
  equipe?: string;
  pagina?: number;
  ordem?: number;
}

export interface ConsultaParams {
  /** YYYY-MM-DD (o sistema só consulta os últimos 6 meses). */
  dataInicial: string;
  dataFinal: string;
  pagina?: number;
  status?: string[];
  vendedor?: string[];
  apoio?: string[];
  midia?: string[];
  situacao?: string[];
  temperatura?: string[];
  marcador?: string[];
  agendamento?: string;
  passouPelaIa?: string;
  nome?: string;
  telefone?: string;
  email?: string;
  cpf?: string;
  veiculo?: string;
  numeroProposta?: string;
  interesse?: string;
  loja?: string;
  ordem?: string;
  crescente?: boolean;
}

/** Contadores das pastas do gerenciador (Pendentes, Andamento, Agendados, Todos...). */
export function leadsContadores(): Promise<LeadEnvelope> {
  return getJson("/Lead/ListaContadores");
}

/** Cards de uma pasta do gerenciador (25 por página). */
export function leadsListaPagina(p: ListaPaginaParams): Promise<LeadEnvelope> {
  if (!LEAD_PASTAS.includes(p.pasta)) throw new Error(`Pasta inválida: ${p.pasta}. Use: ${LEAD_PASTAS.join(", ")}`);
  return getJson("/Lead/ListaPagina", {
    pasta: p.pasta,
    busca: p.busca,
    vendedores: p.vendedores,
    midias: p.midias,
    temperaturas: p.temperaturas,
    marcadores: p.marcadores,
    equipe: p.equipe,
    pagina: p.pagina ?? 1,
    ordem: p.ordem,
  });
}

/** Consulta (equivalente ao payload do webhook, retroativa, máx. 6 meses). */
export function leadsConsulta(p: ConsultaParams): Promise<LeadEnvelope> {
  const { crescente, pagina, ...rest } = p;
  return getJson("/Lead/ConsultaPagina", {
    ...rest,
    pagina: pagina ?? 1,
    crescente: crescente === undefined ? undefined : crescente ? "true" : "false",
  });
}

/** Percorre a Consulta página a página (temMais) com teto de páginas, devolvendo as linhas juntas. */
export async function leadsConsultaTodas(
  p: Omit<ConsultaParams, "pagina">,
  maxPaginas = 10,
): Promise<{ leads: Record<string, unknown>[]; total: unknown; paginasLidas: number; truncado: boolean }> {
  const leads: Record<string, unknown>[] = [];
  let total: unknown;
  let pagina = 1;
  let temMais = false;
  for (; pagina <= maxPaginas; pagina++) {
    const r = await leadsConsulta({ ...p, pagina });
    if (!r.ok) throw new Error(`Lead/ConsultaPagina: ${r.mensagem ?? "ok=false"}`);
    leads.push(...((r.leads as Record<string, unknown>[] | undefined) ?? []));
    total = r.total;
    temMais = Boolean(r.temMais);
    if (!temMais) break;
  }
  return { leads, total, paginasLidas: Math.min(pagina, maxPaginas), truncado: temMais };
}

/** Busca de clientes/leads por nome (mínimo 2 letras). */
export function leadsConsultaClientes(busca: string, pagina = 1): Promise<LeadEnvelope> {
  if (busca.trim().length < 2) throw new Error("busca precisa de ao menos 2 caracteres");
  return getJson("/Lead/ConsultaClientes", { busca, pagina });
}

export interface LeadCatalogos {
  midias: unknown;
  subStatus: unknown;
  vendedores: unknown;
  marcadores: unknown;
  interesses: unknown;
  kanbanColunas: unknown;
}

/** Catálogos usados pelos filtros (mídias/origens, sub-status, vendedores, marcadores, interesses, colunas do kanban). */
export async function leadsCatalogos(): Promise<LeadCatalogos> {
  const [midias, subStatus, vendedores, marcadores, interesses, kanbanColunas] = await Promise.all([
    getJson("/Administrativo/ObterMidias"),
    getJson("/Lead/ObterSubStatus", { finalizado: "false" }),
    getJson("/Usuario/ObterVendedoresLead", { id: 0 }),
    getJson("/Lead/MarcadoresDaLoja"),
    getJson("/Lead/ObterLeadInteresseSelectObject"),
    getJson("/Lead/KanbanColunas"),
  ]);
  return { midias, subStatus, vendedores, marcadores, interesses, kanbanColunas };
}

/**
 * ÚNICA forma de lead que as tools devolvem (decisão do dono do sistema): nome, telefone,
 * veículo de interesse, data e horário em que o lead chegou. CPF, e-mail, telefone 2, responsável,
 * status, mídia, mensagens etc. nunca saem daqui.
 */
export interface LeadResumo {
  nome: string | null;
  telefone: string | null;
  veiculoInteresse: string | null;
  /** YYYY-MM-DD (horário local do AutoCerto) */
  dataLead: string | null;
  /** HH:MM:SS */
  horaLead: string | null;
}

function texto(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s === "" ? null : s;
}

/** "2026-11-27T14:35:12.123" → data e hora separadas; formato inesperado vai inteiro em `data`. */
export function separarDataHora(v: unknown): { data: string | null; hora: string | null } {
  const s = texto(v);
  if (!s) return { data: null, hora: null };
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})/.exec(s);
  return m ? { data: m[1], hora: m[2] } : { data: s, hora: null };
}

/**
 * Aceita as três formas de linha que o AutoCerto devolve: Consulta (Veiculo), card da lista (Carro)
 * e busca de clientes (UltimoVeiculo/UltimaData). Só copia os cinco campos permitidos.
 */
export function resumirLead(row: Record<string, unknown>): LeadResumo {
  const { data, hora } = separarDataHora(row.DataLead ?? row.UltimaData);
  return {
    nome: texto(row.Nome),
    telefone: texto(row.Telefone),
    veiculoInteresse: texto(row.Veiculo ?? row.Carro ?? row.UltimoVeiculo),
    dataLead: data,
    horaLead: hora,
  };
}

export function resumirLeads(rows: unknown): LeadResumo[] {
  return Array.isArray(rows) ? rows.map((r) => resumirLead(r as Record<string, unknown>)) : [];
}
