# Aplicativo de Acompanhamento de Investimentos

## 1. Objetivo deste documento

Este documento registra as especificações de produto e técnicas acordadas ou propostas até o momento. Ele é a base inicial de conhecimento para o desenvolvimento e deve ser atualizado à medida que as decisões em aberto forem resolvidas.

| Campo | Valor |
|---|---|
| Status | MVP em implementação — ver estado atual abaixo |
| Última atualização | 2026-12-18 |
| Nome de trabalho | Aplicativo de Acompanhamento de Investimentos |
| Mercado inicial | Brasil (premissa baseada nos produtos e indicadores discutidos) |

### Status das decisões

- **Acordado** — explicitamente definido como parte da direção atual do produto.
- **Proposto** — recomendação a validar antes da implementação.
- **Em aberto** — requer uma decisão de produto ou técnica.

## 2. Resumo do produto

Aplicação web pessoal para acompanhar investimentos de renda fixa, inicialmente CDBs, LCIs e LCAs. Deve oferecer uma visão aproximada dos saldos e do desempenho dos investimentos, reduzindo a necessidade de abrir a plataforma da corretora para consultar um resumo rápido.

A aplicação usará as condições dos investimentos e indicadores econômicos relevantes para calcular estimativas. O usuário poderá informar valores brutos e líquidos observados na corretora. A aplicação deverá manter o histórico dessas comparações e permitir analisar o erro das estimativas ao longo do tempo.

As estimativas são informativas e não devem ser apresentadas como valores garantidos de resgate, cotações oficiais ou aconselhamento financeiro.

### Estado atual da implementação

O MVP já possui cadastro e edição de aplicações, arquivamento/restauração e exclusão permanente (disponível somente após arquivar), registro de valores observados e estimativas/projeções aproximadas. O dashboard permite visualizar a carteira consolidada, linhas por aplicação ou uma aplicação individual, com filtros que também atualizam os cartões-resumo. O backend usa FastAPI e SQLite; a interface usa React/TypeScript e SVG próprio para o gráfico.

No momento, somente CDI (SGS 12) e IPCA (SGS 433) são usados como fontes de indicadores, com cache local. Meta Selic, USD/BRL, backup JSON e snapshots automáticos diários ainda não estão implementados. O histórico do gráfico contém apenas observações e estimativas preservadas nas datas registradas; pontos ausentes não são recalculados. Em datas com observações incompletas entre aplicações, a soma é parcial e informa sua cobertura. A implementação atual deve ser tratada como protótipo; detalhes e limitações dos cálculos constam na seção 6.

## 3. Objetivos e itens fora do escopo

### 3.1 Objetivos

- **Acordado:** Acompanhar investimentos em CDB, LCI e LCA.
- **Acordado:** Permitir o cadastro manual das aplicações.
- **Acordado:** Exibir um dashboard simples e uma lista de investimentos.
- **Acordado:** Calcular valores e desempenho aproximados.
- **Acordado:** Permitir registrar valores reais brutos e líquidos quando disponíveis.
- **Acordado:** Preservar estimativas e observações reais para análise histórica da precisão.
- **Acordado:** Manter a primeira versão para um único usuário, executada em um computador local.
- **Acordado:** Registrar valores dos indicadores com data de referência, unidade e fonte.
- **Acordado:** Exibir CDI, IPCA, Meta Selic e USD/BRL como indicadores; USD/BRL será informativo, não uma posição da carteira.
- **Acordado:** Atualizar indicadores ao iniciar a aplicação e por ação manual.
- **Acordado:** Exportar e importar os dados em JSON para backup.

### 3.2 Fora do escopo da versão inicial

- Executar operações, iniciar transferências ou custodiar ativos.
- Conectar-se a contas de corretoras ou importar transações automaticamente.
- Contas multiusuário ou sincronização em nuvem.
- Entregar declarações fiscais ou fornecer aconselhamento tributário ou de investimento.
- Garantir taxas em tempo real ou valores exatos de resgate.
- Investimentos no exterior ou posições da carteira em moeda estrangeira. USD/BRL será exibido apenas como indicador informativo.

## 4. Usuários e premissas de uso

