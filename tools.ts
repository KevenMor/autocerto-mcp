import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  AutoCertoClient,
  type AttachmentInput,
  type CreateVehicleInput,
  type DocumentoVeiculo,
  type SaveTransactionInput,
  type TransactionSearchParams,
  type TransactionType,
  type VehicleTypeCode,
} from "./api_client.js";
import {
  AutoCertoDevolucaoClient,
  buildDevolucaoForm,
  type DevolucaoOverrides,
} from "./devolucao_client.js";
import {
  acessosSite,
  clientesPesquisar,
  detalheVeiculo,
  fotosVeiculo,
  historicoAlteracoes,
  integradorResumo,
  listarEstoque,
} from "./admin_client.js";
import { cadastrarCliente } from "./cliente_client.js";
import {
  addFormaPagamentoCompra,
  getFormasPagamentoCatalogo,
  getInformacaoCompra,
  listFormasPagamentoCompra,
  removeFormaPagamentoCompra,
  salvarInformacaoCompra,
} from "./compra_client.js";
import {
  LEAD_PASTAS,
  leadsCatalogos,
  leadsConsulta,
  leadsConsultaClientes,
  leadsConsultaTodas,
  leadsContadores,
  leadsListaPagina,
  resumirLeads,
} from "./leads_client.js";

function ok(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
  };
}

function fail(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return {
    isError: true,
    content: [{ type: "text" as const, text: JSON.stringify({ error: message }, null, 2) }],
  };
}

let client: AutoCertoClient | null = null;

function getClient(): AutoCertoClient {
  if (!client) client = new AutoCertoClient();
  return client;
}

let devolucaoClient: AutoCertoDevolucaoClient | null = null;

function getDevolucaoClient(): AutoCertoDevolucaoClient {
  if (!devolucaoClient) devolucaoClient = new AutoCertoDevolucaoClient();
  return devolucaoClient;
}

const dateSchema = z
  .string()
  .regex(/^\d{2}\/\d{2}\/\d{4}$/, "Use dd/MM/yyyy, ex: 23/11/2026");

const moneySchema = z.string().describe('Valor em formato BR, ex: "123,45" ou "2500,00"');

