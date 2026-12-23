# Visão de Carteira

Aplicação local para cadastrar CDBs, LCIs e LCAs e registrar valores observados na corretora.

## Requisitos

- Node.js e npm para o frontend.
- `uv` para criar/usar o ambiente Python do backend. O projeto fixa Python 3.14.

Os runtimes já detectados nesta máquina são Node.js 24 e Python 3.14 via `uv`. O atalho global `python` do Windows aponta para a Microsoft Store, então use os comandos `uv` abaixo.

## Executar em desenvolvimento

Abra dois terminais no diretório do projeto.

### Terminal 1 — backend

```powershell
Set-Location backend
uv sync --python 3.14
uv run --python 3.14 uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

### Terminal 2 — frontend

```powershell
Set-Location frontend
npm install
npm run dev
```

Abra o endereço mostrado pelo Vite, normalmente `http://localhost:5173`. O frontend encaminha as chamadas `/api` para o FastAPI em `http://127.0.0.1:8000`.

O SQLite será criado em `backend/data/portfolio.sqlite3`. Esse diretório é excluído do Git e contém seus dados locais.

## Uso local e segurança

O app é apenas para uso local e a API não tem autenticação. Nunca rode o backend com `--host 0.0.0.0` nem exponha sua porta por túnel ou rede. O banco de dados e os backups contêm dados financeiros pessoais e não devem ser commitados. Feche o backend quando não estiver usando.

## Navegação

O frontend usa rotas no caminho da URL, com a History API do navegador e sem uma dependência de roteamento adicional:

- `/` — Visão geral
- `/investments` — lista, busca e filtros
- `/investments/new` — novo investimento
- `/investments/:id` — detalhe de um investimento
- `/investments/:id/edit` — edição
- `/projections` — gráfico, filtros e simuladores
- `/precision` — registro e comparação de valores observados
- `/data` — estado dos indicadores e premissas disponíveis

Links diretos e recarregamento dessas rotas funcionam no servidor de desenvolvimento/preview do Vite.

## Verificações

Backend:

```powershell
Set-Location backend
uv run --python 3.14 pytest
```

Frontend:

```powershell
Set-Location frontend
npm run build
npm run lint
npm test
```

## Estado do protótipo

O app organiza a carteira em Visão geral, Investimentos, Projeções, Precisão e Dados. Inclui cadastro, edição, arquivamento/restauração e exclusão permanente de investimentos arquivados; registro e histórico de valores observados; estimativas e projeções aproximadas; gráfico da carteira e simuladores existentes. Os dados ficam em SQLite.

CDI e IPCA são consultados no SGS do Banco Central e armazenados em cache. Meta Selic, USD/BRL, exportação/importação de backup JSON e snapshots automáticos diários ainda não estão implementados. As estimativas usam aproximações documentadas na especificação e não substituem o valor de resgate informado pela corretora.

O botão global “Recarregar dados” repete as consultas atuais do dashboard; não existe endpoint dedicado de atualização manual de indicadores. A resposta informa data, estado e o último valor observado de CDI e IPCA, na unidade que o cálculo já aplica: % ao dia para o CDI e % ao mês para o IPCA.