- **Acordado:** O uso inicial é pessoal.
- **Premissa:** O contexto inicial de mercado e tributação é o Brasil.
- **Acordado:** O usuário executa a aplicação localmente e a acessa pelo navegador na mesma máquina.
- **Acordado:** A carteira e os valores observados serão denominados em BRL.

## 5. Requisitos funcionais

### RF-01 — Cadastro de investimentos

O usuário pode cadastrar manualmente um investimento do tipo CDB, LCI ou LCA.

O formulário inicial incluirá:

- Tipo de produto, instituição emissora e nome/apelido opcional.
- Valor inicial aplicado, data de aplicação e data de vencimento.
- Modalidade de remuneração e taxa contratada.
- Modalidade de liquidez, primeira data possível de resgate, prazo de liquidação e observações/regras conhecidas.

Não serão solicitados credenciais nem números de conta.

### RF-02 — Valorização aproximada

A aplicação calcula valores bruto e líquido aproximados para um investimento, com base nos termos cadastrados, no tratamento tributário aplicável, no tempo decorrido e nos dados dos indicadores necessários.

O cálculo deve identificar a data de referência. Não deve sugerir que a estimativa é uma cotação exata de resgate fornecida pela corretora.

### RF-03 — Registro de valores observados

O usuário pode registrar valores observados na plataforma da corretora:

- Valor bruto antes de impostos, quando disponível.
- Valor líquido após deduções aplicáveis, quando disponível.
- Data da observação e, quando útil, a fonte do valor.

Os valores bruto e líquido devem permanecer distinguíveis. Um valor observado não pode sobrescrever uma estimativa já calculada.

### RF-04 — Histórico de precisão das estimativas

A aplicação mantém estimativas e valores observados para comparação. Deve ser possível distinguir os resultados produzidos por diferentes versões dos cálculos.

**Métricas previstas**, calculadas separadamente para valores brutos e líquidos:

- Erro com sinal: `estimativa - valor real`.
- Erro absoluto: `abs(estimativa - valor real)`.
- Erro percentual: `(estimativa - valor real) / valor real * 100`, quando o valor real não for zero.

Quando um valor real for registrado, a estimativa correspondente será calculada e preservada para a mesma data. A estimativa atual do dashboard poderá ser calculada ao abrir a aplicação; snapshots históricos automáticos diários não fazem parte do MVP.

**Estado atual:** a estimativa da data de observação é salva junto com o valor observado quando os dados necessários estão disponíveis. As métricas de erro ainda não são apresentadas na interface.

### RF-05 — Dashboard da carteira

A primeira versão terá uma tela principal contendo, no mínimo:

- Um resumo da carteira.
- Uma lista dos investimentos cadastrados.
- Valores estimados brutos e líquidos.
- Uma forma de registrar ou consultar valores reais brutos e líquidos.
- Uma visualização simples do histórico de estimativas versus valores observados.
- Indicadores de referência: CDI, IPCA, Meta Selic e USD/BRL.
- Visões do gráfico de carteira total, por aplicação e de aplicação única; filtros de produto, indexador, emissora, aplicações e liquidez também atualizam o resumo.
- Métrica em valor, rendimento acumulado, rentabilidade percentual ou base 100, com alternância entre bruto e líquido resgatável.
- Intervalo histórico separado do horizonte de projeção; filtros não são persistidos entre carregamentos.
- Escala Y ajustada aos dados por padrão, com opção de iniciar em zero; o domínio considera apenas séries visíveis e nunca desce de zero quando todos os valores são não negativos.
- Variações do período e dos tooltips calculadas separadamente por série observada, estimativa salva e projeção. Projeções são identificadas como estimativas indicativas.
- Comparações de variação são omitidas quando a cobertura histórica é incompleta ou muda no intervalo, evitando apresentar diferenças de composição como rendimento.
- Deltas monetários usam a base bruto/líquido selecionada; rentabilidade mostra também pontos percentuais e Base 100 mostra pontos de índice. A estabilidade usa o limiar `max(R$ 0,50, 0,01% do saldo inicial)`; percentuais relativos não são calculados quando o saldo inicial é zero.

A interface inicial deve priorizar campos claros e organização funcional em vez de personalização visual.

