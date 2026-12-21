# Auditoria dos cálculos de renda fixa

## Escopo e critérios

Leitura da `SPECIFICATION.md` (RF-02, RF-04, RF-06, RF-07, seções 6.1–6.8 e 10), dos módulos de valuation, dados, rotas, persistência, interface e testes. Nenhum código de produção, fórmula ou teste foi alterado nesta etapa.

Os valores de referência abaixo são vetores matemáticos sintéticos, identificados como tais; não são ofertas de mercado nem valores da carteira. As contas foram feitas a partir das fórmulas descritas, sem executar o código da aplicação. As células dependentes de extrato/corretora estão marcadas como **A PREENCHER (valor da corretora)**. A tabela de IOF atual no código não foi validada juridicamente; valores líquidos que a usam são condicionais a essa tabela.

- **ERRO**: contradiz uma regra explícita da spec ou deixa de atender requisito explícito.
- **APROXIMAÇÃO**: convenção aproximada prevista/aceita para o MVP, com impacto identificável.
- **DÚVIDA**: depende de fonte primária, convenção do produto ou decisão ainda não confirmada.

## 1. Inventário das funções de cálculo

### `backend/app/valuation.py`

#### `count_business_days(start, end)` — linha 48

- **Regra/unidades:** conta datas de `start + 1 dia` até `end`, inclusive, somente quando segunda a sexta. Entrada e saída são datas e contagem inteira de dias úteis.
- **Convenção:** não conta o próprio dia da aplicação; conta o dia final se for dia de semana. Não consulta calendário de feriados.
- **Arredondamento:** nenhum.
- **Spec:** corresponde à aproximação explicitamente descrita em 6.3. **APROXIMAÇÃO**: cada feriado nacional em dia de semana pode adicionar um dia de rendimento. Em uma taxa prefixada efetiva de 12% a.a., isso representa aproximadamente 0,045% do saldo por feriado — cerca de R$ 0,45 por R$ 1.000, antes de impostos.

#### `calculate_gross_value(...)` — linha 58

- **Prefixado:** `bruto = principal × (1 + taxa_anual/100)^(dias_úteis/252)`. Principal em reais; taxa contratada em percentual anual efetivo (por exemplo, `12` significa 12%); saída em reais.
- **CDI e IPCA+:** delega às funções abaixo. O cálculo é feito em `Decimal`, com precisão local 28.
- **Datas:** por padrão, limita a data efetiva ao vencimento. Se a data efetiva for anterior à aplicação, devolve o principal — não zero. `allow_post_maturity=True` permite extrapolar, mas o fluxo realista usa a limitação normal.
- **Arredondamento:** valor bruto é arredondado a centavos, `ROUND_HALF_UP`, ao final desta função. Valores de cada investimento são, portanto, arredondados antes da agregação do portfólio.
- **Achado:** devolver o principal antes da aplicação conflita com 6.6 (contribuição zero antes da aplicação). O dashboard da visão padrão `single` não neutraliza esse valor. **ERRO**, impacto potencial igual ao principal inteiro exibido antes da aplicação.

#### `_calculate_cdi(...)` — linha 241

- **Fórmula:** para cada dia de semana no período, `fator_dia = (1 + CDI_dia/100)^(percentual_contratado/100)`; `bruto não arredondado = principal × produto(fator_dia)`. O valor SGS é tratado como percentual diário; a taxa do contrato também é percentual. A 100% do CDI, o fator coincide com `1 + CDI_dia/100`; a 110%, o expoente é 1,1 — não se multiplica linearmente a taxa diária por 1,1.
- **Períodos sem publicação:** usa a última observação anterior disponível. Para datas futuras à referência (`as_of`), fixa a última taxa observada. Também carrega a última taxa para dias úteis sem observação dentro do período.
- **Arredondamento:** não arredonda cada taxa/fator diário; o bruto só é arredondado por `calculate_gross_value`.
- **Unidade SGS 12:** `market_data.py` lê o campo `valor` como `Decimal` sem conversão, e esta função divide-o por 100. Logo, o código **pressupõe** valor em percentual ao dia. A resposta JSON da API não carrega unidade. A página de metadados oficial do SGS não pôde ser consultada nesta auditoria (resposta HTTP 403); a unidade fica **DÚVIDA**, não confirmada por fonte primária aqui. Se a unidade presumida estivesse errada, o impacto poderia ser material.
- **Frescor:** não há idade máxima da última observação. O carregamento para a frente é ilimitado até `as_of`/data futura. **DÚVIDA** quanto ao tratamento correto do dia mais recente ainda não publicado e feriados; em 100% do CDI, um dia diário de 0,05% equivale a cerca de R$ 0,50 por R$ 1.000.

#### `_calculate_ipca_plus(...)` — linha 286

