/**
 * Leitura do módulo ADMINISTRATIVO do AutoCerto (estoque, detalhe/fotos, acessos, integrador,
 * log de alterações, clientes). SOMENTE LEITURA: toda chamada passa por readonly_probe.ts
 * (GET + as duas pesquisas POST da lista fechada). Contratos: ENDPOINTS_ADMIN_LEADS.md.
 *
 * Dados pessoais: não retorna e-mail de login de portais (Integracao/*) nem credenciais.
 */
import { decodeHtml, getAttr, parseBrazilianNumber, parseFormFields, stripTags } from "./api_client.ts";
import { buildQuery, parseJsonResponse } from "./leads_client.ts";
import { probeGet, probeRequest } from "./readonly_probe.ts";

const ID_RE = /^\d{1,12}$/;

function assertId(id: string | number, what = "id"): string {
  const s = String(id).trim();
  if (!ID_RE.test(s)) throw new Error(`${what} inválido (esperado número): ${String(id).slice(0, 20)}`);
  return s;
}

async function getHtml(path: string, ajax = false): Promise<string> {
  const r = await probeGet(path, { ajax });
  if (r.status !== 200) throw new Error(`${path.split("?")[0]}: HTTP ${r.status}`);
  return r.body;
}

function parseEmbeddedJson<T>(html: string, id: string): T | undefined {
  const m = html.match(new RegExp(`<script[^>]*id="${id}"[^>]*>([\\s\\S]*?)</script>`, "i"));
  if (!m) return undefined;
  try {
    return JSON.parse(m[1]) as T;
  } catch {
    return undefined;
  }
}

// ───────────────────────── Estoque ─────────────────────────

export type StatusEstoque = 0 | 1 | 3; // 0 = todos, 1 = ativos, 3 = inativos

export interface EstoqueParams {
  status?: StatusEstoque;
  busca?: string;
  placa?: string;
  anoDe?: number;
  anoAte?: number;
  precoDe?: number;
  precoAte?: number;
  /** Ordenação (parâmetro sortOrder do sistema). */
  sortOrder?: number;
  /** Teto de páginas (a listagem hoje cabe numa página). */
  maxPaginas?: number;
}

interface AcEgPortal {
  id: number;
  nome: string;
  anuncios?: number;
  total?: number;
  desat?: number;
  planos?: { c: string; d?: string; uso: number; tot: number; disp: number }[];
  [k: string]: unknown;
}

interface AcEgDados {
  portais?: AcEgPortal[];
  veiculos?: Record<string, { site?: string; celulas?: Record<string, Record<string, unknown>>; [k: string]: unknown }>;
  [k: string]: unknown;
}

export interface VeiculoEstoque {
  id: string;
  veiculo: string;
  ano: string;
  versao: string;
  placa: string;
  noSite: boolean;
  statusSite: string;
  diasEmEstoque: number | null;
  precoSite: number | null;
  precoClassificados: number | null;
  ultimaModificacao: string | null;
  foto: string | null;
  urlSite: string | null;
  /** Estado por portal (chave = nome do portal; valor = célula bruta do sistema). */
  portais: Record<string, Record<string, unknown>>;
}

export interface PortalResumo {
  id: number;
  nome: string;
  anuncios?: number;
  total?: number;
  desativados?: number;
  planos?: { plano: string; emUso: number; limite: number; disponivel: number }[];
}