### RF-06 — Dados de indicadores
A aplicação buscará indicadores econômicos públicos por meio de APIs dos provedores. O último dado válido será mantido em SQLite; a interface mostrará fonte, data e aviso quando o dado estiver desatualizado. Se faltarem dados suficientes para uma estimativa, a aplicação informará que não foi possível calculá-la, sem apresentar um valor com aparência de válido.

**Estado atual:** CDI e IPCA são consultados no SGS do Banco Central e usam cache local; não há ainda ação manual de atualização nem exibição de Meta Selic/USD-BRL.

### RF-07 — Informações de liquidez

Cada investimento deve registrar modalidade de liquidez, primeira data possível de resgate, vencimento, prazo de liquidação e regras ou observações conhecidas de resgate.

O app sempre exibirá o saldo bruto acumulado. O líquido de resgate só será exibido quando houver liquidez na data consultada; aplicações ainda bloqueadas devem ser identificadas como tal. Uma projeção líquida no vencimento, quando exibida, deverá ser separada do valor resgatável atual.

## 6. Regras de negócio e princípios de cálculo

### 6.1 Categorias de produtos

- **CDB:** investimento de renda fixa geralmente sujeito a imposto de renda sobre os rendimentos para pessoa física.
- **LCI e LCA:** investimentos de renda fixa atualmente descritos pela Receita Federal como isentos de imposto de renda para pessoas físicas, observadas a legislação e a elegibilidade aplicáveis.

Esses são pressupostos iniciais para um caso de uso pessoal no Brasil. O tratamento tributário deve ser representado por regras configuráveis e versionadas, em vez de ser fixado em vários pontos do código.

### 6.2 Imposto de renda de CDB

Para a regra geral de renda fixa discutida, as alíquotas regressivas sobre os rendimentos são:

| Prazo de permanência | Alíquota sobre os rendimentos |
|---|---:|
| Até 180 dias | 22,5% |
| De 181 a 360 dias | 20% |
| De 361 a 720 dias | 17,5% |
| Acima de 720 dias | 15% |

A alíquota aplicável depende do prazo de permanência e não incide sobre o principal originalmente aplicado. A estimativa líquida deve deixar explícitas suas premissas tributárias. As regras aplicáveis devem ser confirmadas antes da implementação e permanecer fáceis de atualizar caso a legislação mude.

**Implementação atual, sujeita a validação:** CDB aplica IOF regressivo nos primeiros 30 dias e IR regressivo sobre o rendimento após IOF; LCI/LCA são estimadas sem esses tributos. A regra fiscal depende do enquadramento do produto e deve ser conferida com fontes oficiais e com as condições do investimento. Não trate o resultado como cálculo tributário oficial.

### 6.3 Remuneração e indexadores

Foram discutidas as seguintes formas possíveis de remuneração:

- Taxa prefixada.
- Percentual do CDI.
- IPCA acrescido de uma taxa.

**Acordado para o MVP:** suportar as três formas: taxa prefixada, percentual do CDI e IPCA acrescido de uma taxa.

**Acordado para prefixados:** interpretar a taxa cadastrada como taxa efetiva anual e estimar o valor bruto pela fórmula `principal × (1 + taxa_anual)^(dias_úteis/252)`. Essa é uma aproximação padrão do MVP, não substitui convenções específicas de cada contrato. A contagem de dias úteis implementada exclui fins de semana, não feriados; valores monetários são arredondados para centavos com arredondamento comercial.

**Implementação atual, aproximada:** percentual do CDI acumula taxas diárias observadas, elevadas ao percentual contratado; para datas futuras mantém constante a última taxa disponível. IPCA + taxa acumula índices mensais por fração de mês e aplica o spread efetivo anual em base 252; para meses futuros usa a média dos últimos 12 índices publicados. As fórmulas não modelam todos os detalhes contratuais, defasagens ou revisões dos indicadores e devem ser validadas antes de uso financeiro.

**Implementação atual:** a contagem de dias úteis exclui fins de semana, mas não feriados. O arredondamento monetário é para centavos com arredondamento comercial (half-up). As projeções realistas são limitadas ao vencimento e não incluem reinvestimento nem aportes novos; os cenários hipotéticos opcionais das seções 6.7 e 6.8 são séries separadas.

### 6.4 Liquidez e valor de resgate

As condições de liquidez variam por produto e não devem ser inferidas apenas pelo fato de o investimento ser CDB, LCI ou LCA. O valor líquido calculado é uma estimativa baseada nos termos registrados e pode ser diferente do valor efetivo de resgate exibido pela corretora.