- **Fórmula:** para cada mês coberto, `fator_IPCA_m = (1 + taxa_mensal/100)^(dias_cobertos/dias_do_mês)`. Multiplica os fatores mensais e o spread: `fator_spread = (1 + spread_anual/100)^(dias_úteis/252)`. `bruto = principal × produto(fator_IPCA_m) × fator_spread`. A taxa mensal e o spread são percentuais; dias cobertos são dias corridos inclusivos e o spread usa a contagem de dias de semana acima.
- **Pro rata e defasagem:** a fração do mês usa o número de dias corridos cobertos dividido pelo total de dias daquele mês. A função indexa a taxa pelo mês da data SGS e não aplica defasagem contratual própria do título nem reconstrói níveis de índice com uma regra de defasagem. Para mês sem observação publicada até `as_of`, usa a média aritmética dos últimos até 12 valores publicados.
- **Unidades e arredondamento:** o código pressupõe taxa IPCA em percentual mensal e spread efetivo percentual anual; não há arredondamento por mês. O bruto final é arredondado por `calculate_gross_value`.
- **Spec:** pro rata, base 252 e média dos últimos 12 índices futuros estão descritos como aproximações em 6.3. **APROXIMAÇÃO/DÚVIDA** para contratos com defasagem ou convenção diferente; impacto pode ser de centavos por R$ 1.000 em um mês e de reais em principal/prazos maiores.

#### `calculate_net_value(...)` — linha 194; `IOF_PERCENT_BY_DAY` — linha 10

- **Base:** `rendimento = max(bruto - principal, 0)`. Para CDB, IOF é a taxa fixa por dia de permanência aplicada ao rendimento positivo nos dias 1–30; IR é aplicado a `max(rendimento - IOF, 0)`. Líquido = bruto − IOF − IR. Dias de permanência são dias corridos (`target_date - application_date`), sem incluir o dia da aplicação.
- **Tabela no código:** IOF por dia 1–30: `96, 93, 90, 86, 83, 80, 76, 73, 70, 66, 63, 60, 56, 53, 50, 46, 43, 40, 36, 33, 30, 26, 23, 20, 16, 13, 10, 6, 3, 0` por cento; zera após o 30º dia. IR: até 180 dias 22,5%; 181–360 20%; 361–720 17,5%; acima de 720 15%. LCI/LCA não recebem IOF nem IR.
- **Parametrização:** tabelas e regra por produto são constantes no código, sem configuração, vigência ou versão. **ERRO** frente a 6.1–6.2, que pedem regra fiscal configurável e fácil de atualizar. O impacto pode chegar a 96% do rendimento no IOF inicial e 22,5% da base tributável no IR.
- **Arredondamento:** IOF, IR e líquido são arredondados separadamente a centavos, `ROUND_HALF_UP`, mas o líquido usa IOF/IR ainda não arredondados. Assim, subtrair os tributos exibidos do bruto exibido pode diferir do líquido em centavos por aplicação. A ordem do arredondamento não é especificada em detalhe pela spec; impacto usual de centavos.
- **Fonte e validação:** os limites de IR implementados coincidem com as faixas do art. 1º da Lei 11.033/2004 para a regra geral ali prevista. A aplicação ao produto/regime concreto ainda requer conferir elegibilidade. A tabela completa e o enquadramento do IOF **NÃO foram verificados** contra o anexo legal; não considerar os líquidos de CDB gabarito tributário aprovado.

#### `is_redeemable(...)` — linha 228

- **Regra/unidades:** resgatável se data consultada >= vencimento; antes disso, se liquidez `daily` e data >= aplicação, ou se `after_date` e data >= primeira data de resgate. Comparação de datas, sem cálculo monetário.
- **Liquidação:** `settlement_days` é armazenado no schema, mas não participa desta regra. **DÚVIDA** em relação a RF-07: se esse campo representa prazo para o dinheiro estar liquidado, a disponibilidade pode ser exibida cedo em até o prazo configurado; o significado operacional precisa ser decidido.

#### `calculate_renewed_cycle_values(...)` — linha 131

- **Regra/unidades:** divide a renovação hipotética em ciclos com o mesmo prazo corrido original; calcula o bruto por ciclo com o serviço compartilhado, calcula o líquido na data de vencimento e inicia o ciclo seguinte pelo valor líquido. Para LCI/LCA segue a isenção codificada.
- **Arredondamento:** cada ciclo reutiliza bruto/líquido já quantizados a centavos; o arredondamento pode acumular centavos ao longo das renovações.
- **Spec:** corresponde ao cenário 6.7, não à série realista. O efeito de arredondamento cresce com a quantidade de ciclos; regras tributárias permanecem sujeitas à validação acima.

### `backend/app/market_data.py`

#### `load_series`, `_fetch_series`, `_read_cached_series`, `_save_series` — linhas 25, 49, 77 e 93

