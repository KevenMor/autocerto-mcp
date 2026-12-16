# AutoCerto Financeiro — extended TypeScript API client

Typed client for the private HTTP endpoints used by `https://sistema.autocerto.com/Financeiro/Consulta`, extended to create/edit DESPESA transactions linked to `Veiculo`, `Cliente/Fornecedor` and `Funcionario`.

## Run

```bash
cd scripts/autocerto/financeiro_api
npm install
npx tsx api_client.ts
```

`main()` performs read-only smoke calls only: summary, form catalogs, three autocomplete lookups and one transaction search. No create/update/delete call runs automatically.

## MCP único (para a IA)

**Tudo do AutoCerto vive em UM só MCP**: `createAutoCertoMcpServer()` em `tools.ts`, exposto por `mcp_server.ts` (stdio) e `http_mcp_server.ts` (HTTP). Não crie outro MCP para AutoCerto; `../despesa_links/` e `../devolucao_api/` são legados (só referência).

```bash
npm run mcp        # stdio
npm run mcp:http   # HTTP
```

Grupos de tools no mesmo servidor:
- **Financeiro**: `financeiro_resumo`, `financeiro_contas`, `financeiro_formas_pagamento`, `financeiro_categorias`, `financeiro_buscar_veiculos`, `financeiro_buscar_clientes`, `financeiro_buscar_funcionarios`, `financeiro_consultar`, `financeiro_lancar`, `financeiro_editar`, `financeiro_excluir`, `financeiro_marcar_pago`.
- **Veículos / documentos / devolução**: `veiculos_*`, `veiculo_*`, `devolucao_*` (ver `tools.ts`).
- **Administrativo e Leads, somente leitura**: `leads_*`, `veiculos_listar_estoque`, `veiculo_detalhe`, `veiculo_fotos`, `veiculo_acessos_site`, `integrador_resumo`, `veiculo_historico_alteracoes`, `clientes_pesquisar` (contratos em `ENDPOINTS_ADMIN_LEADS.md`).

Reinicie o MCP no cliente (Cursor/Claude) após alterar código ou variáveis de ambiente. A entrada do MCP no cliente deve apontar para o `mcp_server.ts` **deste** diretório.

## Login automático (regra obrigatória do projeto, vale para TODAS as tools)

Sessão expirada nunca deve virar erro para o usuário: toda tool (financeiro, veículo, documentos, devolução, admin, estoque, clientes, `leads_*`) renova a sessão sozinha.

- Variáveis (só os nomes; valores ficam no `env` do MCP ou no ambiente, nunca no código): `AUTOCERTO_USER`, `AUTOCERTO_PASS`, `CAPSOLVER_API_KEY`.
- `ensureSession()` roda antes da 1ª chamada; em 401/403 (ou redirecionamento para o login) `renewSession()` faz `loginAutoCerto()` (`auth_login.ts`, reCAPTCHA via CapSolver) e repete a requisição **uma vez**.
- Renovação *single-flight*: chamadas paralelas (ex.: `leads_catalogos`, 6 GETs) compartilham um único login.
- **Não renova em 403 de WAF** (Akamai bloqueia IP de VPS/datacenter): nesse caso use `AUTOCERTO_PROXY` (proxy residencial BR).
- Sem as 3 variáveis, o erro lista quais faltam. `npm run login` faz o login manualmente e grava `.session-cookie`.
- Pontos de entrada: `api_client.ts` (`request`, `postMultipart`), `readonly_probe.ts` (`probeRequest`: leads/admin) e `devolucao_client.ts`.

## Implemented endpoints