function parseEstoqueRows(html: string, dados: AcEgDados | undefined): VeiculoEstoque[] {
  const nomePortal = new Map<string, string>((dados?.portais ?? []).map((p) => [String(p.id), p.nome]));
  const out: VeiculoEstoque[] = [];
  for (const m of html.matchAll(/<tr[^>]*data-eg-veiculo="(\d+)"[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const [, id, row] = m;
    const titleAttrs = row.match(/<a\s([^>]*ac-vtitle[^>]*)>([\s\S]*?)<\/a>/i);
    const titleAttr = titleAttrs ? decodeHtml(getAttr(titleAttrs[1], "title") ?? "") : "";
    const inner = titleAttrs?.[2] ?? "";
    const strong = inner.match(/<strong>([\s\S]*?)<span>([\s\S]*?)<\/span>\s*<\/strong>/i);
    const versao = inner.match(/<\/strong>\s*<span>([\s\S]*?)<\/span>/i)?.[1] ?? "";
    const preco = (kind: string): number | null => {
      const v = row.match(new RegExp(`data-eg-preco="${kind}"[^>]*data-valor="([\\d.]+)"`, "i"))?.[1];
      return v === undefined ? null : Number(v);
    };
    const site = row.match(/<button[^>]*class="ac-site([^"]*)"[^>]*data-eg-site="(\d)"[^>]*>([\s\S]*?)<\/button>/i);
    const dias = row.match(/ac-days-pill[^"]*">\s*(\d+)/i)?.[1];
    const celulas = dados?.veiculos?.[id]?.celulas ?? {};
    const portais: Record<string, Record<string, unknown>> = {};
    for (const [pid, cel] of Object.entries(celulas)) portais[nomePortal.get(pid) ?? `portal_${pid}`] = cel;
    out.push({
      id,
      veiculo: strong ? stripTags(strong[1]) : "",
      ano: strong ? stripTags(strong[2]) : "",
      versao: stripTags(versao),
      placa: stripTags(row.match(/class="ac-plate"[^>]*>([\s\S]*?)<\/span>/i)?.[1] ?? ""),
      noSite: site ? /is-on/.test(site[1]) : false,
      statusSite: site ? stripTags(site[3]) : "",
      diasEmEstoque: dias ? Number(dias) : null,
      precoSite: preco("site"),
      precoClassificados: preco("classificados"),
      ultimaModificacao: titleAttr.match(/(\d{2}\/\d{2}\/\d{4})\s+\S+\s+(\d{2}:\d{2})/)?.slice(1, 3).join(" ") ?? null,
      foto: row.match(/<img[^>]*src="([^"]+)"/i)?.[1] ?? null,
      urlSite: typeof dados?.veiculos?.[id]?.site === "string" ? (dados.veiculos[id].site as string) : null,
      portais,
    });
  }
  return out;
}

function portaisResumo(dados: AcEgDados | undefined): PortalResumo[] {
  // Descarta cred/dest/logo (podem conter login de portal).
  return (dados?.portais ?? []).map((p) => ({
    id: p.id,
    nome: p.nome,
    anuncios: p.anuncios,
    total: p.total,
    desativados: p.desat,
    planos: p.planos?.map((x) => ({ plano: x.c, emUso: x.uso, limite: x.tot, disponivel: x.disp })),
  }));
}

/** Lista o estoque (GET /Veiculo/ObterVeiculosAjax), paginando até acabar. */
export async function listarEstoque(
  p: EstoqueParams = {},
): Promise<{ total: number; veiculos: VeiculoEstoque[]; portais: PortalResumo[]; paginasLidas: number; truncado: boolean }> {
  const max = Math.max(1, Math.min(p.maxPaginas ?? 5, 20));
  const vistos = new Map<string, VeiculoEstoque>();
  let portais: PortalResumo[] = [];
  let pagina = 1;
  let truncado = false;
  for (; pagina <= max; pagina++) {
    const html = await getHtml(
      "/Veiculo/ObterVeiculosAjax" +
        buildQuery({
          Status: p.status ?? 0,
          BuscaRapida: p.busca,
          Placa: p.placa,
          AnoDe: p.anoDe,
          AnoAte: p.anoAte,
          PrecoDe: p.precoDe,
          PrecoAte: p.precoAte,
          sortOrder: p.sortOrder,
          page: pagina,
        }),
      true,
    );
    const dados = parseEmbeddedJson<AcEgDados>(html, "acEgDados");
    if (pagina === 1) portais = portaisResumo(dados);
    const rows = parseEstoqueRows(html, dados);
    const novos = rows.filter((r) => !vistos.has(r.id));
    for (const r of novos) vistos.set(r.id, r);
    if (rows.length === 0 || novos.length === 0) break;
    if (pagina === max) truncado = true;
  }
  return { total: vistos.size, veiculos: [...vistos.values()], portais, paginasLidas: Math.min(pagina, max), truncado };
}

// ───────────────────────── Detalhe / fotos ─────────────────────────

export interface FotoVeiculo {
  ordem: number;
  idFoto: string;
  tipo: string;
  selo: string;
  url: string;
  capa: boolean;
}

export interface DetalheVeiculo {
  id: string;
  dados: Record<string, unknown> | undefined;
  campos: Record<string, string | number>;
  selecionados: Record<string, string>;
  opcionais: { id: string; nome: string }[];
  fotos: FotoVeiculo[];
}

const CAMPOS_TECNICOS = new Set([
  "files[]", "folderTemp", "fotosDel", "posicoes", "alteracaoFoto", "paginaRetorno", "opcionais",
  "acCvPortalObModo", "acCvPortalPrModo", "codigoAvaliacaoVeiculo",
]);
const CAMPOS_MONETARIOS = new Set(["Preco", "PrecoClassificados"]);

function selectedLabels(html: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of html.matchAll(/<select[^>]*name="([^"]+)"[^>]*>([\s\S]*?)<\/select>/gi)) {
    const opt = m[2].match(/<option[^>]*selected[^>]*>([\s\S]*?)<\/option>/i);
    if (opt) out[m[1]] = stripTags(opt[1]);
  }
  return out;
}