export function createAutoCertoMcpServer(): McpServer {
  const server = new McpServer({
    name: "autocerto-financeiro",
    version: "1.7.0",
  });

  server.tool(
    "financeiro_resumo",
    "Retorna o resumo financeiro do AutoCerto (receitas, despesas, a pagar/receber).",
    {},
    async () => {
      try {
        return ok(await getClient().getSummary());
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "financeiro_contas",
    "Lista contas bancárias disponíveis para lançamento (ContaBancaria.Codigo).",
    {},
    async () => {
      try {
        return ok(await getClient().getAccounts());
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "financeiro_formas_pagamento",
    "Lista formas de pagamento (FormaPagamento.Codigo), ex: PIX=13.",
    {},
    async () => {
      try {
        return ok(await getClient().getPaymentMethods());
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "financeiro_categorias",
    "Lista categorias do formulário. type=1 receita, type=2 despesa.",
    {
      type: z.union([z.literal(1), z.literal(2)]).describe("1=receita, 2=despesa"),
    },
    async ({ type }) => {
      try {
        return ok(await getClient().getFormCategories(type as TransactionType));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "financeiro_buscar_veiculos",
    "Busca veículos por placa ou texto (mín. 3 chars). Retorna {id,text}. Use o id como vehicleCode no lançamento.",
    {
      query: z.string().min(3).describe("Placa ou trecho, ex: AAA-1234"),
      status: z.number().int().optional().describe("statusVeiculo: 1=Ativo (padrão), 2=Inativo"),
    },
    async ({ query, status }) => {
      try {
        return ok(await getClient().searchVehicles(query, status ?? 1));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "financeiro_buscar_clientes",
    "Busca clientes/fornecedores por nome ou documento. Retorna {id,text}. Use o id como clientCode.",
    {
      query: z.string().min(1).describe("Nome, CPF ou CNPJ"),
    },
    async ({ query }) => {
      try {
        return ok(await getClient().searchClientsOrSuppliers(query));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "financeiro_buscar_funcionarios",
    "Busca funcionários por nome. Retorna {id,text}. Use o id como employeeCode.",
    {
      query: z.string().min(1).describe("Nome do funcionário"),
    },
    async ({ query }) => {
      try {
        return ok(await getClient().searchEmployees(query));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "financeiro_consultar",
    "Consulta lançamentos financeiros com filtros. type: 0=todos, 1=receita, 2=despesa. Datas dd/MM/yyyy.",
    {
      type: z.union([z.literal(0), z.literal(1), z.literal(2)]).optional(),
      startDate: dateSchema.optional(),
      endDate: dateSchema.optional(),
      description: z.string().optional(),
      category: z.string().optional().describe("Código da categoria"),
      account: z.string().optional().describe("Código da conta"),
      vehicle: z.string().optional().describe("Código do veículo (filtro)"),
      employee: z.string().optional().describe("Código do funcionário (filtro)"),
      supplier: z.string().optional().describe("Código fornecedor (filtro)"),
      paid: z
        .union([z.literal(-1), z.literal(0), z.literal(1)])
        .optional()
        .describe("-1=todos, 0=não pago, 1=pago"),
      length: z.number().int().min(1).max(500).optional(),
    },
    async (args) => {
      try {
        const params: TransactionSearchParams = {
          type: args.type,
          startDate: args.startDate,
          endDate: args.endDate,
          description: args.description,
          category: args.category,
          account: args.account,
          vehicle: args.vehicle,
          employee: args.employee,
          supplier: args.supplier,
          paid: args.paid,
          length: args.length ?? 50,
        };
        const result = await getClient().searchTransactions(params);
        return ok({
          total: result.total,
          rows: result.rows.map((r) => ({
            id: r.id,
            dueDate: r.dueDate,
            issueDate: r.issueDate,
            paymentDate: r.paymentDate,
            competence: r.competence,
            description: r.description,
            vehicle: r.vehicle,
            category: r.category,
            subcategory: r.subcategory,
            supplier: r.supplier,
            bank: r.bank,
            paymentMethod: r.paymentMethod,
            paid: r.paid,
            audited: r.audited,
            amount: r.amount,
            paidAmount: r.paidAmount,
            observation: r.observation,
          })),
        });
      } catch (e) {
        return fail(e);
      }
    },
  );

  const attachmentSchema = z.object({
    filename: z.string().min(1).describe("Ex: nota.jpg ou recibo.pdf"),
    contentBase64: z
      .string()
      .optional()
      .describe("Base64 da imagem/PDF (aceita data URL)"),
    imageUrl: z.string().url().optional().describe("URL da foto para baixar e anexar"),
    mimeType: z.string().optional(),
  });

  const lancarShape = {
    type: z.union([z.literal(1), z.literal(2)]).describe("1=receita, 2=despesa"),
    categoryCode: z.string().describe("CategoriaTransacao.Codigo"),
    accountCode: z.string().describe("ContaBancaria.Codigo"),
    paymentMethodCode: z.string().describe("FormaPagamento.Codigo, ex: 13=PIX"),
    description: z.string().min(1),
    subtotal: moneySchema,
    transactionDate: dateSchema,
    competence: dateSchema,
    vehicleCode: z.string().optional().describe("Veiculo.Codigo — id do autocomplete"),
    clientCode: z.string().optional().describe("ClienteRevenda.Codigo — cliente/fornecedor"),
    employeeCode: z.string().optional().describe("Funcionario.Codigo"),
    costInVehicle: z.boolean().optional().describe("Marca custo no veículo"),
    statusVehicle: z.number().int().optional().describe("1=Ativo, 2=Inativo"),
    paid: z.boolean().optional(),
    paymentDate: dateSchema.optional(),
    observation: z.string().optional(),
    interest: moneySchema.optional(),
    discount: moneySchema.optional(),
    attachments: z
      .array(attachmentSchema)
      .optional()
      .describe("Fotos/PDFs da nota fiscal — anexados no lançamento"),
  };

  server.tool(
    "financeiro_lancar",
    "Cria um lançamento (receita ou despesa). Se o usuário mandar foto da nota, passe em attachments (contentBase64 ou imageUrl) — o arquivo vai para o lançamento no AutoCerto. Retorna Success, ValueResult (id) e attachments.",
    lancarShape,
    async (args) => {
      try {
        const { attachments, ...rest } = args;
        const input: SaveTransactionInput = {
          type: rest.type as TransactionType,
          categoryCode: rest.categoryCode,
          accountCode: rest.accountCode,
          paymentMethodCode: rest.paymentMethodCode,
          description: rest.description,
          subtotal: rest.subtotal,
          transactionDate: rest.transactionDate,
          competence: rest.competence,
          vehicleCode: rest.vehicleCode,
          clientCode: rest.clientCode,
          employeeCode: rest.employeeCode,
          costInVehicle: rest.costInVehicle,
          statusVehicle: rest.statusVehicle ?? 1,
          paid: rest.paid,
          paymentDate: rest.paymentDate,
          observation: rest.observation,
          interest: rest.interest,
          discount: rest.discount,
          code: 0,
          attachments: attachments as AttachmentInput[] | undefined,
        };
        return ok(await getClient().saveTransaction(input));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "financeiro_anexar",
    "Anexa foto/PDF da nota a um lançamento já existente. Use quando o usuário enviar a imagem depois do lançamento.",
    {
      id: z.number().int().positive().describe("Código da transação"),
      attachments: z.array(attachmentSchema).min(1),
    },
    async ({ id, attachments }) => {
      try {
        return ok(await getClient().attachToTransaction(id, attachments as AttachmentInput[]));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "financeiro_editar",
    "Edita um lançamento existente: lê o formulário atual e aplica apenas os campos informados.",
    {
      id: z.number().int().positive().describe("Código da transação"),
      description: z.string().optional(),
      subtotal: moneySchema.optional(),
      transactionDate: dateSchema.optional(),
      competence: dateSchema.optional(),
      categoryCode: z.string().optional(),
      accountCode: z.string().optional(),
      paymentMethodCode: z.string().optional(),
      vehicleCode: z.string().optional(),
      clientCode: z.string().optional(),
      employeeCode: z.string().optional(),
      costInVehicle: z.boolean().optional(),
      paid: z.boolean().optional(),
      paymentDate: dateSchema.optional(),
      observation: z.string().optional(),
    },
    async ({ id, ...changes }) => {
      try {
        const patch: Partial<SaveTransactionInput> = {};
        for (const [key, value] of Object.entries(changes)) {
          if (value !== undefined) (patch as Record<string, unknown>)[key] = value;
        }
        return ok(await getClient().updateTransactionFromForm(id, patch));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "financeiro_excluir",
    "Exclui um lançamento pelo id (Código).",
    { id: z.number().int().positive() },
    async ({ id }) => {
      try {
        return ok(await getClient().deleteTransaction(id));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "financeiro_marcar_pago",
    "Marca um lançamento como pago (abre o modal de pagamento e salva via SalvarPagamento). Opcional: data, conta e forma de pagamento.",
    {
      id: z.number().int().positive(),
      paymentDate: dateSchema.optional().describe("Data do pagamento dd/MM/yyyy (padrão: hoje)"),
      accountCode: z.string().optional().describe("ContaBancariaPagto — senão usa a do modal"),
      paymentMethodCode: z.string().optional().describe("FormaPagamentoPagto — senão usa a do modal"),
    },
    async ({ id, paymentDate, accountCode, paymentMethodCode }) => {
      try {
        return ok(
          await getClient().markPaid(id, { paymentDate, accountCode, paymentMethodCode }),
        );
      } catch (e) {
        return fail(e);
      }
    },
  );

  const vehicleTypeSchema = z
    .union([z.literal(1), z.literal(2), z.literal(3)])
    .describe("1=carro, 2=moto, 3=caminhão");

  server.tool(
    "veiculos_consulta_placa",
    "Consulta dados do veículo pela placa (marca, modelo, anos, versão, cor, etc.). Use antes de cadastrar ou para conferir.",
    {
      plate: z.string().min(7).describe("Placa, ex: ABC1D23 ou ABC-1D23"),
    },
    async ({ plate }) => {
      try {
        const [lookup, exists] = await Promise.all([
          getClient().lookupVehicleByPlate(plate),
          getClient().vehicleExistsByPlate(plate),
        ]);
        return ok({
          lookup,
          alreadyRegistered: Boolean(exists.Success && exists.ValueResult === 1),
          existsMessage: exists.Message,
        });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "veiculos_listar_marcas",
    "Lista marcas por tipo de veículo (Value/Caption). Use Value como brandCode.",
    { vehicleType: vehicleTypeSchema.optional() },
    async ({ vehicleType }) => {
      try {
        return ok(await getClient().listVehicleBrands((vehicleType ?? 1) as VehicleTypeCode));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "veiculos_listar_modelos",
    "Lista modelos de uma marca. Use Value como modelCode.",
    { brandCode: z.string().min(1) },
    async ({ brandCode }) => {
      try {
        return ok(await getClient().listVehicleModels(brandCode));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "veiculos_listar_anos",
    "Lista anos de fabricação; com manufactureYear, lista anos modelo possíveis.",
    {
      manufactureYear: z.union([z.string(), z.number()]).optional(),
    },
    async ({ manufactureYear }) => {
      try {
        const c = getClient();
        if (manufactureYear !== undefined) {
          return ok(await c.listVehicleModelYears(manufactureYear));
        }
        return ok(await c.listVehicleManufactureYears());
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "veiculos_listar_versoes",
    "Lista versões FIPE para modelo + ano modelo. Use Value como versionCode.",
    {
      modelCode: z.string().min(1),
      modelYear: z.union([z.string(), z.number()]),
    },
    async ({ modelCode, modelYear }) => {
      try {
        return ok(await getClient().listVehicleVersions(modelCode, modelYear));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "veiculos_listar_opcoes",
    "Listas auxiliares do cadastro: combustível, cor, câmbio, portas ou categorias (carroceria).",
    {
      kind: z.enum(["fuel", "color", "transmission", "doors", "category"]),
      vehicleType: vehicleTypeSchema.optional(),
    },
    async ({ kind, vehicleType }) => {
      try {
        const c = getClient();
        if (kind === "fuel") return ok(await c.listVehicleFuels());
        if (kind === "color") return ok(await c.listVehicleColors());
        if (kind === "transmission") return ok(await c.listVehicleTransmissions());
        if (kind === "doors") return ok(await c.listVehicleDoors());
        return ok(await c.listVehicleCategories((vehicleType ?? 1) as VehicleTypeCode));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "veiculos_cadastrar",
    "Cadastra veículo no estoque AutoCerto. Com placa, busca dados automaticamente (fromPlate=true). Opcionais: km, preço, observação. Se a placa já existir, use allowDuplicatePlate=true. Retorna Success e vehicleId quando possível.",
    {
      plate: z.string().min(7).optional().describe("Placa; obrigatória salvo zeroKm"),
      zeroKm: z.boolean().optional(),
      fromPlate: z.boolean().optional().describe("Preenche pela placa (padrão true)"),
      allowDuplicatePlate: z.boolean().optional(),
      vehicleType: vehicleTypeSchema.optional(),
      brandCode: z.string().optional(),
      modelCode: z.string().optional(),
      yearManufacture: z.union([z.string(), z.number()]).optional(),
      yearModel: z.union([z.string(), z.number()]).optional(),
      versionCode: z.string().optional(),
      categoryCode: z.string().optional(),
      fuelCode: z.string().optional(),
      colorCode: z.string().optional(),
      transmissionCode: z.string().optional(),
      doors: z.union([z.string(), z.number()]).optional(),
      mileage: z.union([z.string(), z.number()]).optional(),
      chassis: z.string().optional(),
      renavam: z.string().optional(),
      price: moneySchema.optional().describe('Preço site, ex: "45000,00"'),
      classifiedPrice: moneySchema.optional(),
      observation: z.string().optional(),
      optionalIds: z.array(z.union([z.string(), z.number()])).optional(),
    },
    async (args) => {
      try {
        const input: CreateVehicleInput = { ...args };
        return ok(await getClient().createVehicle(input));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "veiculo_ativar_site",
    "Ativa o anúncio do veículo no site da PPL Motors (pplmotors.com.br). Use financeiro_buscar_veiculos para obter o vehicleId. ATENÇÃO: altera dados de produção.",
    {
      vehicleId: z.number().int().positive().describe("ID interno do veículo no AutoCerto"),
    },
    async ({ vehicleId }) => {
      try {
        return ok(await getClient().ativarAnuncioSite(vehicleId));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "veiculo_pausar_site",
    "Pausa/desativa o anúncio do veículo no site da PPL Motors (pplmotors.com.br). Use financeiro_buscar_veiculos para obter o vehicleId. ATENÇÃO: altera dados de produção.",
    {
      vehicleId: z.number().int().positive().describe("ID interno do veículo no AutoCerto"),
    },
    async ({ vehicleId }) => {
      try {
        return ok(await getClient().pausarAnuncioSite(vehicleId));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "veiculo_listar_documentos",
    "Lista os documentos anexados a um veículo no AutoCerto (DocumentoVeiculo). Retorna id, descrição, tipo, data de inserção e URL de visualização (PDF quando disponível).",
    {
      vehicleId: z.number().int().positive().describe("ID interno do veículo no AutoCerto"),
    },
    async ({ vehicleId }) => {
      try {
        return ok(await getClient().listarDocumentosVeiculo(vehicleId));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "veiculo_salvar_documento",
    "Faz upload de um documento para um veículo no AutoCerto (DocumentoVeiculo/Salvar). O arquivo deve ser fornecido em base64. Tipos aceitos: Outros, Entrada, Saida. ATENÇÃO: grava em produção.",
    {
      vehicleId: z.number().int().positive().describe("ID interno do veículo no AutoCerto"),
      descricao: z.string().min(1).describe("Descrição do documento, ex: 'CRLV 2024'"),
      tipoDocumento: z
        .enum(["Outros", "Entrada", "Saida"])
        .describe("Tipo do documento"),
      fileBase64: z.string().optional().describe("Conteúdo do arquivo em base64"),
      fileName: z.string().optional().describe("Nome do arquivo com extensão, ex: 'crlv.pdf'"),
      mimeType: z.string().optional().describe("MIME type do arquivo, ex: 'application/pdf'"),
    },
    async ({ vehicleId, descricao, tipoDocumento, fileBase64, fileName, mimeType }) => {
      try {
        const fileBuffer = fileBase64 ? Buffer.from(fileBase64, "base64") : undefined;
        return ok(
          await getClient().salvarDocumentoVeiculo({
            vehicleId,
            descricao,
            tipoDocumento,
            fileBuffer,
            fileName,
            mimeType,
          }),
        );
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "devolucao_confirmar",
    "Verifica se um veículo pode ser devolvido (status elegível para devolução) no AutoCerto. Retorna Success=true se o veículo está em condições de devolução. Operação somente leitura — não altera nada.",
    {
      idVeiculo: z.number().int().positive().describe("ID interno do veículo no AutoCerto"),
    },
    async ({ idVeiculo }) => {
      try {
        return ok(await getDevolucaoClient().confirmarDevolucao(idVeiculo));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "devolucao_devolver_veiculo",
    "Executa a devolução de um veículo no AutoCerto (Veiculo.Status=4). ATENÇÃO: operação irreversível que grava em produção. Confirme com devolucao_confirmar antes.",
    {
      idVeiculo: z.number().int().positive().describe("ID interno do veículo no AutoCerto"),
      observacao: z.string().optional().describe("Observação pública da devolução"),
      observacaoInterna: z.string().optional().describe("Observação interna"),
      lancamentoDevolucao: z
        .union([z.literal(1), z.literal(2), z.literal(3)])
        .optional()
        .describe("Lançamento financeiro: 1=excluir transações, 2=manter, 3=estornar"),
      dataTransacao: z
        .string()
        .regex(/^\d{2}\/\d{2}\/\d{4}$/)
        .optional()
        .describe("Data da transação (dd/MM/yyyy)"),
      dataDevolucao: z
        .string()
        .regex(/^\d{2}\/\d{2}\/\d{4}$/)
        .optional()
        .describe("Data da devolução (dd/MM/yyyy)"),
      renavan: z.string().optional().describe("RENAVAN do veículo"),
      quilometragem: z.string().optional().describe("Quilometragem no momento da devolução"),
    },
    async ({ idVeiculo, observacao, observacaoInterna, lancamentoDevolucao, dataTransacao, dataDevolucao, renavan, quilometragem }) => {
      try {
        const overrides: DevolucaoOverrides = {
          idVeiculo,
          ...(observacao !== undefined && { observacao }),
          ...(observacaoInterna !== undefined && { observacaoInterna }),
          ...(lancamentoDevolucao !== undefined && { lancamentoDevolucao }),
          ...(dataTransacao !== undefined && { dataTransacao }),
          ...(dataDevolucao !== undefined && { dataDevolucao }),
          ...(renavan !== undefined && { renavan }),
          ...(quilometragem !== undefined && { quilometragem }),
        };
        const dc = getDevolucaoClient();
        const form = await dc.preencherFormulario(buildDevolucaoForm(overrides), idVeiculo);
        return ok(await dc.devolverVeiculo(form));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "devolucao_cancelar",
    "Cancela uma devolução em andamento de um veículo no AutoCerto. ATENÇÃO: grava em produção.",
    {
      idVeiculo: z.number().int().positive().describe("ID interno do veículo no AutoCerto"),
    },
    async ({ idVeiculo }) => {
      try {
        return ok(await getDevolucaoClient().cancelarDevolucao(idVeiculo));
      } catch (e) {
        return fail(e);
      }
    },
  );

  registerReadOnlyAdminLeadTools(server);

  return server;
}

const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD, ex: 2026-11-28");
const idSchema = z.union([z.string().regex(/^\d+$/), z.number().int().positive()]).describe("ID interno do veículo no AutoCerto");

/**
 * Tools SOMENTE LEITURA (Administrativo + Leads). Passam por readonly_probe.ts, que recusa em código
 * qualquer método fora de GET (exceto as duas pesquisas POST da lista fechada) e caminhos de escrita.
 * Não abrem detalhe/conversa de lead (pode marcar como lido) nem exportam.
 */
function registerReadOnlyAdminLeadTools(server: McpServer): void {
  // ───────── Leads ─────────
  server.tool(
    "leads_contadores",
    "Somente leitura. Contadores das pastas do Gerenciador de Leads (pendentes, em andamento, agendados, todos...).",
    {},
    async () => {
      try {
        return ok(await leadsContadores());
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "leads_listar",
    `Somente leitura. Leads de uma pasta do Gerenciador (25 por página). Devolve APENAS nome, telefone, veículo de interesse, data e hora em que o lead chegou. Pastas: ${LEAD_PASTAS.join(", ")}.`,
    {
      pasta: z.enum(LEAD_PASTAS).describe("Pasta do gerenciador; 'todos' lista tudo"),
      busca: z.string().optional(),
      pagina: z.number().int().min(1).optional().describe("Padrão 1"),
      vendedores: z.array(z.string()).optional().describe("IDs de vendedores (leads_catalogos)"),
      midias: z.array(z.string()).optional().describe("IDs de mídias/origens (leads_catalogos)"),
      temperaturas: z.array(z.string()).optional(),
      marcadores: z.array(z.string()).optional(),
    },
    async (p) => {
      try {
        const r = await leadsListaPagina(p);
        if (!r.ok) throw new Error(`Lead/ListaPagina: ${r.mensagem ?? "ok=false"}`);
        return ok({ total: r.total, pagina: r.pagina, porPagina: r.porPagina, leads: resumirLeads(r.cards) });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "leads_consulta",
    "Somente leitura. Consulta retroativa de leads (o sistema só guarda os últimos 6 meses). " +
      "Devolve APENAS nome, telefone, veículo de interesse, data e hora em que o lead chegou.",
    {
      dataInicial: isoDateSchema,
      dataFinal: isoDateSchema,
      todasPaginas: z.boolean().optional().describe("Percorre as páginas (até maxPaginas). Padrão: só a página indicada"),
      pagina: z.number().int().min(1).optional().describe("Padrão 1 (ignorado com todasPaginas)"),
      maxPaginas: z.number().int().min(1).max(20).optional().describe("Padrão 10"),
      midia: z.array(z.string()).optional(),
      vendedor: z.array(z.string()).optional(),
      status: z.array(z.string()).optional(),
      nome: z.string().optional(),
      veiculo: z.string().optional(),
    },
    async ({ todasPaginas, pagina, maxPaginas, ...filtros }) => {
      try {
        if (todasPaginas) {
          const r = await leadsConsultaTodas(filtros, maxPaginas ?? 10);
          return ok({ total: r.total, paginasLidas: r.paginasLidas, truncado: r.truncado, leads: resumirLeads(r.leads) });
        }
        const r = await leadsConsulta({ ...filtros, pagina });
        if (!r.ok) throw new Error(`Lead/ConsultaPagina: ${r.mensagem ?? "ok=false"}`);
        return ok({ total: r.total, pagina: r.pagina, temMais: r.temMais, leads: resumirLeads(r.leads) });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "leads_buscar_clientes",
    "Somente leitura. Busca leads por nome (mínimo 2 letras). Devolve APENAS nome, telefone, último veículo de interesse, data e hora.",
    { busca: z.string().min(2), pagina: z.number().int().min(1).optional() },
    async ({ busca, pagina }) => {
      try {
        const r = await leadsConsultaClientes(busca, pagina ?? 1);
        if (!r.ok) throw new Error(`Lead/ConsultaClientes: ${r.mensagem ?? "ok=false"}`);
        return ok({ total: r.total, pagina: r.pagina, temMais: r.temMais, leads: resumirLeads(r.clientes) });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "leads_catalogos",
    "Somente leitura. Catálogos dos filtros de leads: mídias/origens, sub-status, vendedores, marcadores, interesses e colunas do kanban.",
    {},
    async () => {
      try {
        return ok(await leadsCatalogos());
      } catch (e) {
        return fail(e);
      }
    },
  );

  // ───────── Estoque / veículo ─────────
  server.tool(
    "veiculos_listar_estoque",
    "Somente leitura. Lista o estoque (preço do site/classificados, dias em estoque, estado por portal). status: 0 todos, 1 ativos, 3 inativos.",
    {
      status: z.union([z.literal(0), z.literal(1), z.literal(3)]).optional().describe("Padrão 0 (todos)"),
      busca: z.string().optional(),
      placa: z.string().optional(),
      anoDe: z.number().int().optional(),
      anoAte: z.number().int().optional(),
      precoDe: z.number().optional(),
      precoAte: z.number().optional(),
    },
    async (p) => {
      try {
        return ok(await listarEstoque(p));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "veiculo_detalhe",
    "Somente leitura. Dados completos de um veículo (tela Editar): campos, opcionais selecionados e fotos. Não grava nada.",
    { idVeiculo: idSchema },
    async ({ idVeiculo }) => {
      try {
        return ok(await detalheVeiculo(idVeiculo));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "veiculo_fotos",
    "Somente leitura. Lista as fotos de um veículo (ordem, URL). Não envia, reordena nem exclui fotos.",
    { idVeiculo: idSchema },
    async ({ idVeiculo }) => {
      try {
        return ok(await fotosVeiculo(idVeiculo));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "veiculo_acessos_site",
    "Somente leitura. Gráfico de acessos ao anúncio do veículo no site.",
    { idVeiculo: idSchema },
    async ({ idVeiculo }) => {
      try {
        return ok(await acessosSite(idVeiculo));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "integrador_resumo",
    "Somente leitura. Relatório de integração com os portais (anúncios, planos, desativados). Não devolve e-mail/login dos portais.",
    {},
    async () => {
      try {
        return ok(await integradorResumo());
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "veiculo_historico_alteracoes",
    "Somente leitura. Log de alterações do sistema (cadastro/edição/exclusão por usuário e veículo). Padrão: últimos 30 dias; máximo 6 meses.",
    {
      dataInicial: isoDateSchema.optional(),
      dataFinal: isoDateSchema.optional(),
      usuario: z.string().optional(),
      busca: z.string().optional().describe("Texto livre, ex.: placa"),
      maxPaginas: z.number().int().min(1).max(20).optional().describe("Padrão 3 (50 itens por página)"),
    },
    async (p) => {
      try {
        return ok(await historicoAlteracoes(p));
      } catch (e) {
        return fail(e);
      }
    },
  );

  // ───────── Clientes ─────────
  server.tool(
    "clientes_pesquisar",
    "Somente leitura. Pesquisa a base de clientes (tipoCadastro: 0 todos, 1 cliente, 2 fornecedor). Por padrão NÃO devolve e-mail, telefone nem CPF/CNPJ (só se existem); use incluirContato=true só quando necessário.",
    {
      busca: z.string().optional().describe("Busca rápida (nome, etc.). O filtro é do sistema"),
      tipoCadastro: z.union([z.literal(0), z.literal(1), z.literal(2)]).optional(),
      cidade: z.string().optional(),
      limite: z.number().int().min(1).max(500).optional().describe("Padrão 50"),
      incluirContato: z.boolean().optional().describe("Inclui e-mail, telefones, CPF/CNPJ e endereço. Padrão false"),
    },
    async (p) => {
      try {
        return ok(await clientesPesquisar(p));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "cliente_cadastrar",
    `Cadastra CLIENTE ou FORNECEDOR no AutoCerto (tipo: fornecedor | cliente | ambos). Antes de gravar, pesquisa duplicado pelo nome e aborta se já existir. ${"ATENÇÃO: grava em PRODUÇÃO. dry_run=true (padrão) só devolve o corpo montado a partir do formulário real; use dry_run=false somente após o usuário confirmar nome, tipo e dados. POST de /Cliente/Salvar ainda não validado com escrita real."} Só nome é obrigatório; informe o que tiver (telefone com ddd, endereço, cpfCnpj). Não invente dados ausentes.`,
    {
      nome: z.string().min(3).describe("Nome/razão social, como o usuário informou"),
      tipo: z.enum(["fornecedor", "cliente", "ambos"]),
      tipoPessoa: z.enum(["PF", "PJ"]).optional(),
      nomeFantasia: z.string().optional(),
      cpfCnpj: z.string().optional(),
      email: z.string().optional(),
      telefone: z.string().optional(),
      ddd: z.string().optional().describe("DDD para telefone informado sem DDD"),
      telefone2: z.string().optional(),
      contato: z.string().optional().describe("Pessoa de contato, ex.: João"),
      cep: z.string().optional(),
      endereco: z.string().optional().describe("Rua/logradouro"),
      numero: z.string().optional(),
      complemento: z.string().optional(),
      bairro: z.string().optional(),
      cidade: z.string().optional(),
      uf: z.string().optional(),
      observacao: z.string().optional(),
      permitirDuplicado: z.boolean().optional().describe("Padrão false"),
      dry_run: z.boolean().optional().describe("Padrão true"),
    },
    async ({ dry_run, ...rest }) => {
      try {
        return ok(await cadastrarCliente(getClient(), { ...rest, dryRun: dry_run !== false }));
      } catch (e) {
        return fail(e);
      }
    },
  );

  // ───────── Informações de Entrada (compra do veículo) ─────────
  const WRITE_WARN =
    "ATENÇÃO: grava em PRODUÇÃO. dry_run=true (padrão) só devolve o corpo que seria enviado; use dry_run=false somente após validar. Corpo do POST inferido do HTML do portal e ainda não validado com escrita real.";

  server.tool(
    "veiculo_compra_info",
    "Somente leitura. Modal 'Informações de Entrada' do veículo: valor de compra, data, KM, vendedor/mídia/proprietário anterior (ids), formas de pagamento lançadas, total e 'Falta Informar'. Retorna transacaoId (necessário para as formas de pagamento).",
    { veiculoId: z.number().int().positive().describe("Código do veículo no AutoCerto (ex.: 5756596)") },
    async (p) => {
      try {
        return ok(await getInformacaoCompra(getClient(), p.veiculoId));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "veiculo_compra_formas_listar",
    "Somente leitura. Lista as linhas de 'Forma de Pagamento (Desmembramento do Pagamento)' da compra: forma, descrição, vencimento, valor, itemId e total lançado.",
    {
      veiculoId: z.number().int().positive(),
      transacaoId: z.number().int().nonnegative().describe("Codigo da transação de compra (vem de veiculo_compra_info)"),
    },
    async (p) => {
      try {
        return ok(await listFormasPagamentoCompra(getClient(), p.veiculoId, p.transacaoId));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "veiculo_compra_formas_catalogo",
    "Somente leitura. Catálogo de formas de pagamento aceitas na compra (id + nome): boleto, cartão, cheque, dinheiro, PIX, TED, etc.",
    {},
    async () => {
      try {
        return ok(await getFormasPagamentoCatalogo(getClient()));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "veiculo_compra_forma_adicionar",
    `Adiciona uma linha de forma de pagamento (pagamento ao antigo proprietário) na compra do veículo. ${WRITE_WARN}`,
    {
      veiculoId: z.number().int().positive(),
      formaPagamento: z.number().int().positive().describe("Id da forma (ver veiculo_compra_formas_catalogo). Ex.: 13 PIX, 8 TED, 5 dinheiro"),
      valor: z.union([z.number(), z.string()]).describe('Valor, ex.: 205000 ou "205000,00"'),
      vencimento: z.string().optional().describe("yyyy-mm-dd ou dd/MM/yyyy. Omitido = padrão do modal"),
      descricao: z.string().optional(),
      exibirFinanceiro: z.boolean().optional().describe("Lançar a despesa em Contas a Pagar. Omitido = padrão do modal"),
      lancarValorAVista: z.boolean().optional().describe("Só cartão de crédito"),
      boletoParcelado: z.boolean().optional().describe("Só boleto"),
      numeroParcelas: z.number().int().min(0).optional(),
      valorParcela: z.union([z.number(), z.string()]).optional(),
      transacaoId: z.number().int().positive().optional().describe("Padrão: lido do modal de entrada"),
      dry_run: z.boolean().optional().describe("Padrão true"),
    },
    async ({ veiculoId, dry_run, ...rest }) => {
      try {
        return ok(await addFormaPagamentoCompra(getClient(), veiculoId, { ...rest, dryRun: dry_run !== false }));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "veiculo_compra_forma_excluir",
    `Remove uma linha de forma de pagamento da compra (itemId vem de veiculo_compra_formas_listar). ${WRITE_WARN}`,
    {
      itemId: z.number().int().positive(),
      dry_run: z.boolean().optional().describe("Padrão true"),
    },
    async (p) => {
      try {
        return ok(await removeFormaPagamentoCompra(getClient(), p.itemId, { dryRun: p.dry_run !== false }));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "veiculo_compra_salvar",
    `Salva o modal 'Informações de Entrada' (valor de compra, data, KM, observações, CRV...). Campos omitidos mantêm o valor atual. Bloqueia se a soma das formas de pagamento divergir do valor. ${WRITE_WARN}`,
    {
      veiculoId: z.number().int().positive(),
      valorCompra: z.union([z.number(), z.string()]).optional(),
      dataTransacao: z.string().optional().describe("yyyy-mm-dd ou dd/MM/yyyy [HH:mm:ss]"),
      quilometragem: z.union([z.number(), z.string()]).optional(),
      observacao: z.string().optional(),
      observacaoInterna: z.string().optional(),
      numeroCrv: z.string().optional(),
      consignado: z.boolean().optional(),
      vendedorId: z.union([z.number(), z.string()]).optional(),
      midiaId: z.union([z.number(), z.string()]).optional(),
      clienteId: z.union([z.number(), z.string()]).optional().describe("Proprietário anterior (ClienteRevenda.Codigo)"),
      clienteCrvId: z.union([z.number(), z.string()]).optional(),
      dry_run: z.boolean().optional().describe("Padrão true"),
    },
    async ({ veiculoId, dry_run, ...rest }) => {
      try {
        return ok(await salvarInformacaoCompra(getClient(), veiculoId, { ...rest, dryRun: dry_run !== false }));
      } catch (e) {
        return fail(e);
      }
    },
  );
}