| Method | HTTP | URL / params | Purpose |
|---|---|---|---|
| `getFilterAccounts()` | GET | `/Agencia/ObterContasFiltro?todas=false` | Accounts for search filter |
| `getAccounts()` | GET | `/Agencia/ObterContasSelect/` | Accounts for transaction form (`ContaBancaria.Codigo`) |
| `getPaymentMethods()` | GET | `/Financeiro/ObterFormadePagamento/1` | Payment methods (`FormaPagamento.Codigo`) |
| `getCategories(filterType)` | GET | `/CategoriaTransacao/ObterCategoriasFiltro/{0\|1\|2}` | Categories for filters |
| `getFormCategories(transactionType)` | GET | `/CategoriaTransacao/ObterCategoriasSelect/{1\|2}` | Receita/despesa form categories |
| `getSummary()` | GET | `/Financeiro/ResumoFinanceiro` | Financial totals envelope |
| `searchVehicles(query, statusVehicle, page?)` | GET | `/Veiculo/ObterVeiculosAutoCompletePorStatus/?q={query}&page={page?}&parametro={statusVehicle}` | Vehicle autocomplete; `parametro` comes from `#statusVeiculo` |
| `searchClientsOrSuppliers(query, page?)` | GET | `/Cliente/ObterTodosClientesAutoComplete/?q={query}&page={page?}` | Client/supplier autocomplete |
| `searchEmployees(query, page?)` | GET | `/Usuario/ObterUsuariosAutoComplete/?q={query}&page={page?}` | Employee autocomplete |
| `searchTransactions(params)` | POST | `/Financeiro/Consultar?Length={length}` with `buildSearchBody()` form fields | Search; returns parsed HTML table rows |
| `getNewTransactionForm(type)` | GET | `/Financeiro/NovaTransacao/{1\|2}` | New transaction modal HTML |
| `getEditTransactionForm(code)` | GET | `/Financeiro/EditarTransacao/{code}` | Edit modal HTML |
| `getAttachments(code, folderTemp)` | GET | `/Documento/ObterAnexos?id={code}&tipo=1&folderTemp={folderTemp}` | Attachment modal HTML |
| `saveTransaction(input)` | POST | `/Financeiro/SalvarTransacao?Length=10` with `buildSaveBody()` form fields | Create (`Codigo=0`) or update (`Codigo=id`) |
| `updateTransactionFromForm(code, changes)` | GET + POST | `EditarTransacao/{code}` then `SalvarTransacao?Length=10` | Fetch current form values, apply changes, update |
| `deleteTransaction(code)` | GET | `/Financeiro/ExcluirTransacao/{code}` | Delete one transaction |
| `deleteTransactions(codes)` | GET | `/Financeiro/ExcluirTransacaoSelecionadas?idTransacoes={csv}` | Bulk delete |
| `markPaid(code)` | GET | `/Financeiro/MarcarComoPago/{code}` | Mark as paid |
| `markAudited(code)` | GET | `/Financeiro/MarcarComoAuditado/{code}` | Mark as audited |
| `markAuditedSelected(codes)` | GET | `/Financeiro/MarcarComoAuditadoSelecionados?idTransacoes={csv}` | Bulk mark as audited |
| `partialPayment(code)` | GET | `/Financeiro/PagamentoParcial/{code}` | Partial-payment modal HTML |
| `installments(code)` | GET | `/Financeiro/Reparcelamento/{code}` | Installments modal HTML |
| `cloneTransaction(code)` | GET | `/Financeiro/ClonarTransacao/{code}` | Clone modal HTML |
| `downloadReceipt(code)` | GET | `/Financeiro/ImpressaoReciboFinanceiro?id={code}` | Receipt binary/PDF |
| `receiptUrl(code)` | local | `/financeiro/ImpressaoReciboFinanceiro/{code}` | Direct receipt link (no request) |

### Autocomplete response shape

```ts
interface AutoCompleteOption {
  id: string;
  text: string;
}
```

Observed samples:

```json
GET /Veiculo/ObterVeiculosAutoCompletePorStatus/?q=AAA-1234&parametro=1
[{"id":"5792033","text":"POLARIS RZR PRO XP SPORT TURBO 4X4 (UTV) 2021 (AAA-1234) "}]
```

```json
GET /Cliente/ObterTodosClientesAutoComplete/?q=PPL
[{"id":"1020543","text":"PPL MOTORS LTDA (55.291.115/0001-74)"}]
```

```json
GET /Usuario/ObterUsuariosAutoComplete/?q=ANA
[{"id":"44481","text":"ANA JULIA CASSIOLATO BARROSO "},{"id":"80778","text":"ANA PAULA"}]
```

Vehicle autocomplete has `minimumInputLength: 3` in the portal. `text` values can contain trailing spaces; the client preserves them verbatim.

## Search behavior

The search endpoint returns an HTML fragment, not JSON. `parseTransactionSearchHtml()` extracts `.tabelaPaginacaoPage tbody tr` rows, including transaction IDs, dates, description, category, amounts, paid/audited flags and receipt links. Search requires at least one meaningful filter; defaults are `tipoTransacaoFiltro=1`, `filtro=1`, `valorInicial=0,00`, `valorFinal=0,00`.

`buildSearchBody(params)` fields:

| Param | Form field | Default |
|---|---|---|
| `code` | `codigoTransacao` | `""` |
| `type` | `tipoTransacaoFiltro` | `1` |
| `paid` | `pago` | `-1` |
| `startDate` | `dataInicial` | `""` |
| `endDate` | `dataFinal` | `""` |
| `paymentStartDate` | `dataInicialPagto` | `""` |
| `paymentEndDate` | `dataFinalPagto` | `""` |
| `competenceStart` | `competenciaInicial` | `""` |
| `competenceEnd` | `competenciaFinal` | `""` |
| `audited` | `auditado` | `-1` |
| `description` | `descricao` | `""` |
| `filter` | `filtro` | `1` |
| `initialAmount` | `valorInicial` | `0,00` |
| `finalAmount` | `valorFinal` | `0,00` |
| `category` | `categoria` | omitted when empty |
| `account` | `contaBancariaConsulta` | omitted when empty |
| `supplier` | `fornecedorFiltro` | omitted when empty |
| `paymentMethod` | `FormaPagamentoConsulta` | omitted when empty |
| `vehicle` | `filtroVeiculo` | omitted when empty |
| `employee` | `filtroFuncionario` | omitted when empty |

