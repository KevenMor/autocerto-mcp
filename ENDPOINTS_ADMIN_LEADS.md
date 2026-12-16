# AutoCerto — catálogo de endpoints: Administrativo + Leads

Mapeado por GET somente-leitura (`readonly_probe.ts`) contra produção. Nenhuma escrita foi executada.
Sem dados pessoais: ids, placas, CPF, telefones e e-mails foram omitidos ou trocados por `{placeholder}`.

Legenda: **LEITURA** = confirmado com HTTP 200 · **LEITURA (POST)** = busca que usa POST, confirmada (lista fechada no guard) ·
**ESCRITA** = só documentada, NÃO implementar · **?** = não confirmado.

Convenções: host `https://sistema.autocerto.com`, cookie `.AspNet.ApplicationCookie`.
Endpoints "ajax" aceitam `X-Requested-With: XMLHttpRequest`. Escritas exigem header `__RequestVerificationToken`.

---

## 1. Leads

### 1.1 Webhook oficial (única interface de máquina documentada — FAQ art. 75)
- AutoCerto faz POST JSON UTF-8 para URL do cliente, a cada ≤30 min, timeout 30 s; 2xx = entregue, senão reenvia no ciclo seguinte.
- Header opcional `Authorization: Bearer <token>`.
- Payload (vazio = `""`): `id, idLoja, loja, nome, email, telefone, telefone2, cpf, dataLead (ISO8601), midia, veiculo, placa, teor`.
- Ativação: e-mail a suporte@autocerto.com com URL e token (configuração do lado do AutoCerto, não é código nosso).
- Receptor: **não implementado** (exigiria URL pública e token).

### 1.2 Leitura via sessão (JSON, GET) — todos LEITURA
| Caminho | Parâmetros | Retorno |
|---|---|---|
| `/Lead/ListaContadores` | — | contadores por pasta |
| `/Lead/ListaPagina` | `pasta, busca, vendedores, midias, temperaturas, marcadores, equipe, pagina, ordem, recontar` | 25 cards/página + `total` |
| `/Lead/ConsultaPagina` | `pagina, dataInicial, dataFinal` + filtros abaixo | envelope `{ok,mensagem,pagina,leads[],total,resumo{},temMais,limitado,teto:20000,permissoes{}}` |
| `/Lead/ConsultaClientes` | `busca` (≥2 letras), `pagina` | clientes ligados a leads |
| `/Lead/MarcadoresDaLoja` | — | catálogo de marcadores |
| `/Administrativo/ObterMidias` | — | catálogo de mídias/origens |
| `/Lead/ObterSubStatus` | `finalizado=false` | sub-status |
| `/Lead/ObterLeadInteresseSelectObject` | — | tipos de interesse |
| `/Lead/ObterLeadInteresseSelectObjectBuscaLead/` | — | idem (filtro da consulta) |
| `/Lead/KanbanColunas` | — | chaves das colunas do Kanban |
| `/Usuario/ObterVendedoresLead` | `id=0` | vendedores |

**Pastas** (`pasta=`): `pend, semv, semapoio, pri, and, atr, ag, agatr, aghoje, agfut, aprov, todos, hoje`.

**Filtros de `ConsultaPagina`**: `dataInicial, dataFinal, outraData*, status[], vendedor[], apoio[], midia[], situacao[], temperatura[], marcador[], agendamento, passouPelaIa, nome, telefone, email, cpf, veiculo, numeroProposta, interesse, loja, ordem, crescente`.
Limites: só últimos 6 meses (regra do sistema), teto 20.000 linhas, 25/página.

