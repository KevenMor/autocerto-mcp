/**
 * Informações de Entrada do veículo (compra): valor pago ao antigo proprietário e
 * "Forma de Pagamento (Desmembramento do Pagamento)".
 *
 * Fluxo mapeado por RAE (modal "Informações de Entrada" no detalhe do veículo):
 *   GET  /Administrativo/AdicionarInformacaoCompra/{idVeiculo}                 → JSON { Obj: <html do modal> }
 *   GET  /Administrativo/ObterFormaPagamentoCompra?id={transacaoId}&idVeiculo= → HTML (tabela + total)
 *   GET  /Administrativo/NovaFormaPagamentoCompra?id={transacaoId}&idVeiculo=  → HTML (modal de nova linha)
 *   POST /Administrativo/SalvarFormaPagamentoCompra?Length=14                  → adiciona linha
 *   POST /Administrativo/ExcluirItemFormaPagamentoCompra/{itemId}              → remove linha
 *   POST /Administrativo/SalvarInformacaoCompra?Length=14                      → salva o modal (valor, km, obs…)
 *   GET  /Financeiro/ObterFormadePagamento/2                                   → catálogo de formas
 *
 * ATENÇÃO: os GETs foram verificados; os corpos dos POSTs foram inferidos do HTML/JS do portal
 * e AINDA NÃO foram executados em produção. Por isso todas as escritas têm `dryRun` ligado por
 * padrão (só monta e devolve o corpo). Passe `dryRun: false` explicitamente para gravar.
 *
 * Login automático: todas as chamadas passam por AutoCertoClient.authedRequest → request() → ensureSession().
 */
import {
  AutoCertoClient,
  decodeHtml,
  getAttr,
  parseBrazilianNumber,
  parseFormFields,
  stripTags,
  type ApiEnvelope,
} from "./api_client.js";

const HTML_ACCEPT = "text/html, */*; q=0.01";
const JSON_ACCEPT = "application/json, text/javascript, */*; q=0.01";
const FORM_CT = "application/x-www-form-urlencoded; charset=UTF-8";

// ───────────────────────── tipos ─────────────────────────

export interface FormaPagamentoCatalogo {
  id: number;
  nome: string;
}

export interface FormaPagamentoItem {
  itemId: number | null;
  formaPagamento: string;
  descricao: string;
  vencimento: string;
  valor: number;
  valorTexto: string;
}

export interface FormasPagamentoCompra {
  transacaoId: number;
  veiculoId: number;
  itens: FormaPagamentoItem[];
  total: number;
}

export interface InformacaoCompra {
  veiculoId: number;
  /** Código da transação de compra ("Codigo" do modal). 0 = ainda sem lançamento de compra. */
  transacaoId: number;
  consignado: boolean | null;
  dataTransacao: string;
  valorCompra: number;
  valorCompraTexto: string;
  quilometragem: string;
  observacao: string;
  observacaoInterna: string;
  numeroCrv: string;
  vendedor: { id: string };
  midia: { id: string };
  cliente: { id: string; nome: string; email: string; rg: string; telefone1: string; telefone2: string; endereco: string };
  clienteCrv: { id: string; nome: string };
  formasPagamento: FormasPagamentoCompra;
  /** valorCompra − soma das linhas (o "Falta Informar" do modal). */
  faltaInformar: number;
}

export interface AddFormaPagamentoInput {
  /** Código da forma (ver compra_formas_catalogo): 1 boleto, 2 cartão crédito, 5 dinheiro, 13 PIX, 8 TED… */
  formaPagamento: number;
  valor: number | string;
  /** yyyy-mm-dd ou dd/MM/yyyy. Omitido = padrão do modal (agora). */
  vencimento?: string;
  descricao?: string;
  /** "LANÇAR A DESPESA NO CONTAS A PAGAR". Padrão = padrão do modal (ligado). */
  exibirFinanceiro?: boolean;
  /** Só cartão (forma 2). Padrão = padrão do modal (ligado). */
  lancarValorAVista?: boolean;
  /** Só boleto (forma 1). Padrão desligado. */
  boletoParcelado?: boolean;
  numeroParcelas?: number;
  valorParcela?: number | string;
  /** Padrão: lido do modal de entrada do veículo. */
  transacaoId?: number;
  /** Padrão true: não grava, só devolve o corpo que seria enviado. */
  dryRun?: boolean;
}