export function parseFotos(html: string): FotoVeiculo[] {
  const ul = html.match(/<ul[^>]*id="acCvFotoLista"[^>]*>([\s\S]*?)<\/ul>/i)?.[1] ?? "";
  const fotos: FotoVeiculo[] = [];
  for (const m of ul.matchAll(/<li\s([^>]*ac-cv-ph[^>]*)>([\s\S]*?)<\/li>/gi)) {
    const url = m[2].match(/<img[^>]*src="([^"]+)"/i)?.[1];
    if (!url) continue;
    fotos.push({
      ordem: fotos.length + 1,
      idFoto: getAttr(m[1], "data-id") ?? "",
      tipo: getAttr(m[1], "data-tipo") ?? "",
      selo: getAttr(m[1], "data-selo") ?? "",
      url,
      capa: fotos.length === 0,
    });
  }
  return fotos;
}

/** GET /Veiculo/Editar/{id}: só LÊ o formulário (não envia nada). */
export async function detalheVeiculo(id: string | number): Promise<DetalheVeiculo> {
  const vid = assertId(id, "id do veículo");
  const html = await getHtml(`/Veiculo/Editar/${vid}`);
  if (!/acCvFotoLista|acCvDadosJson/.test(html)) throw new Error(`Veículo ${vid}: tela de edição não reconhecida (sessão/ID?)`);
  const campos: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(parseFormFields(html))) {
    if (CAMPOS_TECNICOS.has(k)) continue;
    campos[k] = CAMPOS_MONETARIOS.has(k) || k === "kilometragem" ? parseBrazilianNumber(v) : v;
  }
  const opcionais: { id: string; nome: string }[] = [];
  for (const m of html.matchAll(/<input([^>]*name="opcionais"[^>]*)\/?>\s*<span>([\s\S]*?)<\/span>/gi)) {
    if (/\bchecked\b/i.test(m[1])) opcionais.push({ id: getAttr(m[1], "value") ?? "", nome: stripTags(m[2]) });
  }
  return {
    id: vid,
    dados: parseEmbeddedJson<Record<string, unknown>>(html, "acCvDadosJson"),
    campos,
    selecionados: selectedLabels(html),
    opcionais,
    fotos: parseFotos(html),
  };
}

export async function fotosVeiculo(id: string | number): Promise<{ id: string; total: number; fotos: FotoVeiculo[] }> {
  const vid = assertId(id, "id do veículo");
  const fotos = parseFotos(await getHtml(`/Veiculo/Editar/${vid}`));
  return { id: vid, total: fotos.length, fotos };
}