- **Dados/unidades:** consulta BCB SGS, converte `item["valor"]` diretamente para `Decimal`; não há conversão, arredondamento, unidade ou versão da série persistidos. O cache salva código SGS, data, valor e `retrieved_at`.
- **Frescor:** `stale=True` somente quando a consulta lança erro e há cache para usar. Uma consulta bem-sucedida com observações antigas (ou vazias) não aciona limite de idade nem aviso de stale. A interface mostra a última data, mas não mostra o campo `stale`. **ERRO** frente a RF-06, que pede aviso quando dado estiver desatualizado. Um indicador antigo pode distorcer o valor por vários dias; o impacto é dependente da taxa e do período, sem limite definido.
- **Referências BCB para validação:** API oficial SGS 12 e páginas de metadados SGS 12/433 estão listadas ao final. A página SGS 12 retornou HTTP 403 e a metadata SGS 433 não foi inspecionada nesta auditoria; portanto, as unidades/periodicidades não são declaradas confirmadas aqui.

### `backend/app/main.py`

#### `create_observation(...)` — linha 193

- **Regra:** salva o valor observado e a estimativa bruta/líquida calculadas na data informada; não sobrescreve o valor observado. Os valores da estimativa ficam em colunas separadas.
- **Vencimento:** o bruto é limitado ao vencimento por `calculate_gross_value`, mas o líquido é calculado com `observed_on`. Para observação posterior ao vencimento, isso combina bruto do vencimento com prazo fiscal até a observação. **ERRO** contra o cálculo do caixa líquido na data do vencimento (6.6); pode deslocar a faixa de IR e alterar o líquido em até vários pontos percentuais do rendimento.

#### `dashboard(...)`, `_build_dashboard_summary(...)` — linhas 259 e 723

- **Projeção:** calcula bruto atual e na data de projeção com o valuation; líquido usa a data limitada ao vencimento. O resumo do portfólio zera investimentos ainda não iniciados.
- **Exceção da visão padrão:** `view` padrão é `single`; o resumo chama `_build_dashboard_summary` com `include_not_started_as_zero=False` nessa visão. Como o valuation devolve o principal antes da aplicação, a visão padrão pode contar principal antes de existir aplicação. **ERRO** contra 6.6, potencialmente igual ao principal. A visão de carteira zera o não iniciado.
- **Filtro:** o dashboard filtra investimentos para os componentes realistas; o simulador de aportes recebe parâmetros separados e soma os aportes apenas à série hipotética.

#### `_build_maturity_events(...)`, `_aggregate_projection_points(...)` — linhas 683 e 2145

- **Regra:** o evento de vencimento calcula bruto e líquido na data de vencimento. A agregação move o investimento para `cash` na data de vencimento e mantém esse valor fixo depois, sem reinvestir. Antes da aplicação, omite a contribuição no agregado de carteira.
- **Spec:** consistente com 6.6 na série consolidada. Não é persistido como snapshot.

#### `_investment_projection_points(...)` — linha 2325

- **Regra:** calcula bruto por ponto; antes da aplicação só zera se `honor_not_started_zero=True`. Depois do vencimento, bruto fica limitado pelo serviço, mas a via da projeção individual calcula líquido passando `target_date`, não a data de vencimento.
- **Achados:** visão individual pode exibir principal antes da aplicação quando não honra zero; após o vencimento pode recalcular a faixa fiscal como se o dinheiro continuasse aplicado. O segundo comportamento contradiz o caixa fixo líquido de 6.6. **ERRO**; impactos podem ser o principal antes da aplicação e diferença tributária após o vencimento. A agregação de carteira usa evento de vencimento e evita o segundo erro.

#### `_get_forecast_date(...)`, `_projection_dates(...)` — linhas 594 e 2404

- **Horizonte:** mês corrente, fim do ano ou data personalizada entre hoje e cinco anos. Projeção cria pontos espaçados por `max(dias // 24, 1)`: até cerca de 25 intervalos para horizontes longos e pontos diários em horizontes de até 24 dias.
- **Unidades/arredondamento:** datas corridas; nenhum arredondamento monetário nesta etapa. Cálculos dos pontos usam o serviço de valuation e as premissas de indicadores acima.

#### `_monthly_contribution_dates(...)`, `_build_monthly_contribution_simulation(...)` — linhas 1210 e 1235

- **Regra 6.8:** primeiro aporte na data inicial; aportes subsequentes no dia escolhido, limitado ao último dia do mês; exclui aporte posterior à data final. O endpoint valida valor > 0, dia 1–31, data final >= início, horizonte de até cinco anos e no máximo 60 aportes. Agrega cada aporte virtual pelo serviço de valuation existente; não grava a simulação.
- **Escala:** para `N` aportes e `M` pontos do gráfico, há até `N × M` avaliações virtuais; cada avaliação ainda percorre os dias até a data do ponto (CDI/IPCA). O teto de 60 limita `N`; não há cálculo incremental/cache por aporte. Um cenário de cinco anos pode, em ordem de grandeza, percorrer até milhões de dias simulados em uma chamada, dependendo de `M` e das datas. Não foi medido tempo de resposta; sugere-se benchmark no teste de integração, sem mudar a fórmula.
- **Arredondamento:** cada aporte recebe valor bruto/líquido arredondado pelo serviço; a agregação soma esses valores arredondados. Diferença teórica acumulada fica na ordem de centavos por aporte, até menos de R$ 0,60 em 60 aportes por base selecionada.