export interface SalvarInformacaoCompraInput {
  valorCompra?: number | string;
  dataTransacao?: string;
  quilometragem?: number | string;
  observacao?: string;
  observacaoInterna?: string;
  numeroCrv?: string;
  consignado?: boolean;
  vendedorId?: number | string;
  midiaId?: number | string;
  clienteId?: number | string;
  clienteCrvId?: number | string;
  /** Padrão true. */
  dryRun?: boolean;
}

export interface DryRunPlan {
  dryRun: true;
  method: "POST";
  url: string;
  body: Record<string, string>;
  avisos: string[];
}

// ───────────────────────── helpers ─────────────────────────

/** 205000 → "205000,00" (formato que o servidor devolve nos inputs). */
export function formatBr(value: number | string): string {
  if (typeof value === "string") {
    const n = parseBrazilianNumber(value);
    return n.toFixed(2).replace(".", ",");
  }
  if (!Number.isFinite(value)) throw new Error(`Valor inválido: ${value}`);
  return value.toFixed(2).replace(".", ",");
}

/** yyyy-mm-dd | dd/MM/yyyy[ HH:mm[:ss]] → dd/MM/yyyy HH:mm:ss */
export function toBrDateTime(input: string): string {
  const s = input.trim();
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/);
  if (iso) return `${iso[3]}/${iso[2]}/${iso[1]} ${iso[4] ?? "00"}:${iso[5] ?? "00"}:${iso[6] ?? "00"}`;
  const br = s.match(/^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}):(\d{2})(?::(\d{2}))?)?$/);
  if (br) return `${br[1]}/${br[2]}/${br[3]} ${br[4] ?? "00"}:${br[5] ?? "00"}:${br[6] ?? "00"}`;
  throw new Error(`Data inválida "${input}". Use yyyy-mm-dd ou dd/MM/yyyy.`);
}

function assertSession(html: string, where: string): void {
  if (html.length < 5000 && /Access Denied|Autenticar|name="Senha"|name="Password"/i.test(html)) {
    throw new Error(`Sessão inválida em ${where} — tente de novo (login automático).`);
  }
}

async function getText(c: AutoCertoClient, path: string, accept = HTML_ACCEPT): Promise<string> {
  const response = await c.authedRequest(path, { headers: { Accept: accept } });
  const text = await response.text();
  assertSession(text, path);
  return text;
}

/** Os modais podem vir como JSON {Obj:"<html>"} ou como HTML cru. */
function unwrapModal(text: string): string {
  const trimmed = text.trim();
  if (trimmed.startsWith("{")) {
    try {
      const json = JSON.parse(trimmed) as { Obj?: unknown; Success?: boolean; Message?: string };
      if (typeof json.Obj === "string") return json.Obj;
      if (json.Success === false) throw new Error(json.Message || "AutoCerto recusou abrir o modal.");
    } catch (e) {
      if (e instanceof SyntaxError) return text;
      throw e;
    }
  }
  return text;
}

async function postFormEnvelope(
  c: AutoCertoClient,
  path: string,
  body?: URLSearchParams,
): Promise<ApiEnvelope<unknown>> {
  const response = await c.authedRequest(path, {
    method: "POST",
    headers: { "Content-Type": FORM_CT, Accept: JSON_ACCEPT },
    body: body ? body.toString() : undefined,
  });
  const text = await response.text();
  try {
    return JSON.parse(text) as ApiEnvelope<unknown>;
  } catch {
    throw new Error(`AutoCerto respondeu algo que não é JSON em ${path}: ${text.slice(0, 300)}`);
  }
}

function textareaValue(html: string, name: string): string {
  const m = html.match(new RegExp(`<textarea\\b[^>]*name="${name}"[^>]*>([\\s\\S]*?)</textarea>`, "i"));
  if (!m) return "";
  return decodeHtml(m[1]).replace(/^\r?\n/, "");
}