### 6.5 Comparação histórica

Estimativas e valores observados são fatos históricos distintos. Quando a lógica de cálculo mudar, as estimativas anteriores devem ser mantidas e identificadas pela versão do cálculo que as produziu. Estimativas históricas não devem ser recalculadas ou substituídas silenciosamente.

### 6.6 Vencimento, caixa e patrimônio consolidado

**Status: Implementado.**

Quando uma aplicação chega ao vencimento, ela deixa de render, mas o dinheiro continua sendo do usuário. Na visão consolidada, o valor vencido NÃO sai da soma: ele passa a ser contabilizado como **caixa**.

Definições:
- **Investido:** soma do valor estimado das aplicações ainda não vencidas e já iniciadas na data de referência.
- **Caixa resgatado:** soma do valor final estimado das aplicações vencidas até a data de referência. Não rende (sem reinvestimento).
- **Patrimônio total:** investido + caixa resgatado. Não pode cair por causa de vencimentos.

Regras:
1. Antes da data de aplicação, a aplicação contribui com zero para todas as séries.
2. Entre a aplicação e o vencimento, contribui para "investido" com a estimativa (ou valor observado, quando houver) da data.
3. A partir do vencimento, o valor final estimado (no vencimento) passa a contribuir para "caixa resgatado" e permanece constante.
4. Bruto e líquido continuam distintos: o caixa bruto usa o valor final bruto; o caixa líquido usa o valor final líquido após IR/IOF aplicáveis na data de vencimento.
5. Valores observados não sobrescrevem estimativas (RF-03) e estimativas históricas não são recalculadas silenciosamente (seção 6.5). A regra de caixa é apenas uma regra de agregação.
6. O gráfico deve exibir os vencimentos como eventos (marcadores) e permitir distinguir investido, caixa e patrimônio total.
7. O valor em caixa é rotulado como "estimado"; não é saldo da corretora.

**Implementação:** a API do dashboard expõe componentes `invested`, `cash` e `total` para séries observadas, estimativas e projeções. O valor final de caixa é obtido sob demanda pelos serviços de valuation, na data de vencimento, sem persistir nem substituir snapshots. Observações posteriores ao vencimento permanecem como fatos observados separados; o tooltip também identifica snapshots estimados salvos após o vencimento. O líquido do caixa usa o valor final líquido na data de vencimento.

O cenário hipotético de renovação é definido especificamente na seção 6.7: mantém as condições da própria aplicação e é separado da série realista. Nunca substitui a série realista nem altera estimativas históricas.

### 6.7 Cenário "com renovação" (hipotético)

**Status: Implementado.**

Série adicional e opcional que simula o que aconteceria se cada aplicação, ao vencer, fosse renovada nas mesmas condições (mesmo produto, mesmo indexador e mesma taxa contratada), como se nunca tivesse vencido. Serve só para dar noção de escala de crescimento; não é projeção do que vai acontecer.

Regras:
1. A série realista (seção 6.6) continua sendo a principal e nunca é substituída ou alterada por este cenário.
2. Até o vencimento, o cenário é idêntico à série realista.
3. Após o vencimento, o valor continua rendendo pela mesma regra de rentabilidade da aplicação (prefixado: mesma taxa; % do CDI: mesmo percentual sobre o CDI futuro; IPCA + taxa: mesma taxa sobre o IPCA futuro), usando as mesmas premissas de CDI/IPCA futuros já adotadas na projeção.
4. Bruto: o rendimento é capitalizado continuamente (como se fosse uma única aplicação sem vencimento).
5. Líquido: a cada vencimento, calcula-se IR/IOF conforme as regras existentes para o ciclo encerrado e reinveste-se o valor líquido, iniciando um novo ciclo com o mesmo prazo original. LCI/LCA seguem a premissa atual de isenção; assim, não há dedução desses tributos nos ciclos, sujeita à elegibilidade e às condições legais do produto.
6. Sempre rotulado como "hipótese"; nunca como valor esperado ou garantido. Série tracejada, de estilo distinto das demais, e desligável.
7. Sem aportes novos, sem trocar de produto e sem mudar de taxa.
8. A diferença entre o cenário e a série realista não é "rendimento perdido": é o rendimento que o caixa teria se fosse reinvestido.