#### `_money(...)`, `_percentage(...)` — linhas 2478 e 993

- **Regra/unidades:** formata valores monetários em centavos e percentual em duas casas; ambos com `ROUND_HALF_UP`. A agregação recebe valores dos investimentos que já foram quantizados pelo valuation, e quantiza também a saída consolidada.
- **Impacto:** arredondamento por aplicação pode somar erro inferior a meio centavo por componente quantizado; em carteiras com muitas aplicações, conferir diferença entre soma dos itens e valor consolidado.

## 2. Perguntas específicas

### 1. Dias úteis e feriados

`count_business_days` exclui somente sábado e domingo, exclui a data inicial e inclui o fim se cair em dia de semana. Prefixados usam essa contagem na potência `dias/252`; o spread anual do IPCA+ também. O CDI aplica um fator em cada dia de semana, mesmo quando não há publicação SGS para a data; nessas lacunas carrega a última taxa.

Impacto: um feriado de semana contado como útil adiciona aproximadamente um dia de juros ao prefixado e ao spread IPCA+. Para 12% a.a., o efeito é aproximadamente R$ 0,45 por R$ 1.000 por dia contado. No CDI, o impacto depende da taxa diária carregada. A aproximação de fins de semana apenas está declarada na spec; portanto, é **APROXIMAÇÃO**, não divergência silenciosa.

Para acrescentar feriados sem mudar estimativas antigas: introduzir calendário explicitamente versionado (por exemplo, `weekday-only-v1` versus calendário bancário `v2`), preservar estimativas já salvas e registrar versão/calendário nas novas. Não recalcular silenciosamente dados históricos; qualquer migração ou recálculo deve ser opt-in e comparável.

### 2. CDI / SGS 12

O código usa `(1 + CDI_dia/100)^(percentual_contratado/100)`. Não usa `1 + CDI_dia × percentual` como fórmula geral; só coincide com a forma linear para 100% (ou aproximações de taxas pequenas). Em 110% e CDI mockado de 0,1% ao dia durante 252 dias úteis, a fórmula implementada dá `R$ 1.000 × (1,001^1,1)^252 = R$ 1.319,25`; a forma linear daria R$ 1.319,23.

`_fetch_series` não transforma nem arredonda `valor`; o cálculo divide por 100 e não arredonda a cada dia. A unidade presumida é percentual ao dia, mas a metadata primária do SGS 12 não pôde ser verificada nesta auditoria. Para dia útil ainda não publicado, o código carrega a taxa anterior; para data posterior a `as_of`, fixa a última taxa. Não há idade máxima nem regra que impeça carregar taxa antiga indefinidamente.