/** valor padrão de loadSelect("/url", params, "#Campo", 123, null) — o param pode ter {…} com vírgulas. */
function loadSelectValue(html: string, selector: string): string {
  const re = new RegExp(`loadSelect2?\\([^;]*?["']#${selector}["']\\s*,\\s*([^,\\)]+)`);
  const raw = html.match(re)?.[1]?.trim().replace(/^['"]|['"]$/g, "") ?? "";
  return raw === "null" || raw === "undefined" || raw === "0" ? "" : raw;
}

/** showSelectAutoCompleteMinimumInput(".classe", "/url/", 123, 'Nome (doc)', 3) */
function autoCompleteValue(html: string, cssClass: string): { id: string; nome: string } {
  const re = new RegExp(
    `showSelectAutoCompleteMinimumInput\\(\\s*["']\\.${cssClass}["']\\s*,\\s*["'][^"']*["']\\s*,\\s*(\\d+)\\s*,\\s*(['"])([\\s\\S]*?)\\2`,
  );
  const m = html.match(re);
  if (!m || m[1] === "0") return { id: "", nome: "" };
  return { id: m[1], nome: decodeHtml(m[3]).trim() };
}

function tableRows(html: string): string[] {
  const tbody = html.match(/<tbody[^>]*>([\s\S]*?)<\/tbody>/i)?.[1] ?? "";
  return Array.from(tbody.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi), (m) => m[1]);
}

export function parseFormasPagamentoHtml(html: string, transacaoId: number, veiculoId: number): FormasPagamentoCompra {
  const itens: FormaPagamentoItem[] = [];
  for (const rowHtml of tableRows(html)) {
    const cells = Array.from(rowHtml.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi), (m) => stripTags(m[1]));
    if (cells.length === 0) continue;
    const dataId = rowHtml.match(/data-id\s*=\s*"(\d+)"/i)?.[1];
    // colunas: [ações, Forma de Pagamento, Descrição, Vencimento, Valor]
    const valorTexto = cells[4] ?? "";
    itens.push({
      itemId: dataId ? Number(dataId) : null,
      formaPagamento: cells[1] ?? "",
      descricao: cells[2] ?? "",
      vencimento: cells[3] ?? "",
      valor: parseBrazilianNumber(valorTexto),
      valorTexto,
    });
  }

  // O total vem no data-id (o JS do portal faz .replace(",", ".") e parseFloat) e no texto do <b>.
  const totalTag = html.match(/<b\b[^>]*id="valorTotalItemFormaPagamentoEntrada"[^>]*>([\s\S]*?)<\/b>/i);
  let total = 0;
  if (totalTag) {
    const attr = getAttr(totalTag[0], "data-id");
    const fromAttr = attr !== undefined ? Number.parseFloat(attr.replace(",", ".")) : Number.NaN;
    total = Number.isFinite(fromAttr) ? fromAttr : parseBrazilianNumber(stripTags(totalTag[1]));
  } else {
    total = itens.reduce((s, i) => s + i.valor, 0);
  }
  return { transacaoId, veiculoId, itens, total };
}

// ───────────────────────── leitura (GET) ─────────────────────────

export async function getFormasPagamentoCatalogo(c: AutoCertoClient): Promise<FormaPagamentoCatalogo[]> {
  const text = await getText(c, "/Financeiro/ObterFormadePagamento/2", JSON_ACCEPT);
  let rows: Array<{ Value: string | number; Caption: string }>;
  try {
    rows = JSON.parse(text);
  } catch {
    throw new Error(`Catálogo de formas de pagamento não veio em JSON: ${text.slice(0, 200)}`);
  }
  return rows
    .map((r) => ({ id: Number(r.Value), nome: String(r.Caption).trim() }))
    .filter((r) => Number.isFinite(r.id) && r.id > 0);
}

export async function listFormasPagamentoCompra(
  c: AutoCertoClient,
  vehicleId: number,
  transacaoId: number,
): Promise<FormasPagamentoCompra> {
  const html = await getText(
    c,
    `/Administrativo/ObterFormaPagamentoCompra?id=${transacaoId}&idVeiculo=${vehicleId}`,
  );
  return parseFormasPagamentoHtml(html, transacaoId, vehicleId);
}

interface ModalEntrada {
  html: string;
  fields: Record<string, string>;
}