// ───────────────────────── Acessos ao anúncio no site ─────────────────────────

export interface AcessosSite {
  id: string;
  veiculo: string;
  totalUltimos7Dias: number | null;
  mediaPorDia: number | null;
  melhorDia: string | null;
  porDia: { dia: string; acessos: number }[];
}

/** GET /Veiculo/GraficoAcesso/{id} (modal HTML do gráfico de acessos). */
export async function acessosSite(id: string | number): Promise<AcessosSite> {
  const vid = assertId(id, "id do veículo");
  const html = await getHtml(`/Veiculo/GraficoAcesso/${vid}`, true);
  const aria = decodeHtml(html.match(/class="ac-acc-chart"[^>]*aria-label="([^"]*)"/i)?.[1] ?? "");
  const porDia = [...aria.matchAll(/(\d{2}\/\d{2})\s+(\d+)/g)].map((m) => ({ dia: m[1], acessos: Number(m[2]) }));
  const total = html.match(/<strong>(\d+)<\/strong>\s*acessos/i)?.[1];
  const media = html.match(/M[ée]dia de ([\d.,]+)/i)?.[1];
  return {
    id: vid,
    veiculo: stripTags(html.match(/class="ac-modal-sub"[^>]*>([\s\S]*?)<\/p>/i)?.[1] ?? ""),
    totalUltimos7Dias: total ? Number(total) : null,
    mediaPorDia: media ? parseBrazilianNumber(media) : null,
    melhorDia: stripTags(html.match(/mais acessos em ([^<]*)/i)?.[1] ?? "") || null,
    porDia,
  };
}

// ───────────────────────── Integrador (resumo) ─────────────────────────

export interface IntegradorResumo {
  kpis: { indicador: string; valor: string; detalhe: string }[];
  planosPorPortal: { portal: string; resumo: string; planos: { plano: string; uso: string; limite: string }[] }[];
  portaisDaListagem: PortalResumo[];
}