**Campos do card (`ListaPagina`, 40)**: IdLead, IdCliente, Nome, Telefone, Midia, IdMidia, MidiaLogo, Carro, Versao, Placa, AnoFabricacao, AnoModelo, Preco, Status, IdSubStatus, SubStatus, Termometro, IdResponsavel, Responsavel, IdSupervisor, Supervisor, DataLead, DataUltimoAndamento, DataAgendamento, TipoAgendamento, Favorito, IaStatus, UltimaMensagem, Audio, NaoLidas, Verificado, VerificadoSupervisor, NaoLido, FotoMessenger, Interesse, Previa, PreviaTipo, UltimaDe, UltimaDeUsuario, Marcadores.

**Linha de `ConsultaPagina` (35 chaves)**: inclui Cpf, Email, Teor, Veiculo, Placa, Midia, MotivoFinalizacao. É a fonte equivalente ao payload do webhook, retroativa (6 meses).

**Ligação lead → veículo**: pelos campos `Carro/Versao/Placa/Preco` (card) ou `Veiculo/Placa` (consulta); o id do veículo não vem no card.

### 1.3 Leads — pendentes / sem confirmação
| Caminho | Situação |
|---|---|
| `/Lead/ConsultaIds` | **?** não chamado |
| `/Lead/KanbanLeva` | **?** exige chave de coluna válida de `KanbanColunas` |
| `/Usuario/ObterUsuariosLeadConsulta/` | 200, corpo vazio |
| `/Lead/RespostasRapidas` | 500 (parâmetros desconhecidos) |
| `/Lead/Aberto/{id}`, `/Lead/Conversa`, `/Lead/Detalhes/{id}` | **?** detalhe e conversa. **Risco:** abrir pode marcar o lead como lido/verificado. Não chamados e **bloqueados em código** (`DENY_SIDE_EFFECT_GET`). |
| `/Lead/ConsultaExportar` | **?** exporta Excel/PDF; não chamado de propósito; bloqueado em código |

**Formatos de resposta confirmados (contagens de produção em 2026-11-28, sem alteração durante o mapeamento)**
- `ListaContadores` → `{ok, mensagem, pastas, chegaramHoje, porVendedor, visiveis}`.
- `ListaPagina` → `{ok, mensagem, pasta, ordem, pagina, porPagina:25, total, cards[], trocar}`; `pasta=todos` → total 90.
- `ConsultaPagina` → 25 linhas por página, `total`, `temMais`; janela de 60 dias → 172 leads.
- Catálogos: mídias 51, sub-status 3, vendedores 1, interesses 5.

### 1.4 Leads — ESCRITA (não implementar)
`/Lead/ProximoDaFila`, `/Lead/Ligar`, `/Lead/FinalizarEmMassa`, `/Lead/TransferirEmMassa`, e demais ações de finalizar, reabrir, transferir, marcar e responder.

---

## 2. Veículos / Estoque

### 2.1 Lista — LEITURA
- Página: `GET /Veiculo/Lista`.
- Dados: `GET /Veiculo/ObterVeiculosAjax[?query]` → **fragmento HTML** com JSON embutido `"veiculos":{ "{id}": {...} }`.
  - JSON por veículo: `{nome, ano, versao, placa, transferir, site (URL pública), celulas{portalId:{e,pub,old,p,d,u,cad,rev,s,pp}}}`.
  - HTML por linha: `data-eg-veiculo={id}`, capa, "N dias" em estoque, "Última modificação" (atributo title), ativo no site, preços `data-eg-preco=site|classificados` com `data-valor="214900.00"`.
  - Planos de portal: portal 3 (MercadoLivre) e 28 (NaPista) com cotas.
  - Paginador: "Mostrando <strong>1 a 50</strong> de <strong>50</strong>".
- Query montada por `montarQuery`: omite parâmetros iguais ao padrão; `sortOrder` só se >1; `page` só se >1.
- Resultado observado: padrão e `Status=0` → 50; `Status=1` (Ativo) → 32; `Status=3` (Inativo) → 18; `page=2` → vazio.