async function loadModalEntrada(c: AutoCertoClient, vehicleId: number): Promise<ModalEntrada> {
  const text = await getText(c, `/Administrativo/AdicionarInformacaoCompra/${vehicleId}`, JSON_ACCEPT);
  const html = unwrapModal(text);
  if (!/formInformacaoCompra/i.test(html)) {
    throw new Error(
      `Modal "Informações de Entrada" não encontrado para o veículo ${vehicleId} (resposta: ${html.slice(0, 200)}).`,
    );
  }
  const fields = parseFormFields(html);
  fields.Observacao = textareaValue(html, "Observacao");
  fields.ObservacaoInterna = textareaValue(html, "ObservacaoInterna");
  return { html, fields };
}

export async function getInformacaoCompra(c: AutoCertoClient, vehicleId: number): Promise<InformacaoCompra> {
  const { html, fields } = await loadModalEntrada(c, vehicleId);
  const transacaoId = Number(fields.Codigo || 0) || 0;
  const valorCompraTexto = fields.ValorTransacao ?? "0,00";
  const valorCompra = parseBrazilianNumber(valorCompraTexto);

  const formas = await listFormasPagamentoCompra(c, vehicleId, transacaoId);
  const cliente = autoCompleteValue(html, "clienteRevenda");
  const crv = autoCompleteValue(html, "clienteRevendaCRV");
  const consignadoRaw = fields["Veiculo.Consignado"];

  return {
    veiculoId: Number(fields["Veiculo.Codigo"] || vehicleId),
    transacaoId,
    consignado: consignadoRaw === "true" ? true : consignadoRaw === "false" ? false : null,
    dataTransacao: fields.DataTransacao ?? "",
    valorCompra,
    valorCompraTexto,
    quilometragem: fields.Kilometragem ?? "",
    observacao: fields.Observacao ?? "",
    observacaoInterna: fields.ObservacaoInterna ?? "",
    numeroCrv: fields.NumeroCRV ?? "",
    vendedor: { id: loadSelectValue(html, "VendedorCompraVeiculo") },
    midia: { id: loadSelectValue(html, "MidiaCompra") },
    cliente: {
      id: cliente.id,
      nome: cliente.nome,
      email: fields.ClienteRevenda_Email ?? "",
      rg: fields.ClienteRevenda_RG ?? "",
      telefone1: fields.ClienteRevenda_Telefone1 ?? "",
      telefone2: fields.ClienteRevenda_Telefone2 ?? "",
      endereco: fields.ClienteRevenda_Endereco ?? "",
    },
    clienteCrv: crv,
    formasPagamento: formas,
    faltaInformar: Math.round((valorCompra - formas.total) * 100) / 100,
  };
}

// ───────────────────────── escrita (POST) ─────────────────────────

function checkboxDefault(html: string, name: string): boolean {
  const tag = html.match(new RegExp(`<input\\b[^>]*name="${name}"[^>]*>`, "i"))?.[0] ?? "";
  return /\bchecked\b/i.test(tag);
}

function bodyToRecord(body: URLSearchParams): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of body.entries()) out[k] = v;
  return out;
}