**Status da unidade: DÚVIDA.** Fonte para confirmar: metadados do [SGS 12](https://www3.bcb.gov.br/sgspub/detalhes?ids=12) e série da [API SGS 12](https://api.bcb.gov.br/dados/serie/bcdata.sgs.12/dados?formato=json). A API de dados fornece números, mas a consulta JSON não fornece metadados de unidade.

### 3. IPCA+

Para cada mês, a inflação mensal é elevada à fração de dias corridos cobertos sobre o número de dias do mês. O spread é convertido como taxa efetiva anual em `base 252` e multiplicado pelo fator de inflação. Não há defasagem explícita do índice segundo contrato; meses ainda não publicados até `as_of` usam a média aritmética dos últimos 12 valores publicados. O código usa mês/data SGS como chave do mês e não registra um calendário separado de publicação versus competência.

**Status: APROXIMAÇÃO/DÚVIDA.** A spec admite pro rata e média de 12 meses, mas contratos com defasagem, datas-base ou incorporação de índice diferentes podem divergir. Validar com extrato/corretora e a série/metadados [SGS 433](https://www3.bcb.gov.br/sgspub/detalhes?ids=433).

### 4. IOF

O código mantém uma tabela regressiva fixa para dias corridos 1–30, aplicada ao rendimento positivo, zera no dia 30 e após; IR incide sobre rendimento depois do IOF. A tabela não é parametrizada nem versionada.

**Tabela legal: NÃO VERIFICADA nesta auditoria.** A fonte oficial a conferir é o [Decreto 6.306/2007, texto compilado, arts. 29–32 e anexo](https://www.planalto.gov.br/ccivil_03/_ato2007-2010/2007/decreto/d6306compilado.htm). Até cotejar tabela, fato gerador e enquadramento aplicável ao CDB, os valores líquidos de IOF abaixo são apenas resultados condicionais à tabela codificada.

### 5. IR

O prazo é diferença em dias corridos entre data de aplicação e a data passada pelo chamador. `calculate_net_value` não escolhe data de resgate/vencimento por conta própria. O dashboard limita a data líquida ao vencimento; `create_observation` para observação pós-vencimento e a projeção individual não o fazem em todos os caminhos.

Faixas implementadas: 0–180: 22,5%; 181–360: 20%; 361–720: 17,5%; 721+: 15%. IR incide sobre o rendimento após IOF. Os limites coincidem com o art. 1º da [Lei 11.033/2004, texto compilado](https://www.planalto.gov.br/ccivil_03/_ato2004-2006/2004/lei/l11033compilado.htm), mas o enquadramento concreto e a data fiscal precisam ser confirmados. Os caminhos pós-vencimento mencionados podem reduzir artificialmente a alíquota ao usar prazo maior que o prazo até o vencimento; diferença potencial de vários pontos percentuais sobre o rendimento.

### 6. LCI/LCA

`calculate_net_value` só executa IOF/IR quando `product_type == "CDB"`; LCI/LCA ficam com líquido igual ao bruto. A regra está fixa no código, não configurada por elegibilidade ou regime do titular. A isenção para pessoa física consta do art. 3º da [Lei 11.033/2004](https://www.planalto.gov.br/ccivil_03/_ato2004-2006/2004/lei/l11033compilado.htm), observadas a legislação e a elegibilidade. **DÚVIDA** para instrumento/titular que não se enquadre; se a premissa estiver errada, todo o imposto sobre os rendimentos altera o líquido.

### 7. Versão do cálculo e histórico

Não há campo de versão do cálculo. `actual_observations` persiste `estimate_gross`, `estimate_net`, `estimate_status` e mensagem, sem versão, unidade/versão de indicador ou parâmetros efetivamente usados. Não foi encontrada tabela de snapshots automáticos. Estimativas salvas junto a observações ficam congeladas e não são substituídas pelo dashboard, mas, se a fórmula mudar, não é possível identificar que versão as produziu; a projeção atual muda conforme o código atual.

**ERRO** frente a RF-04 e 6.5. Impacto direto não quantificável em reais sem uma mudança de fórmula; inviabiliza comparar precisão entre versões e auditar diferenças históricas.

### 8. Premissas visíveis versus internas

- **Visível:** rodapé informa que valores são estimativas informativas, não cotação nem garantia; taxas conhecidas são mantidas constantes. O painel mostra a última data disponível do CDI/IPCA. Em cada aplicação, o detalhe expansível “Como o app estimou” apresenta a regra bruta do indexador, base 252 e alguns avisos de cache.
- **Visível no simulador:** hipótese, CDI futuro constante na última taxa publicada, resgate hipotético na data de referência e independência dos filtros estão explicitados no painel.
- **Só no código / pouco visível:** tabelas e ordem de IOF/IR, dias fiscais, isenção LCI/LCA, regra de fins de semana e preenchimento de lacunas. A função de premissas fiscais não gera texto para a interface. O `projection_note` enviado pela API não é renderizado no frontend. A interface não exibe estado `stale` embora o tipo da API o contenha, nem unidade da série SGS.
- **Achado:** a falta de premissas tributárias visíveis contraria 6.2, que pede que o líquido explicite as premissas. **ERRO de transparência**, impacto monetário não altera o cálculo, mas pode levar a interpretar como resgate líquido confirmado.

## 3. Achados priorizados e magnitude

| ID | Classificação | Achado | Impacto/ordem |
|---|---|---|---|
| A1 | **ERRO** | Visão padrão `single` pode contar principal antes da data de aplicação; visão individual também pode não zerar o ponto. | Até 100% do principal daquela aplicação exibido antes do início. |
| A2 | **ERRO** | Estimativa líquida pós-vencimento pode usar a data de observação/ponto em vez da data de vencimento, embora o bruto esteja limitado ao vencimento. | Pode trocar faixa de IR; diferença de vários pontos percentuais do rendimento. |
| A3 | **ERRO** | Estimativas guardadas não têm versão de cálculo, apesar de RF-04/6.5. | Não altera por si só o valor; impede auditar ou comparar historicamente estimativas de versões diferentes. |
| A4 | **ERRO** | Impostos não são configuráveis/versionados e premissas tributárias não aparecem na UI. | Pode alterar materialmente o líquido: IOF/IR incidem sobre o rendimento; potencial 96% de IOF inicial e 22,5% de IR na base após IOF, conforme a regra codificada. |
| A5 | **ERRO** | Idade máxima do indicador não é controlada e a UI não apresenta o sinal `stale`. | Indicador antigo pode afetar CDI/IPCA por vários dias ou mais; sem limite superior de impacto. |
| A6 | **APROXIMAÇÃO** | Dias úteis excluem só fins de semana, apesar de feriados nacionais. | Aproximadamente R$ 0,45 por R$ 1.000 e por dia omitido, a 12% a.a. prefixado; também afeta spread IPCA+. |
| A7 | **APROXIMAÇÃO** | CDI futuro mantém a última taxa publicada; CDI em lacunas também carrega a última observação. | Um dia com CDI diário de 0,05% equivale a cerca de R$ 0,50 por R$ 1.000 a 100% CDI; erro cresce com período/taxa incorretos. |
| A8 | **APROXIMAÇÃO/DÚVIDA** | IPCA pro rata mensal, sem defasagem contratual explícita; média dos últimos 12 meses nos meses sem publicação. | Centavos por R$ 1.000 em período curto; pode chegar a reais em principal/prazo maiores ou defasagem divergente. |
| A9 | **DÚVIDA** | SGS 12 é tratado como percentual ao dia sem unidade persistida; metadata oficial não foi acessível nesta consulta. | Se a unidade presumida estiver errada, pode distorcer a valorização materialmente; confirmar antes de confiar em CDI. |
| A10 | **DÚVIDA** | `settlement_days` é armazenado e não participa da disponibilidade de resgate. | Pode adiantar a indicação de liquidez pelo prazo de liquidação configurado; sem efeito no bruto. |
| A11 | **APROXIMAÇÃO** | Componentes são quantizados por aplicação e depois agregados; tributos e líquido arredondam separadamente. | Centavos por aplicação; diferença pode acumular em carteira grande ou vários ciclos. |

## 4. Plano de testes com gabarito independente

### 4.1 Vetores sintéticos de conta manual

Convenções da tabela: principal R$ 1.000,00; prefixado de 12% a.a. efetivo e CDI/IPCA explicitamente mockados; datas e taxas são **fixtures analíticas**, não dados de mercado nem dados do usuário. Nos casos de CDB, o líquido abaixo usa as alíquotas atuais do código; valores que dependem do IOF são **condicionais e NÃO VERIFICADOS** contra fonte legal. O gabarito bruto é a fórmula escrita, não saída da aplicação.

| Caso | Produto/indexador e taxa | Aplicação → referência | Conta independente / bruto esperado | Líquido esperado |
|---|---|---|---|---|
| T0 — 0 dia | CDB prefixado 12% a.a. | 02/03/2026 → 02/03/2026 | 0 dia útil: `1.000 × 1,12^(0/252)` = **R$ 1.000,00** | **R$ 1.000,00**; rendimento zero. |
| T1 — 1 dia útil, LCI | LCI prefixada 12% a.a. | 02/03/2026 → 03/03/2026 | 1 dia útil: `1.000 × 1,12^(1/252)` = **R$ 1.000,45** | **R$ 1.000,45**, sob a premissa de isenção aplicável à pessoa física. |
| T2 — 1 dia, CDB | CDB prefixado 12% a.a. | 02/03/2026 → 03/03/2026 | 1 dia útil: mesma conta de T1 = **R$ 1.000,45**. Rendimento arredondado: R$ 0,45. | Condicional: IOF dia 1 = `0,45 × 96% = 0,432`; IR = `(0,45 − 0,432) × 22,5% = 0,00405`; líquido `1.000,45 − 0,432 − 0,00405` = **R$ 1.000,01**. |
| T3 — dia 29 | CDB prefixado 12% a.a. | 02/03/2026 → 31/03/2026 | 21 dias de semana: `1.000 × 1,12^(21/252)` = **R$ 1.009,49**. | Condicional: IOF dia 29 (3%) = R$ 0,28 exibido; IR 22,5% = R$ 2,07 exibido; líquido calculado sem arredondar tributos intermediários = **R$ 1.007,13**. |
| T4 — dia 30 | CDB prefixado 12% a.a. | 02/03/2026 → 01/04/2026 | 22 dias de semana: `1.000 × 1,12^(22/252)` = **R$ 1.009,94**. | Condicional: IOF dia 30 = 0; IR 22,5% sobre R$ 9,94 = R$ 2,24 exibido; líquido = **R$ 1.007,70**. |
| T5 — dia 31 | CDB prefixado 12% a.a. | 02/03/2026 → 02/04/2026 | 23 dias de semana: `1.000 × 1,12^(23/252)` = **R$ 1.010,40**. | Condicional: IOF zero após dia 30; IR 22,5% = R$ 2,34; líquido = **R$ 1.008,06**. |
| T6 — aporte no fim de semana | CDB prefixado 12% a.a. | 31/01/2026 (sábado) → 02/02/2026 (segunda) | 1 dia de semana depois da aplicação: `1.000 × 1,12^(1/252)` = **R$ 1.000,45**; prazo fiscal são 2 dias corridos. | Condicional: IOF dia 2 = 93% e IR 22,5% após IOF; **R$ 1.000,02**. |
| T7 — feriado nacional | CDB prefixado 12% a.a. | 31/12/2025 → 02/01/2026 | Modelo atual (dias de semana, conta 01/01): 2 dias, `1.000 × 1,12^(2/252)` = **R$ 1.000,90**. Calendário que exclui 01/01: 1 dia = **R$ 1.000,45**. | Atual, condicional ao IOF dia 2 (93%): **R$ 1.000,05**. Com 1 dia útil e mesmo prazo fiscal de 2 dias: **R$ 1.000,02**. A regra de calendário deve ser decidida e versionada. |
| T8 — vence hoje | CDB prefixado 12% a.a.; vencimento em 03/03/2026 | 02/03/2026 → 03/03/2026 | 1 dia útil: **R$ 1.000,45** | Condicional ao IOF dia 1 e IR: **R$ 1.000,01**; deve estar resgatável no próprio vencimento. |
| T9 — CDI 100% | CDB; CDI mock constante de 0,1% ao dia; 100% CDI | 05/01/2026 → 12/01/2026 | 5 dias úteis; `1.000 × (1 + 0,1/100)^5 = 1.005,010010...` = **R$ 1.005,01**. | Condicional: 7 dias corridos, IOF dia 7 (76%), IR 22,5% após IOF = **R$ 1.000,93**. |
| T10 — CDI 110% | CDB; CDI mock constante de 0,1% ao dia; 110% CDI | 05/01/2026 → 23/12/2026 | 252 dias de semana: `1.000 × (1 + 0,1/100)^(1,1 × 252)` = **R$ 1.319,25**. A alternativa linear `1.000 × (1 + 0,0011)^252` = R$ 1.319,23. | Prazo corrido 352 dias, sem IOF; IR 20% sobre R$ 319,25 = R$ 63,85; **R$ 1.255,40**. |
| T11 — IPCA+ | CDB; IPCA mock 0,30% mensal; spread 3% a.a. | 01/01/2026 → 15/01/2026 | 15/31 do mês e 10 dias de semana de spread: `1.000 × 1,003^(15/31) × 1,03^(10/252)` = **R$ 1.002,63**. | Condicional: prazo 14 dias, IOF dia 14 (53%) = R$ 1,39 exibido; IR 22,5% após IOF = R$ 0,28 exibido; líquido = **R$ 1.000,96**. |

#### Fronteiras de IR (CDB prefixado sintético 12% a.a.)

Aplicação em 05/01/2026; alvo na data que completa o prazo corrido indicado. A contagem de dias úteis abaixo reproduz a convenção do código (segunda a sexta, sem feriados). Em todos os casos IOF é zero; IR usa a faixa indicada pela Lei 11.033/2004. Líquido = bruto arredondado − IR sobre o rendimento positivo.

| Permanência | Data de referência | Dias de semana | Faixa IR | Bruto independente | Líquido independente |
|---:|---|---:|---:|---:|---:|
| 180 dias | 04/07/2026 | 129 | 22,5% | `1.000 × 1,12^(129/252)` = R$ 1.059,73 | R$ 1.046,29 |
| 181 dias | 05/07/2026 | 129 | 20% | R$ 1.059,73 | R$ 1.047,78 |
| 360 dias | 31/12/2026 | 258 | 20% | `1.000 × 1,12^(258/252)` = R$ 1.123,03 | R$ 1.098,42 |
| 361 dias | 01/01/2027 | 259 | 17,5% | `1.000 × 1,12^(259/252)` = R$ 1.123,53 | R$ 1.101,91 |
| 720 dias | 26/12/2027 | 514 | 17,5% | `1.000 × 1,12^(514/252)` = R$ 1.260,05 | R$ 1.214,54 |
| 721 dias | 27/12/2027 | 515 | 15% | `1.000 × 1,12^(515/252)` = R$ 1.260,62 | R$ 1.221,53 |

Os valores de IR desta tabela são gabaritos matemáticos para a faixa legislativa citada; confirmar o enquadramento do produto e regime antes de tratar como validação fiscal. Nenhum valor de IOF é usado nesses seis casos.

### 4.2 Casos de simulador, corretora e persistência

| Caso | Entrada/condição | Resultado esperado independente |
|---|---|---|
| S1 — primeiro aporte | Valor R$ 1.000; início 31/01/2026; dia 31; fim 30/04/2026 | Datas: 31/01, 28/02, 31/03, 30/04. Total aportado em 30/04 = `1.000 × 4` = **R$ 4.000**. Valores brutos/líquidos em cada ponto devem ser soma das aplicações individuais calculadas pelos vetores/fórmulas acima. |
| S2 — data final exclui próximo aporte | Valor R$ 1.000; início 31/01/2026; dia 31; fim 27/02/2026 | Somente 31/01 entra; total aportado = **R$ 1.000**. O aporte de 28/02 não entra. |
| S3 — total aportado | Valor mensal `V`, `n` datas de aporte até o ponto | Total aportado esperado exatamente `V × n`, independentemente de rendimento e do filtro de carteira. |
| S4 — filtros | Mesmos parâmetros e indicadores; alterar filtros de produto/indexador/emissora/liquidez da carteira | Série simulada, aportes, bruto/líquido e total aportado idênticos; somente componente realista muda. |
| S5 — não persistência | Comparar contagem/conteúdo de investimentos, observações e snapshots antes/depois de simular | Sem alteração no banco; cards, estimativas históricas e observações iguais com simulador ligado/desligado. |
| S6 — limites/validação | Valor zero/negativo; dia 0/32; início posterior ao fim; 61 aportes; fim > 5 anos | Rejeição explícita; não deve retornar série de sucesso nem persistir nada. |
| S7 — produto real, CDB 100% CDI | Taxa, principal, data da aplicação e data de referência do extrato | Bruto e líquido esperados: **A PREENCHER (valor da corretora)**. Anexar captura/valor de resgate e confirmar fonte, horário e base de cálculo. |
| S8 — produto real, LCI/LCA | Indexador, percentual, principal e datas do extrato | Bruto e líquido esperados: **A PREENCHER (valor da corretora)**; confirmar elegibilidade da isenção e liquidez/carência do instrumento. |
| S9 — IPCA+ real | Taxa/spread, principal, aplicação, referência e extrato | Bruto e líquido esperados: **A PREENCHER (valor da corretora)**; incluir defasagem contratual e convenção do índice do título. |

### 4.3 Cobertura já existente e lacunas

Os testes existentes já incluem um benchmark independente com CDI diário mockado constante a 100% (`backend/tests/test_valuation.py`, `test_cdi_projection_matches_independent_constant_daily_rate_benchmark`), uma conta manual independente para aporte simulado (`backend/tests/test_api.py`, `test_simulated_contribution_matches_hand_calculated_constant_cdi`), equivalência de um aporte com valuation real, filtros, dia 31/fim de semana, limite de 60 e ausência de persistência.

Completar o plano com: limites 29/30/31 do IOF; IR 180/181, 360/361 e 720/721; 0 e 1 dia; início depois do fim; feriado versus calendário escolhido; vencimento na data de referência; líquido pós-vencimento; aplicação antes da data inicial na visão `single`; unidade SGS 12 e dias ainda não publicados; tabela de IOF cotejada com fonte oficial; `settlement_days`; e preservação/identificação de versão após alteração de fórmula. Os casos de tributação de CDB ficam condicionados à validação legal do IOF.

## 5. Fontes primárias e pendências

- [Lei 11.033/2004, texto compilado — Planalto](https://www.planalto.gov.br/ccivil_03/_ato2004-2006/2004/lei/l11033compilado.htm): arts. 1º (faixas de IR) e 3º (hipóteses de isenção).
- [Decreto 6.306/2007, texto compilado — Planalto](https://www.planalto.gov.br/ccivil_03/_ato2007-2010/2007/decreto/d6306compilado.htm): fonte oficial para cotejar IOF; tabela do código não foi validada contra o anexo.
- [API oficial SGS 12 — BCB](https://api.bcb.gov.br/dados/serie/bcdata.sgs.12/dados?formato=json) e [metadados SGS 12](https://www3.bcb.gov.br/sgspub/detalhes?ids=12): unidade presumida pelo código como percentual diário, metadata não confirmada nesta auditoria.
- [API oficial SGS 433 — BCB](https://api.bcb.gov.br/dados/serie/bcdata.sgs.433/dados?formato=json) e [metadados SGS 433](https://www3.bcb.gov.br/sgspub/detalhes?ids=433): validar unidade, periodicidade e referência temporal antes de usar como gabarito real.

## Resumo executivo

1. Há dois erros numéricos claros: principal antes da aplicação na visão padrão/individual e líquido pós-vencimento calculado com prazo além do vencimento em alguns caminhos.
2. Estimativas guardadas não identificam versão do cálculo; isso contraria RF-04/6.5 e inviabiliza auditoria histórica.
3. IR/IOF estão hard-coded; o IOF não foi validado em fonte legal nesta auditoria. Líquidos não devem ser tratados como cálculo fiscal oficial.
4. O código presume SGS 12 em percentual ao dia; falta confirmação primária da unidade e controle de idade do dado.
5. Prefixado/IPCA+ contam feriados como dias úteis; a aproximação está documentada, mas pode alterar valores em centavos a reais conforme saldo e prazo.
6. `settlement_days` não participa da disponibilidade de resgate; decidir se é prazo operacional ou apenas informativo.
7. Para validação contra corretora, faltam telas/valores, taxa contratada, datas de aplicação/resgate e convenções de indexação.
8. Ordem sugerida: validar legislação/unidades e dados do usuário; corrigir/priorizar os erros de datas; decidir calendário e liquidação; versionar regras; executar a matriz de testes independentes e comparar com a corretora.