## Save body

`buildSaveBody(input)` sends `application/x-www-form-urlencoded`. Relevant linked-entity fields:

| `SaveTransactionInput` field | Form field | Captured value in test |
|---|---|---|
| `vehicleCode` | `Veiculo.Codigo` | `5792033` |
| `clientCode` | `ClienteRevenda.Codigo` | `1020543` |
| `employeeCode` | `Funcionario.Codigo` | `44481` |
| `expenseType` | `rbnTipoDespesa` | `False` (employee mode) |
| `costInVehicle` | `CustoVeiculo` | `true` + hidden `false` pair |
| `statusVehicle` | `statusVeiculo` | `1` |
| `rateioType` | `tipoRateio` | `1` |

The portal serializes `CustoVeiculo` twice when checked (`true` then hidden `false`); the client mirrors this. When unchecked it sends only `false`.

Other fields kept from previous implementation: `confirmacaoCadastro=false`, `folderTempAnexos`, `Codigo`, `Auditado`, `DataCadastro`, `DataBaixa`, `CodigoOfx`, `Financeira.Codigo`, `NumeroParcelas`, `ValorParcela`, `DataPrimeiraParcela`, `FormaPagamentoTransacaoVeiculo.Codigo`, `IdTransacaoVeiculo`, `TipoTransacaoVeiculo`, `IdTransacaoMaster`, `Valor`, `VeiculoComprado`, `CodigoRetornoFinanciamento`, `ValorRetornoFinanciamento`, `PagamentoParcial`, `tipoTransacao`, `CategoriaTransacao.Codigo`, `ContaBancaria.Codigo`, `Descricao`, `SubTotal`, `DataTransacao`, `FormaPagamento.Codigo`, `Pago`, `Competencia`, `ValorJuros`, `ValorDesconto`, `DataPagamento`, `ExibirFinanceiro`, `RepetirTransacao`, `NumeroParcela`, `files[]`, `Observacao`.

`folderTempAnexos` is a new UUID for creates and empty string for updates, matching the browser.

## Create / update / delete example

```ts
import { AutoCertoClient } from "./api_client.ts";

const client = new AutoCertoClient();

const vehicles = await client.searchVehicles("AAA-1234", 1);
const clients = await client.searchClientsOrSuppliers("PPL");
const employees = await client.searchEmployees("ANA");

const created = await client.saveTransaction({
  type: 2,
  vehicleCode: vehicles[0].id,
  clientCode: clients[0].id,
  employeeCode: employees[0].id,
  expenseType: "False",
  costInVehicle: true,
  categoryCode: "139725",
  accountCode: "4684",
  paymentMethodCode: "13",
  description: "DESPESA COM VEÍCULO E FUNCIONÁRIO",
  subtotal: "123,45",
  transactionDate: "23/11/2026",
  competence: "23/11/2026",
  statusVehicle: 1,
  rateioType: 1,
});

const id = created.ValueResult;
await client.updateTransactionFromForm(id, { description: "DESPESA EDITADA" });
await client.deleteTransaction(id);
```

`rbnTipoDespesa=False` hides the supplier div visually, but the browser still posts `ClienteRevenda.Codigo`; the test confirmed both codes are persisted together.

## Verified behavior

Captured on 2026-11-23:

- DESPESA `14195846` created with `Veiculo.Codigo=5792033`, `ClienteRevenda.Codigo=1020543`, `Funcionario.Codigo=44481`, `CustoVeiculo=true`, `rbnTipoDespesa=False`.
- `POST /Financeiro/SalvarTransacao?Length=10` returned `Success=true`, `ValueResult=14195846`.
- `GET /Financeiro/EditarTransacao/14195846` reloaded all three codes and checked `CustoVeiculo`.
- `GET /Financeiro/ExcluirTransacao/14195846` returned `Success=true`, `Message="Transação removida com sucesso"`.
- Test transaction was removed.
- Previous verification (same client family): receita `14192489` and despesa `14192561` created/edited/deleted successfully; all removed.

## Notes

- Uses native `fetch`; `httpcloak` was not required because session-cookie XHR calls work directly.
- Numeric values use Brazilian formatting (`123,45`, `0,00`) in form bodies.
- JSON envelopes: `SalvarTransacao`, `ExcluirTransacao`, `ResumoFinanceiro`, autocomplete lookups and form catalogs. HTML: search and modal endpoints. Binary: receipts.
- Do not run mutation examples against production data unless intentional.