### 2.2 Filtros — `GET /Veiculo/FiltroLista` (HTML do formulário) — LEITURA
Nomes: AnoAte, AnoDe, Cambio, Carroceria, Combustivel, Consignado, Marcador, Placa, PrecoAte, PrecoDe, Publicacao, QtdFotos, Status, TempoEstoque, TipoVeiculo, ZeroKM, blindado, kmAte, kmDe, reservado, BuscaRapida, TipoListagem, UnidadesAmarracao, filial.

Valores:
- Status: 0 Todos, 1 Ativo, 3 Inativo.
- TempoEstoque: 0/30/60/90/120/180. QtdFotos: -1/0/4/10/20. TipoVeiculo: ''/Carro/Moto.
- Cambio: 1 Automático, 2 Automático Sequencial, 3 CVT, 4 Manual, 5 Semi-Automático.
- Combustivel: 1 Álcool, 2 Álcool e GNV, 3 Diesel, 4 Gasolina, 5 Flex e GNV, 6 Flex, 7 Gasolina e Elétrico, 8 Gasolina e GNV, 9 Elétrico, 10 Diesel e Elétrico.
- Publicacao: P/N/D + id do portal (P3, N3, D3, P28, N28, D28).

### 2.3 Detalhe — `GET /Veiculo/Editar/{id}` (HTML, ~139 KB) — LEITURA
- Campos de valor direto: Codigo, folderTemp, fotosDel, posicoes, alteracaoFoto, paginaRetorno, codigoAvaliacaoVeiculo, isZeroKM, Placa, Video, Cilindrada, kilometragem, isKMVisivel, Portas, Chassi, Renavan, Preco, PrecoClassificados, Observacao, isObservacaoPadraoClassificados, ObservacaoClassificados, acCvPortalPrModo, acCvPortalObModo, `opcionais` (87 checkboxes, marcados = selecionados).
- Selects vêm vazios no HTML; o JS `cadastro-veiculo.js` os preenche a partir de `<script type="application/json" id="acCvDadosJson">`:
  `{codigo, novo, tipo, folderTemp, marca, modelo, anoFab, anoMod, versao, combustivel, cor, cambio, portas, categoria, fipe{valor,referencia,codigo}, urlEstoque}`.
  Os valores são ids; os nomes vêm dos catálogos `Obter*` (seção 2.5). O parser `getVehicleCadastroBootstrap` em `api_client.ts` já lê esse bloco.
- Fotos: `<ul id="acCvFotoLista">` com `<li class="ac-cv-ph" data-id data-tipo data-selo>`; a primeira é a capa; URL `https://www.autocerto.com/fotos/{loja}/{veiculo}/{n}_{hhmmss}.jpg`.

### 2.4 Outros por veículo — LEITURA
| Caminho | Resultado |
|---|---|
| `/Veiculo/InformacoesIntegradorDados/{id}` | 200 JSON `[]` (vazio) nos veículos testados |
| `/Veiculo/GraficoAcesso/{id}` | 200 HTML modal "Acessos no site" (parseado em `acessosSite`) |
| `/Veiculo/HistoricoOLX/{id}` | 500 (página de erro; rota ou parâmetros incorretos) |
| `/Veiculo/CadastroAdm` | 200 HTML do formulário de cadastro (campos como em 2.3 + NumeroMotor, consignado, hdfCodigoVersao) |
| `/Veiculo/Detalhes/{id}` | **?** referenciado pelo log; não chamado |

### 2.5 Catálogos do cadastro (já usados pelas tools existentes) — LEITURA
`/Veiculo/ObterMarcasPorTipo/`, `ObterModelosPorMarca/`, `ObterAnoFabricacao/`, `ObterAnoModelo/`, `ObterVersoes/`, `ObterCor/`, `ObterCambio/`, `ObterCombustivel/`, `ObterPortas/`, `ObterCategoriaVeiculo/{1|2|3}`, `SugerirCategoriaVeiculo`, `GraficoHistoricoFipe/`.

