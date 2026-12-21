import assert from 'node:assert/strict'
import test from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

test('every application route renders its own heading and global actions', async () => {
  const server = await createServer({
    configFile: false,
    root: process.cwd(),
    server: { middlewareMode: true, hmr: false },
  })
  const previousWindow = globalThis.window

  try {
    const { default: App } = await server.ssrLoadModule('/src/App.tsx')
    const routes = [
      ['/', 'Visão geral'],
      ['/investments', 'Investimentos'],
      ['/investments/new', 'Novo investimento'],
      ['/investments/19', 'Detalhe do investimento'],
      ['/investments/19/edit', 'Editar investimento'],
      ['/projections', 'Projeções'],
      ['/precision', 'Precisão'],
      ['/data', 'Dados'],
    ]

    for (const [path, heading] of routes) {
      const url = new URL(path, 'http://localhost')
      globalThis.window = {
        location: { pathname: url.pathname, search: url.search },
      }
      const markup = renderToStaticMarkup(React.createElement(App))
      assert.match(markup, new RegExp(`<h1[^>]*>${heading}</h1>`))
      assert.match(markup, /href="\/investments\/new"/)
      assert.match(markup, /href="\/precision"/)
    }
  } finally {
    if (previousWindow === undefined) {
      delete globalThis.window
    } else {
      globalThis.window = previousWindow
    }
    await server.close()
  }
})
