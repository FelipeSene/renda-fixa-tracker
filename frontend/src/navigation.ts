export type AppPage =
  | 'overview'
  | 'investments'
  | 'investment-detail'
  | 'investment-form'
  | 'projections'
  | 'precision'
  | 'data'
  | 'not-found'

export interface AppRoute {
  page: AppPage
  investmentId: number | null
  formMode: 'create' | 'edit' | null
  precisionInvestmentId: number | null
}

export function parseRoute(location: string): AppRoute {
  const url = new URL(location, 'http://localhost')
  const path = url.pathname.replace(/\/+$/, '') || '/'

  if (path === '/') {
    return {
      page: 'overview',
      investmentId: null,
      formMode: null,
      precisionInvestmentId: null,
    }
  }
  if (path === '/investments') {
    return {
      page: 'investments',
      investmentId: null,
      formMode: null,
      precisionInvestmentId: null,
    }
  }
  if (path === '/investments/new') {
    return {
      page: 'investment-form',
      investmentId: null,
      formMode: 'create',
      precisionInvestmentId: null,
    }
  }
  const investmentMatch = path.match(/^\/investments\/(\d+)(\/edit)?$/)
  if (investmentMatch) {
    const investmentId = Number(investmentMatch[1])
    if (Number.isSafeInteger(investmentId) && investmentId > 0) {
      return {
        page: investmentMatch[2] ? 'investment-form' : 'investment-detail',
        investmentId,
        formMode: investmentMatch[2] ? 'edit' : null,
        precisionInvestmentId: null,
      }
    }
  }
  if (path === '/projections') {
    return {
      page: 'projections',
      investmentId: null,
      formMode: null,
      precisionInvestmentId: null,
    }
  }
  if (path === '/precision') {
    const investmentId = Number(url.searchParams.get('investment_id'))
    return {
      page: 'precision',
      investmentId: null,
      formMode: null,
      precisionInvestmentId:
        Number.isSafeInteger(investmentId) && investmentId > 0
          ? investmentId
          : null,
    }
  }
  if (path === '/data') {
    return {
      page: 'data',
      investmentId: null,
      formMode: null,
      precisionInvestmentId: null,
    }
  }
  return {
    page: 'not-found',
    investmentId: null,
    formMode: null,
    precisionInvestmentId: null,
  }
}

export function getPageTitle(page: AppPage) {
  switch (page) {
    case 'overview':
      return 'Visão geral'
    case 'investments':
      return 'Investimentos'
    case 'investment-detail':
      return 'Detalhe do investimento'
    case 'investment-form':
      return 'Investimento'
    case 'projections':
      return 'Projeções'
    case 'precision':
      return 'Precisão'
    case 'data':
      return 'Dados'
    case 'not-found':
      return 'Página não encontrada'
  }
}
