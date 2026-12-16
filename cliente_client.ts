/**
 * Cadastro de cliente / fornecedor no AutoCerto.
 *
 * Fluxo (inferido do portal; o POST de /Cliente/Salvar nunca foi capturado em HAR):
 *   1. Pesquisa duplicado em /Cliente/Pesquisar (somente leitura) — aborta se já existir nome igual.
 *   2. GET do formulário real (/Cliente/CadastroModal/0, com fallback /Cliente/Cadastro) → campos e defaults
 *      (inclusive __RequestVerificationToken) vêm do HTML, não de nomes fixos.
 *   3. Os dados informados são casados com os nomes de campo que EXISTEM no formulário (regex tolerante).
 *   4. dry_run (padrão true) devolve o corpo montado + o que casou / não casou. Só grava com dry_run=false.
 *   5. Após gravar, pesquisa de novo para confirmar o id criado.
 *
 * Login automático: AutoCertoClient.authedRequest → ensureSession().
 * Não passa pelo readonly_probe (que bloqueia /Salvar de propósito).
 */
import { AutoCertoClient, decodeHtml, parseFormFields } from "./api_client.js";
import { clientesPesquisar, type ClienteLinha } from "./admin_client.js";

const HTML_ACCEPT = "text/html, */*; q=0.01";
const JSON_ACCEPT = "application/json, text/javascript, */*; q=0.01";
const FORM_CT = "application/x-www-form-urlencoded; charset=UTF-8";
const FORM_PATHS = ["/Cliente/CadastroModal/0", "/Cliente/Cadastro"];
const SAVE_DEFAULT = "/Cliente/Salvar";

export type TipoCadastro = "fornecedor" | "cliente" | "ambos";

export interface CadastrarClienteInput {
  nome: string;
  tipo: TipoCadastro;
  /** "PF" ou "PJ". Padrão: PJ se cpfCnpj tiver 14 dígitos, senão PF. */
  tipoPessoa?: "PF" | "PJ";
  nomeFantasia?: string;
  cpfCnpj?: string;
  email?: string;
  telefone?: string;
  /** DDD para telefones informados sem DDD. */
  ddd?: string;
  telefone2?: string;
  contato?: string;
  cep?: string;
  endereco?: string;
  numero?: string;
  complemento?: string;
  bairro?: string;
  cidade?: string;
  uf?: string;
  observacao?: string;
  /** Padrão false: aborta se já houver cadastro com o mesmo nome. */
  permitirDuplicado?: boolean;
  /** Padrão true. */
  dryRun?: boolean;
}

// campo lógico → regex dos nomes reais do formulário (testada sem distinção de maiúsculas)
const MAPA: Record<string, RegExp> = {
  nome: /(^|\.)(nome|nomecliente|nomerazaosocial|razao_?social)$/i,
  nomeFantasia: /(^|\.)(nome_?fantasia|fantasia)$/i,
  cpfCnpj: /(^|\.)(cpf_?cnpj|cpfcnpj|documento|cnpj|cpf)$/i,
  email: /(^|\.)(e-?mail|email)$/i,
  telefone: /(^|\.)(telefone_?1|telefone|fone_?1|fone|celular)$/i,
  telefone2: /(^|\.)(telefone_?2|fone_?2|celular_?2)$/i,
  contato: /(^|\.)(contato|pessoa_?contato|nomecontato)$/i,
  cep: /(^|\.)cep$/i,
  endereco: /(^|\.)(endereco|logradouro)$/i,
  numero: /(^|\.)(numero|numeroendereco|num)$/i,
  complemento: /(^|\.)complemento$/i,
  bairro: /(^|\.)bairro$/i,
  cidade: /(^|\.)(cidade|nomecidade|municipio)$/i,
  uf: /(^|\.)(uf|estado|siglaestado)$/i,
  observacao: /(^|\.)(observacao|observacoes|obs)$/i,
};
const FLAG_FORNECEDOR = /(^|\.)(is_?fornecedor|fornecedor)$/i;
const FLAG_CLIENTE = /(^|\.)(is_?cliente|cliente)$/i;
const CAMPO_TIPO_PESSOA = /(^|\.)(tipo_?pessoa|pessoafisicajuridica|tipo)$/i;

const digits = (s: string): string => s.replace(/\D/g, "");
const norm = (s: string): string =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

export function formatTelefone(raw: string, ddd?: string): { valor: string; aviso?: string } {
  let d = digits(raw);
  const dd = ddd ? digits(ddd) : "";
  if ((d.length === 8 || d.length === 9) && dd.length === 2) d = dd + d;
  if (d.length === 11) return { valor: `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}` };
  if (d.length === 10) return { valor: `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}` };
  return { valor: raw.trim(), aviso: `Telefone "${raw}" sem DDD ou fora do padrão; enviado como informado (informe ddd).` };
}