/** KPIs e planos do relatório de integração (sem logins de portal). */
export async function integradorResumo(): Promise<IntegradorResumo> {
  const [rel, est] = await Promise.all([
    getHtml("/Relatorio/PesquisarRelatorioIntegracao", true),
    getHtml("/Veiculo/ObterVeiculosAjax" + buildQuery({ Status: 0, page: 1 }), true),
  ]);
  const kpis = [...rel.matchAll(/<div class="ac-vk[^"]*">([\s\S]*?)<\/div>/gi)].map((m) => ({
    indicador: stripTags(m[1].match(/ac-vk-l">([\s\S]*?)<\/span>/i)?.[1] ?? ""),
    valor: stripTags(m[1].match(/ac-vk-v">([\s\S]*?)<\/strong>/i)?.[1] ?? ""),
    detalhe: stripTags(m[1].match(/ac-vk-s">([\s\S]*?)<\/span>/i)?.[1] ?? ""),
  }));
  const planosPorPortal = [...rel.matchAll(/<tbody class="ac-pp-grupo">([\s\S]*?)<\/tbody>/gi)].map((g) => {
    const portal = stripTags(g[1].match(/ac-pp-name">([\s\S]*?)<\/span>/i)?.[1] ?? "");
    const resumo = stripTags(g[1].match(/ac-pp-tot[^>]*>([\s\S]*?)<\/span>\s*<\/th>/i)?.[1] ?? "");
    const planos = [...g[1].matchAll(/<td class="ac-pp-plan">([\s\S]*?)<\/td>[\s\S]*?<strong>(\d+)<\/strong>\s*<span class="ac-mut">de ([\d.]+)<\/span>/gi)].map(
      (p) => ({ plano: stripTags(p[1]), uso: p[2], limite: p[3] }),
    );
    return { portal, resumo, planos };
  });
  return { kpis, planosPorPortal, portaisDaListagem: portaisResumo(parseEmbeddedJson<AcEgDados>(est, "acEgDados")) };
}

// ───────────────────────── Log de alterações (POST de pesquisa) ─────────────────────────

export interface LogParams {
  /** YYYY-MM-DD. Padrão: últimos 30 dias. Janela máxima do sistema: 6 meses. */
  dataInicial?: string;
  dataFinal?: string;
  area?: string;
  usuario?: string;
  acao?: string;
  busca?: string;
  unidade?: string[];
  maxPaginas?: number;
}

export interface LogItem {
  data: string;
  hora: string;
  usuario: string;
  unidade: string;
  tipo: "cadastro" | "edição" | "exclusão" | "outro";
  acao: string;
  descricao: string;
  placa: string | null;
  veiculoId: string | null;
  area: string;
  observacao: string;
}

const TIPO_LOG: Record<string, LogItem["tipo"]> = { "1": "cadastro", "2": "edição", "3": "exclusão" };

function isoDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** POST /LogSistema/Consultar (pesquisa; só lê). Páginas de 50, `pagina` começa em 0. */
export async function historicoAlteracoes(p: LogParams = {}): Promise<{ itens: LogItem[]; paginasLidas: number; truncado: boolean; periodo: string }> {
  const hoje = new Date();
  const ini = p.dataInicial ?? isoDay(new Date(hoje.getTime() - 30 * 86_400_000));
  const fim = p.dataFinal ?? isoDay(hoje);
  const re = /^\d{4}-\d{2}-\d{2}$/;
  if (!re.test(ini) || !re.test(fim)) throw new Error("datas devem ser YYYY-MM-DD");
  if (fim < ini) throw new Error("dataFinal anterior à dataInicial");
  if ((Date.parse(fim) - Date.parse(ini)) / 86_400_000 > 186) throw new Error("período máximo do sistema: 6 meses");

  const max = Math.max(1, Math.min(p.maxPaginas ?? 3, 20));
  const itens: LogItem[] = [];
  let pagina = 0;
  let truncado = false;
  for (; pagina < max; pagina++) {
    const form = new URLSearchParams();
    form.append("area", p.area ?? "");
    form.append("usuario", p.usuario ?? "");
    form.append("acao", p.acao ?? "");
    form.append("busca", p.busca ?? "");
    for (const u of p.unidade ?? []) form.append("unidade", u);
    form.append("dataInicial", ini);
    form.append("dataFinal", fim);
    form.append("pagina", String(pagina));
    const r = await probeRequest("POST", "/LogSistema/Consultar", { form });
    const j = parseJsonResponse<{ Success?: boolean; Message?: string; Itens?: Record<string, unknown>[] }>(r, "/LogSistema/Consultar");
    if (j.Success === false) throw new Error(`/LogSistema/Consultar: ${j.Message ?? "Success=false"}`);
    const lote = j.Itens ?? [];
    for (const i of lote) {
      const descricao = decodeHtml(String(i.Descricao ?? ""));
      itens.push({
        data: String(i.Data ?? i.Dia ?? ""),
        hora: String(i.Hora ?? ""),
        usuario: String(i.NomeUsuario ?? ""),
        unidade: String(i.Unidade ?? ""),
        tipo: TIPO_LOG[String(i.Tipo)] ?? "outro",
        acao: String(i.Acao ?? ""),
        descricao,
        placa: descricao.match(/\(([A-Z]{3}-?\d[A-Z0-9]\d{2})\)\s*$/i)?.[1] ?? null,
        veiculoId: i.Veiculo ? String(i.Veiculo) : null,
        area: String(i.Area ?? ""),
        observacao: decodeHtml(String(i.Observacao ?? "")),
      });
    }
    if (lote.length < 50) break;
    if (pagina === max - 1) truncado = true;
  }
  return { itens, paginasLidas: Math.min(pagina + 1, max), truncado, periodo: `${ini}..${fim}` };
}

// ───────────────────────── Clientes (POST de pesquisa) ─────────────────────────

export interface ClientesParams {
  busca?: string;
  /** 0 = todos, 1 = cliente, 2 = fornecedor. */
  tipoCadastro?: 0 | 1 | 2;
  cidade?: string;
}

/** POST /Cliente/Pesquisar?Length=7 (pesquisa; só lê). Devolve o HTML bruto para análise. */
export async function clientesPesquisarHtml(p: ClientesParams = {}): Promise<string> {
  const form = new URLSearchParams();
  form.append("buscaRapida", p.busca ?? "");
  form.append("tipoCadastro", String(p.tipoCadastro ?? 0));
  form.append("cidade", p.cidade ?? "");
  const r = await probeRequest("POST", "/Cliente/Pesquisar?Length=7", { form });
  if (r.status !== 200) throw new Error(`/Cliente/Pesquisar: HTTP ${r.status}`);
  return r.body;
}

export interface ClienteLinha {
  id: string;
  nome: string;
  aniversario: string;
  cidade: string;
  uf: string;
  temEmail: boolean;
  temTelefone: boolean;
  temCpfCnpj: boolean;
  /** Só preenchidos com incluirContato=true. */
  email?: string;
  telefone?: string;
  telefone2?: string;
  cpfCnpj?: string;
  endereco?: string;
}

/** Colunas da tabela de clientes (a 1ª é o menu de ações, de onde sai o id). */
const COL_CLIENTE = { nome: 1, email: 2, tel: 3, tel2: 4, aniversario: 5, cpf: 6, endereco: 8, numero: 9, complemento: 10, bairro: 11, cidade: 12, uf: 13 } as const;

/** Extrai as linhas da tabela de clientes (a página repete a tabela escondida; só conta quem tem /Cliente/Detalhes/{id}). */
export function parseClientesHtml(html: string, incluirContato = false): ClienteLinha[] {
  const out: ClienteLinha[] = [];
  const seen = new Set<string>();
  for (const m of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const id = /\/Cliente\/Detalhes\/(\d+)/.exec(m[1])?.[1];
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const tds = [...m[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((t) => decodeHtml(stripTags(t[1])).trim());
    const c = (i: number): string => tds[i] ?? "";
    const linha: ClienteLinha = {
      id,
      nome: c(COL_CLIENTE.nome),
      aniversario: c(COL_CLIENTE.aniversario),
      cidade: c(COL_CLIENTE.cidade),
      uf: c(COL_CLIENTE.uf),
      temEmail: c(COL_CLIENTE.email) !== "",
      temTelefone: c(COL_CLIENTE.tel) !== "" || c(COL_CLIENTE.tel2) !== "",
      temCpfCnpj: c(COL_CLIENTE.cpf) !== "",
    };
    if (incluirContato) {
      linha.email = c(COL_CLIENTE.email);
      linha.telefone = c(COL_CLIENTE.tel);
      linha.telefone2 = c(COL_CLIENTE.tel2);
      linha.cpfCnpj = c(COL_CLIENTE.cpf);
      linha.endereco = [c(COL_CLIENTE.endereco), c(COL_CLIENTE.numero), c(COL_CLIENTE.complemento), c(COL_CLIENTE.bairro)].filter(Boolean).join(", ");
    }
    out.push(linha);
  }
  return out;
}

/**
 * Pesquisa de clientes (somente leitura). Por padrão NÃO devolve e-mail/telefone/CPF (só flags de
 * existência); use incluirContato=true quando o dado de contato for realmente necessário.
 */
export async function clientesPesquisar(
  p: ClientesParams & { limite?: number; incluirContato?: boolean } = {},
): Promise<{ total: number; retornados: number; clientes: ClienteLinha[] }> {
  const limite = Math.max(1, Math.min(p.limite ?? 50, 500));
  const todos = parseClientesHtml(await clientesPesquisarHtml(p), p.incluirContato ?? false);
  return { total: todos.length, retornados: Math.min(todos.length, limite), clientes: todos.slice(0, limite) };
}