### 2.6 Veículos — ESCRITA (não implementar)
`/Veiculo/Salvar` (carrega folderTemp, fotosDel, posicoes, alteracaoFoto), `AlterarPrecoSite`, `AlterarPrecoClassificados`, `ExcluirVeiculoClassificados/`, `Duplicar/`, `CompartilharRedeSocial/`, `CriacaoStory/`, `SalvarCompartilhamentoRedeSocial`, `SalvarVersaoIntegrador`, `InfoAtualizarAnuncios/{id}`, `DownloadFotos/{id}` (download), upload/ordem/exclusão de foto (endpoint de upload nunca capturado; ver §6).

---

## 3. Clientes

| Caminho | Tipo | Observação |
|---|---|---|
| `/Cliente/Lista` | LEITURA (página) | formulário de filtros |
| `/Cliente/Pesquisar?Length=7` | **LEITURA (POST)** | GET dá 404. POST urlencoded, sem token anti-forgery. Campos confirmados: `buscaRapida`, `tipoCadastro` (0 Todos, 1 Cliente, 2 Fornecedor), `cidade`; a tela ainda tem `veiculoInteresse`, `veiculoComprado`, `veiculoVendido`, `diaNascimento`, `mesNascimento`, `dataInicialCompra/FinalCompra`, `dataInicialVenda/FinalVenda` (não testados). Devolve a **lista completa como fragmento HTML** (~3,4 MB para 1180 cadastros; sem paginação). Tabela com 15 `<td>` por linha: ações (`/Cliente/Detalhes/{id}`), Nome, E-mail, Tel, Tel2, Aniversário, CPF/CNPJ, CEP, Endereço, Número, Complemento, Bairro, Cidade, UF, Data de nascimento; há tabela duplicada oculta (deduplicar por id). Contagens: `tipoCadastro=0` → 1180; `=2` → 699. **Contém muito dado pessoal** — o parser `parseClientesHtml` só expõe contato com `incluirContato=true`. |
| `/Cliente/Cadastro` | LEITURA (página) | campos do formulário: Codigo, TipoPessoa, Nome, NomeFantasia, CPF, RG, Orgao, DataNascimento, Sexo, EstadoCivil, NomeMae, NomePai, Email, Telefone1, Telefone2, TelefoneComercial, endereço (CEP, Endereco, NumeroEndereco, Complemento, Bairro, Cidade, Estado), dados da empresa (…Empresa, InscricaoEstadual, InscricaoMunicipal, Cargo, Salario, DataAdmissao), dados bancários (Banco, Agencia, Conta, TipoContaBancaria, ChavePix, TipoPix), Instagram, Facebook, Observacao, isCliente, isFornecedor, ClienteDesde, DataCadastro |
| `/Cliente/Detalhes/{id}` | **?** referenciado; precisa de id de cliente (obtido por `Pesquisar` ou `Lead/ConsultaClientes`) |
| `/Cliente/ObterTodosClientesAutoComplete`, `ObterClientesAutoComplete` | LEITURA (já usados no MCP) |
| `/Cliente/Salvar` | **ESCRITA** (POST nunca capturado) |
| `/Cliente/Importacao` | **ESCRITA** (upload de planilha; template na tela) |

---

## 4. Integrador / Portais