export function formatCpfCnpj(raw: string): string {
  const d = digits(raw);
  if (d.length === 11) return d.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, "$1.$2.$3-$4");
  if (d.length === 14) return d.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, "$1.$2.$3/$4-$5");
  return raw.trim();
}

function unwrap(text: string): string {
  const t = text.trim();
  if (t.startsWith("{")) {
    try {
      const j = JSON.parse(t) as { Obj?: unknown };
      if (typeof j.Obj === "string") return j.Obj;
    } catch {
      /* HTML cru */
    }
  }
  return text;
}

function tagIs(html: string, name: string, tagName: "select" | "textarea"): boolean {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`<${tagName}\\b[^>]*\\bname="${esc}"`, "i").test(html);
}

function countNamed(html: string, name: string): number {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return [...html.matchAll(new RegExp(`<input\\b[^>]*\\bname="${esc}"`, "gi"))].length;
}

async function carregarFormulario(c: AutoCertoClient): Promise<{ html: string; path: string; action: string }> {
  const erros: string[] = [];
  for (const path of FORM_PATHS) {
    try {
      const resp = await c.authedRequest(path, { headers: { Accept: HTML_ACCEPT } });
      const html = unwrap(await resp.text());
      if (resp.status === 200 && /<input\b/i.test(html) && /nome/i.test(html)) {
        const action = html.match(/<form\b[^>]*\baction="([^"]+)"/i)?.[1];
        return { html, path, action: action ? decodeHtml(action) : SAVE_DEFAULT };
      }
      erros.push(`${path}: HTTP ${resp.status}, ${html.length} bytes sem formulário`);
    } catch (e) {
      erros.push(`${path}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  throw new Error(`Não consegui abrir o formulário de cadastro de cliente. ${erros.join(" | ")}`);
}

export interface CadastroPlano {
  dryRun: true;
  method: "POST";
  url: string;
  formularioOrigem: string;
  body: Record<string, string>;
  casados: Record<string, string>;
  naoCasados: string[];
  camposDoFormulario: string[];
  avisos: string[];
}

export type CadastroResultado =
  | { duplicado: true; existentes: ClienteLinha[]; aviso: string }
  | CadastroPlano
  | { gravado: true; resposta: unknown; encontrado: ClienteLinha[]; avisos: string[] };

export async function cadastrarCliente(c: AutoCertoClient, input: CadastrarClienteInput): Promise<CadastroResultado> {
  const dryRun = input.dryRun !== false;
  const nome = input.nome.trim();
  if (nome.length < 3) throw new Error("nome deve ter ao menos 3 caracteres.");
  const avisos: string[] = [];

  // 1) duplicado
  if (!input.permitirDuplicado) {
    const r = await clientesPesquisar({ busca: nome, tipoCadastro: 0, limite: 50 });
    const iguais = r.clientes.filter((x) => norm(x.nome) === norm(nome));
    if (iguais.length) {
      return {
        duplicado: true,
        existentes: iguais,
        aviso: "Já existe cadastro com este nome; nada foi enviado. Use o existente ou passe permitirDuplicado=true.",
      };
    }
  }

  // 2) formulário real
  const { html, path, action } = await carregarFormulario(c);
  const defaults = parseFormFields(html);
  const nomes = Object.keys(defaults);
  const body = new URLSearchParams();
  const usados = new Set<string>();
  const casados: Record<string, string> = {};
  const naoCasados: string[] = [];

  const valores: Record<string, string | undefined> = {
    nome,
    nomeFantasia: input.nomeFantasia,
    cpfCnpj: input.cpfCnpj ? formatCpfCnpj(input.cpfCnpj) : undefined,
    email: input.email,
    telefone: undefined,
    telefone2: undefined,
    contato: input.contato,
    cep: input.cep,
    endereco: input.endereco,
    numero: input.numero,
    complemento: input.complemento,
    bairro: input.bairro,
    cidade: input.cidade,
    uf: input.uf,
    observacao: input.observacao,
  };
  if (input.telefone) {
    const t = formatTelefone(input.telefone, input.ddd);
    valores.telefone = t.valor;
    if (t.aviso) avisos.push(t.aviso);
  }
  if (input.telefone2) {
    const t = formatTelefone(input.telefone2, input.ddd);
    valores.telefone2 = t.valor;
    if (t.aviso) avisos.push(t.aviso);
  }

  const sobrescritos: Record<string, string> = {};
  for (const [logico, valor] of Object.entries(valores)) {
    if (valor === undefined || valor === "") continue;
    const campo = nomes.find((n) => !usados.has(n) && MAPA[logico].test(n));
    if (!campo) {
      naoCasados.push(logico);
      continue;
    }
    if (tagIs(html, campo, "select")) {
      naoCasados.push(`${logico} (campo "${campo}" é lista de opções; precisa do código, não do texto)`);
      continue;
    }
    usados.add(campo);
    sobrescritos[campo] = valor;
    casados[logico] = campo;
  }

  // tipo de pessoa (PF/PJ), se o formulário tiver o campo
  const pj = input.tipoPessoa ? input.tipoPessoa === "PJ" : digits(input.cpfCnpj ?? "").length === 14;
  const campoTipoPessoa = nomes.find((n) => CAMPO_TIPO_PESSOA.test(n) && !usados.has(n));
  if (campoTipoPessoa) {
    const atual = defaults[campoTipoPessoa];
    avisos.push(`Campo "${campoTipoPessoa}" existe no formulário (padrão "${atual}"); ${pj ? "PJ" : "PF"} não foi forçado — confira no dry_run.`);
  }

  // flags de tipo
  const fFornecedor = nomes.find((n) => FLAG_FORNECEDOR.test(n));
  const fCliente = nomes.find((n) => FLAG_CLIENTE.test(n));
  const querFornecedor = input.tipo === "fornecedor" || input.tipo === "ambos";
  const querCliente = input.tipo === "cliente" || input.tipo === "ambos";
  const flags: Record<string, boolean> = {};
  if (fFornecedor) flags[fFornecedor] = querFornecedor;
  else if (querFornecedor) naoCasados.push("tipo=fornecedor (nenhum campo de fornecedor no formulário)");
  if (fCliente) flags[fCliente] = querCliente;
  else if (querCliente) naoCasados.push("tipo=cliente (nenhum campo de cliente no formulário)");

  // 3) corpo final: tudo que o formulário trouxe, com nossos valores por cima
  for (const n of nomes) {
    if (n in flags) continue;
    body.append(n, n in sobrescritos ? sobrescritos[n] : defaults[n]);
  }
  for (const [n, v] of Object.entries(flags)) {
    // ASP.NET MVC Html.CheckBox emite hidden "false" + checkbox "true": marcado = true,false; desmarcado = false.
    if (v) {
      body.append(n, "true");
      if (countNamed(html, n) >= 2) body.append(n, "false");
    } else body.append(n, "false");
  }

  const registro: Record<string, string> = {};
  for (const [k, v] of body.entries()) registro[k] = k in registro ? `${registro[k]},${v}` : v;

  if (!("nome" in casados)) throw new Error(`Formulário em ${path} não tem campo de nome reconhecível. Campos: ${nomes.join(", ")}`);
  if (!fFornecedor && !fCliente) avisos.push("Nenhum campo de tipo (cliente/fornecedor) reconhecido no formulário; o cadastro pode sair sem o tipo desejado.");

  const url = action.startsWith("/") ? action : SAVE_DEFAULT;
  if (dryRun) {
    avisos.push("DRY-RUN: nada foi enviado. Corpo montado a partir do formulário real; POST de /Cliente/Salvar ainda não validado com escrita real.");
    return { dryRun: true, method: "POST", url, formularioOrigem: path, body: registro, casados, naoCasados, camposDoFormulario: nomes, avisos };
  }

  if (naoCasados.some((x) => x.startsWith("tipo="))) {
    throw new Error(`Não gravei: ${naoCasados.filter((x) => x.startsWith("tipo=")).join("; ")}. Rode dry_run para ver os campos.`);
  }

  // 4) grava
  const resp = await c.authedRequest(url, {
    method: "POST",
    headers: { "Content-Type": FORM_CT, Accept: JSON_ACCEPT, "X-Requested-With": "XMLHttpRequest" },
    body: body.toString(),
  });
  const texto = await resp.text();
  let resposta: unknown = texto.slice(0, 500);
  try {
    resposta = JSON.parse(texto);
  } catch {
    /* mantém texto */
  }
  if (resp.status >= 400) throw new Error(`AutoCerto recusou o cadastro (HTTP ${resp.status}): ${texto.slice(0, 300)}`);
  const r = resposta as { Success?: boolean; Message?: string };
  if (r && typeof r === "object" && r.Success === false) throw new Error(`AutoCerto recusou o cadastro: ${r.Message ?? texto.slice(0, 300)}`);

  // 5) confirma
  const depois = await clientesPesquisar({ busca: nome, tipoCadastro: 0, limite: 50 });
  const encontrado = depois.clientes.filter((x) => norm(x.nome) === norm(nome));
  if (!encontrado.length) avisos.push("Gravou sem erro, mas não encontrei o cadastro na pesquisa; confira manualmente antes de repetir.");
  return { gravado: true, resposta, encontrado, avisos };
}