export async function addFormaPagamentoCompra(
  c: AutoCertoClient,
  vehicleId: number,
  input: AddFormaPagamentoInput,
): Promise<DryRunPlan | { enviado: ApiEnvelope<unknown>; formasPagamento: FormasPagamentoCompra }> {
  const dryRun = input.dryRun !== false;
  const avisos: string[] = [];

  const valorNum = typeof input.valor === "number" ? input.valor : parseBrazilianNumber(input.valor);
  if (!(valorNum > 0)) throw new Error("valor deve ser maior que zero.");

  const catalogo = await getFormasPagamentoCatalogo(c);
  const forma = catalogo.find((f) => f.id === input.formaPagamento);
  if (!forma) {
    throw new Error(
      `Forma de pagamento ${input.formaPagamento} inexistente. Válidas: ${catalogo.map((f) => `${f.id}=${f.nome}`).join("; ")}`,
    );
  }

  const transacaoId = input.transacaoId ?? Number((await loadModalEntrada(c, vehicleId)).fields.Codigo || 0);
  if (!transacaoId) {
    throw new Error(
      "Este veículo ainda não tem lançamento de compra (Codigo=0). Salve as Informações de Entrada primeiro (veiculo_compra_salvar).",
    );
  }

  const modal = await getText(
    c,
    `/Administrativo/NovaFormaPagamentoCompra?id=${transacaoId}&idVeiculo=${vehicleId}`,
  );
  const defaults = parseFormFields(unwrapModal(modal));

  const exibirFinanceiro = input.exibirFinanceiro ?? checkboxDefault(modal, "isExibirFinanceiro");
  // Esses dois só aparecem no modal para cartão (2) / boleto (1): fora disso não enviamos o flag por padrão.
  const lancarAVista = input.lancarValorAVista ?? (forma.id === 2 && checkboxDefault(modal, "isLancarValoraVista"));
  const boletoParcelado = input.boletoParcelado ?? (forma.id === 1 && checkboxDefault(modal, "isBoletoParcelado"));

  if (exibirFinanceiro) {
    avisos.push("isExibirFinanceiro ligado: gera também a despesa em Contas a Pagar (padrão do modal).");
  }
  if (lancarAVista && forma.id !== 2) {
    avisos.push("isLancarValoraVista só tem efeito para cartão de crédito (2); o portal só mostra para essa forma.");
  }
  if (boletoParcelado && forma.id !== 1) {
    avisos.push("isBoletoParcelado só tem efeito para boleto (1); o portal só mostra para essa forma.");
  }

  const body = new URLSearchParams();
  body.append("Codigo", defaults.Codigo ?? "0");
  body.append("idVeiculo", defaults.idVeiculo || String(vehicleId));
  body.append("DataCadastro", defaults.DataCadastro ?? "");
  body.append("IdTransacaoVeiculo", defaults.IdTransacaoVeiculo || String(transacaoId));
  body.append("DataBaixa", defaults.DataBaixa ?? "");
  body.append("FormaPagamentoTransacaoVeiculo.Codigo", defaults["FormaPagamentoTransacaoVeiculo.Codigo"] ?? "");
  body.append("Descricao", input.descricao ?? "");
  body.append("FormaPagamento.Codigo", String(forma.id));
  body.append("Valor", formatBr(valorNum));
  body.append("DataTransacao", input.vencimento ? toBrDateTime(input.vencimento) : (defaults.DataTransacao ?? ""));
  body.append("NumeroParcelas", String(input.numeroParcelas ?? 0));
  body.append("ValorParcela", input.valorParcela !== undefined ? formatBr(input.valorParcela) : "0");
  // jQuery form plugin: checkbox marcado sem value → "on"; desmarcado → omitido.
  if (exibirFinanceiro) body.append("isExibirFinanceiro", "on");
  if (lancarAVista) body.append("isLancarValoraVista", "on");
  if (boletoParcelado) body.append("isBoletoParcelado", "on");

  const url = "/Administrativo/SalvarFormaPagamentoCompra?Length=14";
  if (dryRun) {
    avisos.push("DRY-RUN: nada foi enviado. Corpo inferido do HTML do portal; ainda não validado com um POST real.");
    return { dryRun: true, method: "POST", url, body: bodyToRecord(body), avisos };
  }

  const enviado = await postFormEnvelope(c, url, body);
  const formasPagamento = await listFormasPagamentoCompra(c, vehicleId, transacaoId);
  return { enviado, formasPagamento };
}

export async function removeFormaPagamentoCompra(
  c: AutoCertoClient,
  itemId: number,
  opts: { dryRun?: boolean } = {},
): Promise<DryRunPlan | { enviado: ApiEnvelope<unknown> }> {
  const url = `/Administrativo/ExcluirItemFormaPagamentoCompra/${itemId}`;
  if (opts.dryRun !== false) {
    return {
      dryRun: true,
      method: "POST",
      url,
      body: {},
      avisos: ["DRY-RUN: nada foi enviado. Exclusão é irreversível no portal."],
    };
  }
  return { enviado: await postFormEnvelope(c, url) };
}