| Caminho | Tipo | Conteúdo |
|---|---|---|
| `/Integracao/Gerenciar` | LEITURA (página) | hub; traz `__RequestVerificationToken` |
| `/Integracao/PortaisIntegrados` | LEITURA (HTML 7 KB) | por portal: nome, conta, data de integração, plano e uso ("Diamante 0 de 20", "Prata sem limite"). Portais atuais: MercadoLivre, NaPista. **Traz o e-mail de login do portal (dado pessoal): nenhuma tool devolve esse campo.** |
| `/Integracao/PortaisNaoIntegrados` | LEITURA (HTML 6,6 KB) | disponíveis: Autoline, CarroSP, ChavesNaMao, MobiAuto, OLX, SoCarrao, UsadosBR, WebMotors (links `/Integracao/AdicionarClassificado/{portalId}`) |
| `/Relatorio/Integracao` | LEITURA (página) | form `POST /Relatorio/PesquisarRelatorioIntegracao` com `tipoResultado`, `unidade`, `exportar` |
| `/Relatorio/PesquisarRelatorioIntegracao` | LEITURA (GET 200, HTML 4,5 KB) | estoque total, portais com plano, planos no limite, uso por plano |
| **ESCRITA** | | `/Integracao/AtualizarPacoteMidia`, `/Integracao/ExcluirIntegracao/`, `/Integracao/EditarSenha/{id}`, `/Integracao/AdicionarClassificado/{id}`, `/Veiculo/InfoEnviarTodosVeiculos/{portalId}` |

---

## 5. Log de alterações (FAQ art. 40) e relatórios

| Caminho | Tipo | Observação |
|---|---|---|
| `/LogSistema/Index` | LEITURA (página) | filtros: Área (Veículo, Cliente, Lead, Integrador, Financeiro…), Responsável, período De/Até, Ação (`acHsAcao`: vazio Todas, 1 Cadastro, 2 Edição, 3 Exclusão) |
| `/LogSistema/Consultar` | **LEITURA (POST)** | Confirmado. Corpo urlencoded `traditional`: `area, usuario, acao (1 Cadastro, 2 Edição, 3 Exclusão; vazio = todas), busca, unidade[], dataInicial (YYYY-MM-DD), dataFinal, pagina`. `pagina` começa em **0**, 50 itens por página. Validação: as duas datas são obrigatórias, `fim >= início`, período máx. 6 meses. Resposta `{Success, Message, Itens[], Total, Usuarios}`; item: `Dia/Data, Hora, NomeUsuario, Unidade, Tipo (1/2/3), Acao, Descricao (placa entre parênteses no fim), Veiculo (id), Area, Observacao`. Implementado em `historicoAlteracoes` |
| `/Relatorio/LogAcesso` | LEITURA (página) | log de acessos |
| `/Relatorio/Estoque`, `Desempenho`, `VisitasPorVeiculo`, `VendasPorPeriodo`, `ComprasPorPeriodo`, `Comissoes`, `Financiamento`, `NotaFiscal`, `OrdemServico` | páginas listadas no menu; **?** dados não analisados |
| `/Administrativo/Performance`, `/Administrativo/Veiculos`, `/Home/IndexAdministrativo` | páginas (200 em `IndexAdministrativo`) |

Rotas inexistentes (404): `/Veiculo/Estoque|Inativos|Vendidos`.

---

## 6. Lacunas conhecidas
1. Detalhe, conversa e histórico de lead (risco de marcar como lido) — pedir autorização para abrir UM lead, ou HAR de navegação.
2. POSTs de busca: `Cliente/Pesquisar` e `LogSistema/Consultar` já estão na lista de exceção do guard e confirmados. Os de `Relatorio/*` (além do GET `PesquisarRelatorioIntegracao`) continuam fora.
3. Upload/ordem/exclusão de foto: só observável por HAR (não por GET).
4. Exportação de leads (`ConsultaExportar`): não observada.
5. Candidatos GET ainda não sondados: `/Veiculo/ObterCarroceriaFiltro/`, `/Veiculo/DescritivoVeiculoOpcoes/`, `/Veiculo/InfoExcluirAnuncios/`, `/Veiculo/InfoRecadastrarMidia/`, `/Veiculo/InfoTransferencia/`, `/Veiculo/QrCode/`, `/Repasse/ObterInteracoesChat?idChatRepasse=`.