**Implementação:** `GET /api/dashboard` inclui a série adicional `kind: hypothesis` em `chart.series` somente quando `include_renewal_scenario=true`. A opção é desligada por padrão e a série respeita filtros e data final da projeção. O cenário é calculado sob demanda, sem persistência, sem alterar cards ou estimativas históricas; na base líquida aplica-se a regra de renovação real descrita no item 5.

### 6.8 Simulador de aportes mensais (hipotético)

**Status: Implementado.**

Série adicional e opcional que simula aportes mensais hipotéticos em um produto escolhido pelo usuário. Serve para dar noção de acúmulo ao longo do tempo; não é previsão, recomendação nem registro de operações.

Regras:
1. Parâmetros: valor mensal, dia do mês (se inexistente no mês, usa o último dia), data de início (padrão: um mês após a data atual), data final (padrão: a maior entre o horizonte da projeção e a data de início), produto (padrão: CDB), indexador e taxa (padrão: 100% do CDI). A hipótese pode se estender até cinco anos a partir da data de referência.
2. Cada aporte é calculado como uma aplicação virtual, reutilizando o mesmo serviço de cálculo das aplicações reais (mesmas premissas de CDI/IPCA futuros, mesma contagem de dias úteis, mesmo IR/IOF). Não há fórmula paralela.
3. Líquido: cada aporte é avaliado como se fosse resgatado na data de referência, com IR/IOF aplicáveis ao tempo decorrido. Liquidez e carência não são consideradas.
4. Série exibida: carteira realista (6.6) + aportes simulados. A série realista não é alterada.
5. O primeiro aporte ocorre exatamente na data de início; os seguintes usam o dia escolhido em cada mês. Aportes em fins de semana seguem a contagem de dias úteis do serviço de valuation.
6. São aceitos no máximo 60 aportes por simulação.
7. Nada é gravado no banco de dados; os parâmetros da simulação não alteram aplicações, estimativas históricas, valores observados nem cards.
8. Sempre rotulado como "hipótese", com a premissa "CDI futuro constante na última taxa publicada" visível. Série tracejada, de estilo distinto, desligada por padrão. Os filtros da carteira afetam somente a parte realista, não os aportes simulados.
9. Fora do escopo: reajuste anual do aporte, aportes irregulares e resgates.

**Implementação:** `GET /api/dashboard` inclui a série `kind: hypothesis` e o resumo dos aportes somente quando `include_contribution_simulation=true`. Cada aporte virtual reutiliza os serviços de valuation, sem persistência. A hipótese está disponível na visão de carteira; o horizonte pode se estender até cinco anos a partir da data de referência, sem alterar os cards da projeção realista.

## 7. Fontes de dados

As fontes oficiais ou primárias a seguir foram identificadas para investigação. As séries exatas e o contrato de dados de cada indicador ainda precisam ser selecionados e verificados.