export async function salvarInformacaoCompra(
  c: AutoCertoClient,
  vehicleId: number,
  input: SalvarInformacaoCompraInput = {},
): Promise<DryRunPlan | { enviado: ApiEnvelope<unknown>; informacao: InformacaoCompra }> {
  const dryRun = input.dryRun !== false;
  const avisos: string[] = [];
  const { html, fields } = await loadModalEntrada(c, vehicleId);

  const cliente = autoCompleteValue(html, "clienteRevenda");
  const crv = autoCompleteValue(html, "clienteRevendaCRV");
  const pick = (override: number | string | undefined, current: string): string =>
    override !== undefined && override !== null && String(override) !== "" ? String(override) : current;

  const valorTransacao =
    input.valorCompra !== undefined ? formatBr(input.valorCompra) : fields.ValorTransacao ?? "0,00";
  const transacaoId = Number(fields.Codigo || 0) || 0;

  // Regra do próprio portal: se há linhas de pagamento, o total precisa bater com o valor da compra.
  const formas = await listFormasPagamentoCompra(c, vehicleId, transacaoId);
  const valorNum = parseBrazilianNumber(valorTransacao);
  if (formas.total > 0 && Math.abs(formas.total - valorNum) > 0.005) {
    throw new Error(
      `Divergência de valor: formas de pagamento somam ${formas.total.toFixed(2)} e o valor da compra é ${valorNum.toFixed(2)}. ` +
        "O portal bloqueia o salvamento nesse caso — ajuste as linhas ou o valor.",
    );
  }

  const consignado =
    input.consignado !== undefined ? String(input.consignado) : fields["Veiculo.Consignado"] || "false";

  const body = new URLSearchParams();
  body.append("Codigo", fields.Codigo ?? "0");
  body.append("Veiculo.Codigo", fields["Veiculo.Codigo"] || String(vehicleId));
  body.append("Veiculo.Consignado", consignado);
  body.append("DataTransacao", input.dataTransacao ? toBrDateTime(input.dataTransacao) : fields.DataTransacao ?? "");
  body.append("ValorTransacao", valorTransacao);
  body.append("Vendedor", pick(input.vendedorId, loadSelectValue(html, "VendedorCompraVeiculo")));
  body.append("Midia", pick(input.midiaId, loadSelectValue(html, "MidiaCompra")));
  body.append("Kilometragem", pick(input.quilometragem, fields.Kilometragem ?? ""));
  body.append("Observacao", input.observacao ?? fields.Observacao ?? "");
  body.append("ClienteRevenda.Codigo", pick(input.clienteId, cliente.id));
  body.append("ClienteRevenda_Email", fields.ClienteRevenda_Email ?? "");
  body.append("ClienteRevenda_RG", fields.ClienteRevenda_RG ?? "");
  body.append("ClienteRevenda_Telefone1", fields.ClienteRevenda_Telefone1 ?? "");
  body.append("ClienteRevenda_Telefone2", fields.ClienteRevenda_Telefone2 ?? "");
  body.append("ClienteRevenda_Endereco", fields.ClienteRevenda_Endereco ?? "");
  body.append("ClienteRevendaCRV.Codigo", pick(input.clienteCrvId, crv.id));
  body.append("NumeroCRV", input.numeroCrv ?? fields.NumeroCRV ?? "");
  body.append("ObservacaoInterna", input.observacaoInterna ?? fields.ObservacaoInterna ?? "");

  for (const [k, label] of [
    ["Vendedor", "vendedor"],
    ["Midia", "mídia"],
    ["ClienteRevenda.Codigo", "cliente"],
  ] as const) {
    if (!body.get(k)) avisos.push(`Campo ${label} (${k}) vazio — o portal marca como obrigatório.`);
  }
  if (!transacaoId) avisos.push("Codigo=0: será criado um novo lançamento de compra.");

  const url = "/Administrativo/SalvarInformacaoCompra?Length=14";
  if (dryRun) {
    avisos.push("DRY-RUN: nada foi enviado. Corpo inferido do HTML/JS do portal; ainda não validado com um POST real.");
    return { dryRun: true, method: "POST", url, body: bodyToRecord(body), avisos };
  }

  const enviado = await postFormEnvelope(c, url, body);
  const informacao = await getInformacaoCompra(c, vehicleId);
  return { enviado, informacao };
}