## 7. Guarda de leitura
`readonly_probe.ts` → `assertReadOnly(method, path)`:
- só GET, mais uma lista fechada de dois POSTs de pesquisa (`POST_READ_WHITELIST`, comparação exata de caminho): `/Cliente/Pesquisar` e `/LogSistema/Consultar`;
- `DENY_PATH` bloqueia verbos de escrita/ação (Salvar, Excluir, Alterar, Atualizar, Enviar, Finalizar, Transferir, Login, Logout, Baixar…), por isso `InfoAtualizarAnuncios` não é sondável;
- `DENY_SIDE_EFFECT_GET` bloqueia GETs com efeito colateral provável: `/Lead/(Aberto|Conversa|Detalhes|ConsultaExportar|ConsultaIds)`;
- só o host `sistema.autocerto.com`; `redirect:"manual"` (redirecionamento para `/auth` = sessão expirada); WAF Akamai reportado como bloqueio (sem renovar); cookie nunca impresso.
- **Login automático (regra obrigatória):** o próprio `probeRequest` chama `ensureSession()` antes e, ao detectar sessão expirada, `renewSession()` (single-flight, `AUTOCERTO_USER`/`AUTOCERTO_PASS`/`CAPSOLVER_API_KEY`) e repete **uma vez**. O login (`/Auth/Autenticar`) é feito só por `auth_login.ts`, nunca por `probeRequest`, e continua bloqueado em `DENY_PATH`.
- Verificado com 24 casos (escritas, host externo, caixa diferente, GETs de leitura): todos conforme o esperado.

## 8. Tools MCP somente leitura (servidor v1.6.0)
Registradas em `tools.ts` (`registerReadOnlyAdminLeadTools`), todas via `readonly_probe.ts`. Dados pessoais ficam ocultos por padrão.

| Tool | Fonte | Observação |
|---|---|---|
| `leads_contadores` | `/Lead/ListaContadores` | |
| `leads_listar` | `/Lead/ListaPagina` | 25 por página. **Saída restrita** (ver abaixo) |
| `leads_consulta` | `/Lead/ConsultaPagina` | **Saída restrita**; sem opção para liberar outros campos |
| `leads_buscar_clientes` | `/Lead/ConsultaClientes` | **Saída restrita** (nome, telefone, `UltimoVeiculo`, `UltimaData`) |

**Saída das tools de lead (decisão do dono do sistema):** as três tools acima devolvem somente
`nome`, `telefone` (11 dígitos sem máscara), `veiculoInteresse`, `dataLead` (`YYYY-MM-DD`) e `horaLead` (`HH:MM:SS`,
horário local do AutoCerto, vindo de `DataLead`). CPF, e-mail, telefone 2, responsável, status, mídia, placa,
mensagens e prévias nunca saem do código (`resumirLead` em `leads_client.ts` copia só esses cinco campos).
Os filtros de entrada continuam disponíveis (mídia, vendedor, status, nome, veículo). `leads_contadores` e
`leads_catalogos` não trazem dado pessoal e seguem sem alteração.
| `leads_catalogos` | 6 GETs de catálogo | mídias, sub-status, vendedores, marcadores, interesses, kanban |
| `veiculos_listar_estoque` | `/Veiculo/ObterVeiculosAjax` | status 0/1/3 |
| `veiculo_detalhe` | `/Veiculo/Editar/{id}` | campos, opcionais, fotos |
| `veiculo_fotos` | `/Veiculo/Editar/{id}` | só lista, não envia/ordena/exclui |
| `veiculo_acessos_site` | `/Veiculo/GraficoAcesso/{id}` | |
| `integrador_resumo` | `/Relatorio/PesquisarRelatorioIntegracao` | sem e-mail de portal |
| `veiculo_historico_alteracoes` | `POST /LogSistema/Consultar` | padrão 30 dias, 3 páginas (máx. 20) |
| `clientes_pesquisar` | `POST /Cliente/Pesquisar` | sem contato por padrão; `incluirContato=true` libera |

Escritas (cadastrar veículo/cliente, fotos, preço, finalizar/transferir lead) **continuam sem tool**, só documentadas nas seções acima.