| Necessidade de dados | Fonte candidata | Observações |
|---|---|---|
| CDI e Meta Selic | [API SGS do Banco Central](https://api.bcb.gov.br/dados/serie/bcdata.sgs.12/dados?formato=json) | SGS 12 é usado para CDI; SGS 432 segue como candidato para Meta Selic, ainda não integrado. |
| IPCA | [API SGS do Banco Central](https://api.bcb.gov.br/dados/serie/bcdata.sgs.433/dados?formato=json) ou [API de dados agregados do SIDRA/IBGE](https://servicodados.ibge.gov.br/api/docs/agregados?versao=3) | SGS 433 é usado como série mensal; validar comportamento de referência/publicação para aperfeiçoar o cálculo. |
| USD/BRL | [Conjunto de dados da API PTAX do Banco Central](https://dadosabertos.bcb.gov.br/dataset/taxas-de-cambio-todos-os-boletins-diarios) | Usar cotação de fechamento para compra e venda. Será apenas indicador informativo da carteira. |
| Série histórica DI | [Série histórica do DI da B3](https://www.b3.com.br/pt_br/market-data-e-indices/indices/indices-de-segmentos-e-setoriais/serie-historica-do-di.htm) | Verificar formatos disponíveis, condições de acesso e adequação ao cálculo pretendido. |

A API SGS do Banco Central usa um padrão de URL semelhante a:

```text
https://api.bcb.gov.br/dados/serie/bcdata.sgs.{codigo_da_serie}/dados?formato=json&dataInicial=DD/MM/AAAA&dataFinal=DD/MM/AAAA
```

`{codigo_da_serie}` é um marcador, não uma série selecionada. A implementação não deve depender de um código não verificado nem presumir que a unidade da taxa é anual ou diária.

A IA não é uma fonte de valores financeiros. Se funcionalidades com IA forem introduzidas futuramente, poderão explicar ou resumir dados de fontes identificadas, mas não gerar nem substituir os valores dos indicadores.

## 8. Arquitetura e tecnologias propostas

### 8.1 Arquitetura acordada para o MVP

- **Frontend:** React com TypeScript.
- **Ferramenta de frontend:** Vite é a opção proposta para desenvolvimento e build; confirmar ao iniciar a implementação.
- **Backend:** Python com FastAPI, expondo a API local consumida pelo frontend.
- **Banco de dados:** SQLite armazenado na máquina do usuário.
- **Interface:** uma tela web simples, organizada em seções; a interface atual usa CSS próprio, sem biblioteca visual dedicada.
- **Integração de indicadores:** serviços por provedor ou fonte, normalizando valores e registrando metadados de origem.

No desenvolvimento, o frontend e a API podem rodar em endereços locais distintos, por exemplo, `localhost:5173` e `localhost:8000`; ambos são acessados pelo Chrome e não tornam a aplicação pública na internet. Para distribuição local, o build do React poderá ser servido pelo FastAPI.

Essa arquitetura aproveita a experiência existente com Python/FastAPI e permite praticar um frontend React/TypeScript. O SQLite local não será compartilhado automaticamente entre dispositivos.

### 8.2 Implantação futura na nuvem

Hospedagem em nuvem, Lambda, API Gateway, autenticação e sincronização entre dispositivos estão fora do escopo da primeira versão. Não se deve considerar um arquivo SQLite em computação serverless como armazenamento durável. Se persistência em nuvem se tornar requisito, deve-se escolher um banco gerenciado e especificar autenticação, backups, privacidade e comportamento de sincronização em uma decisão de arquitetura separada.

### 8.3 Backup e integridade dos dados

**Acordado:** Disponibilizar exportação e importação em JSON pela interface para backup portátil.

**Proposto:** Usar representações seguras para valores monetários e unidades explícitas para taxas e indicadores.

## 9. Critérios iniciais de aceitação

Os critérios abaixo são um ponto de partida e devem ser refinados junto com o modelo de dados e as regras de cálculo.

1. O usuário consegue criar, visualizar e editar um registro de CDB, LCI ou LCA.
2. O registro distingue principal, data de aplicação, vencimento, remuneração e condições de liquidez.
3. Uma estimativa exibe sua data de referência e distingue valor bruto de valor líquido.
4. O usuário consegue registrar valores reais brutos e/ou líquidos com uma data de observação.
5. Salvar um valor real não apaga a estimativa nem observações anteriores.
6. A aplicação consegue exibir uma comparação entre estimativa e valor observado para registros compatíveis de investimento e data.
7. Os valores de indicadores usados no cálculo mantêm fonte, data de referência e unidade.
8. Se uma API falhar, o app informa a falha e a idade do último dado disponível; não apresenta cálculo como válido quando faltam dados necessários.
9. O dashboard apresenta carteira e indicadores de referência em uma tela organizada.
10. Os dados persistem após reiniciar a aplicação local e podem ser exportados/importados em JSON.
11. Com os filtros aplicáveis ao conjunto completo, o saldo consolidado de hoje corresponde à soma das aplicações iniciadas; aplicações ainda não iniciadas contribuem com zero.
12. Após o vencimento, a projeção mantém o último valor constante, sem reinvestimento, e identifica o período pós-vencimento.
13. Valores líquidos são omitidos para aplicações bloqueadas; somas líquidas disponíveis identificam cobertura e posições excluídas.
14. A agregação histórica usa somente observações e estimativas persistidas na mesma data; não preenche lacunas nem altera snapshots.
15. O eixo Y não apresenta valores negativos quando a série é não negativa; a variação indica separadamente alta, queda ou estabilidade e não mistura observado, estimativa salva e projeção.

## 10. Decisões em aberto e próximos passos da especificação

Decisões já consolidadas: campos principais de cadastro, aporte inicial único, modalidades suportadas, campos detalhados de liquidez, comparação na mesma data, execução local, indicadores desejados, atualização/cache, backup JSON e convenção inicial para prefixados.

**Decisões consolidadas para o gráfico consolidado:** após o vencimento, manter constante o valor final e identificá-lo como pós-vencimento, sem reinvestimento; antes da aplicação, contribuição zero; filtros sem persistência; para datas históricas incompletas, somar os fatos existentes e exibir cobertura, sem considerar ausências como zero.

Pontos restantes para amadurecer o protótipo:

1. **Cálculos e tributação:** Validar as aproximações de CDI, IPCA, IR e IOF com exemplos de referência e condições reais de produtos.
2. **Calendário:** Considerar feriados e convenções contratuais quando necessário.
3. **Indicadores:** Implementar Meta Selic e USD/BRL, além de explicitar idade do cache e estado de atualização.
4. **Histórico e precisão:** Adicionar métricas de erro e, se necessário, snapshots automáticos; atualmente as estimativas preservadas são as calculadas ao registrar observação.
5. **Backup:** Implementar exportação/importação JSON com validação e proteção contra sobrescrita acidental.
6. **Interface e robustez:** Melhorar estados de carregamento/erro e revisar acessibilidade e comportamento em telas pequenas.
7. **Validação:** Expandir testes com exemplos independentes e verificar fluxos ponta a ponta antes de confiar em resultados financeiros.

Ordem sugerida para continuar o desenvolvimento:

1. Validar os cálculos e regras tributárias em fontes confiáveis.
2. Fechar as lacunas de indicadores e dados desatualizados.
3. Implementar e testar backup JSON.
4. Refinar análise histórica de erro e experiência de uso.

## 11. Entidades de domínio sugeridas

Este é um ponto de partida conceitual, não um esquema de banco de dados finalizado.

| Entidade | Finalidade | Informações candidatas |
|---|---|---|
| Investimento | Uma aplicação individual em CDB, LCI ou LCA | Tipo de produto, instituição, principal, datas de aplicação/vencimento, remuneração e liquidez |
| Observação de indicador | Um valor de fonte utilizado por um cálculo | Indicador/série, data de referência, valor, unidade, fonte e data/hora de consulta |
| Snapshot de estimativa | Uma avaliação calculada e preservada no histórico | Investimento, data de referência, estimativa bruta, estimativa líquida, versão do cálculo e referências às entradas |
| Observação de valor real | Um valor informado a partir da plataforma da corretora | Investimento, data da observação, valor bruto, valor líquido, fonte/anotações |
| Transação de fluxo financeiro | Representação futura de aportes ou resgates posteriores | Fora do MVP; tipo de transação, data e valor poderão ser adicionados em uma evolução |

O modelo de domínio descreve os conceitos e seu comportamento. O esquema SQLite é a representação concreta desses conceitos para persistência; os dois artefatos estão relacionados, mas não são a mesma coisa.

## 12. Referências

- [Receita Federal — Rendimentos do Capital](https://www.gov.br/receitafederal/pt-br/assuntos/meu-imposto-de-renda/preenchimento/manual-mir/rendimentos/rendimentos-do-capital)
- [CAIXA — CDB IPCA+ e informações sobre imposto de renda](https://www.caixa.gov.br/voce/poupanca-e-investimentos/cdb/cdb-ipca/Paginas/default.aspx)
- [Banco Central — Dados abertos SGS](https://dadosabertos.bcb.gov.br/dataset/82e4a6b4-1dcb-47e1-b855-eca1cb06bc81)
- [Banco Central — Conjunto de dados da API PTAX](https://dadosabertos.bcb.gov.br/dataset/taxas-de-cambio-todos-os-boletins-diarios)
- [IBGE — API de dados agregados do SIDRA](https://servicodados.ibge.gov.br/api/docs/agregados?versao=3)
- [B3 — Série histórica do DI](https://www.b3.com.br/pt_br/market-data-e-indices/indices/indices-de-segmentos-e-setoriais/serie-historica-do-di.htm)
