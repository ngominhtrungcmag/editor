// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { delimiter, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { hash } from './m2-contract.mjs'

const { values } = parseArgs({ options: {
  'build-only': { type: 'boolean' }, output: { type: 'string' }, executable: { type: 'string' },
} })
assert(values['build-only'] || values.output, 'pass --output PATH or --build-only')
const root = fileURLToPath(new URL('../../', import.meta.url))
const dist = join(root, 'apps/web/dist')
const origin = 'https://orbital-smoke.test'
const flag = 'dspro.ui.experimental.rust.math'
const prefix = 'experimental.rust.math '
const evidence = { schema: 1, status: 'FAIL', modes: {}, provenance: {} }

let browser
try {
  const cli = (process.env.PATH ?? '').split(delimiter).filter(Boolean).map((dir) => join(dir, 'playwright-cli'))
    .find((file) => existsSync(file))
  assert(cli, 'locally installed playwright-cli not found on PATH')
  const require = createRequire(realpathSync(cli))
  const { chromium } = require('playwright')
  const assets = readdirSync(join(dist, 'assets'))
  const loaders = assets.filter((file) => /^loader-[\w-]+\.js$/.test(file))
  assert.equal(loaders.length, 1, 'build web with the generated Rust WASM pilot before running the smoke')
  const loaderPath = '/assets/' + loaders[0]
  const index = readFileSync(join(dist, 'index.html'), 'utf8')
  const entry = index.match(/<script type="module"[^>]+src="(\/assets\/[^"]+)"/)?.[1]
  assert(entry && assets.includes(entry.slice('/assets/'.length)), 'missing built web entry')
  evidence.provenance = {
    head: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
    scriptSha256: hash(readFileSync(fileURLToPath(import.meta.url))),
    indexSha256: hash(index), entry, loaderPath, playwright: require('playwright/package.json').version,
    served: {},
  }
  if (values['build-only']) {
    evidence.status = 'BUILD_ONLY'
    console.log('M2 Chrome smoke found the built web entry, Rust loader and local Playwright.')
  } else {
    browser = await chromium.launch({
      ...(values.executable ? { executablePath: resolve(values.executable) } : { channel: 'chrome' }),
      args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'],
    })
    evidence.environment = { chrome: browser.version(), platform: process.platform, arch: process.arch, node: process.version }
    const context = await browser.newContext({ serviceWorkers: 'block' })
    let current
    await context.routeWebSocket('**/*', (socket) => {
      current?.blockedOrigins.push(new URL(socket.url()).origin)
      return socket.close()
    })
    await context.route('**/*', async (route) => {
      const url = new URL(route.request().url())
      if (url.origin !== origin || route.request().method() !== 'GET') {
        current?.blockedOrigins.push(url.origin)
        return route.abort()
      }
      if (url.pathname === loaderPath) {
        current.loaderRequests++
        if (current.mode === 'failure') return route.abort()
      }
      const path = join(dist, url.pathname === '/' ? 'index.html' : url.pathname)
      const file = relative(dist, path)
      // Serve only the top-level build files and emitted assets from the disposable origin.
      if (!/^(?:assets\/)?[\w.-]+$/.test(file) || !existsSync(path) || realpathSync(path) !== path) {
        return route.fulfill({ status: 404, body: 'Not found' })
      }
      const body = readFileSync(path)
      evidence.provenance.served[file] ??= hash(body)
      return route.fulfill({ path, body })
    })
    const page = await context.newPage()
    page.on('console', (message) => {
      const line = message.text()
      if (line.startsWith(prefix)) current.diagnostics.push(line.slice(prefix.length))
    })
    page.on('pageerror', (error) => current.pageErrors.push(error.message))
    for (const mode of ['off', 'on', 'failure', 'rollback']) {
      current = evidence.modes[mode] = { mode, loaderRequests: 0, diagnostics: [], blockedOrigins: [], pageErrors: [] }
      if (mode === 'on') await page.evaluate((key) => localStorage.setItem(key, JSON.stringify({ value: true })), flag)
      if (mode === 'rollback') await page.evaluate((key) => localStorage.removeItem(key), flag)
      const enabled = mode === 'on' || mode === 'failure'
      const diagnostic = enabled ? page.waitForEvent('console', {
        predicate: (message) => message.text().startsWith(prefix), timeout: 15000,
      }) : null
      await Promise.all([page.goto(origin, { waitUntil: 'load' }), diagnostic])
      current.secureContext = await page.evaluate(() => isSecureContext && typeof crypto.randomUUID === 'function')
      assert(current.secureContext, 'synthetic HTTPS origin must expose crypto.randomUUID')
      await page.waitForFunction(() => !!document.querySelector('#root > *'))
      assert.equal(await page.evaluate((key) => localStorage.getItem(key), flag),
        enabled ? JSON.stringify({ value: true }) : null)
      if (!enabled) {
        // Dynamic imports are asynchronous, so observe requests after app startup.
        await page.waitForTimeout(500)
        assert.equal(current.loaderRequests, 0, mode)
        assert.deepEqual(current.diagnostics, [], mode)
      } else {
        assert.equal(current.loaderRequests, 1, mode)
        assert.equal(current.diagnostics.length, 1, mode)
        const result = JSON.parse(current.diagnostics[0])
        const fallback = mode === 'failure'
        assert.equal(result.state, fallback ? 'fallback' : 'active')
        assert.equal(result.backend, fallback ? 'typescript' : 'rust-wasm')
        assert.equal(result.reason, fallback ? 'load' : 'ready')
        assert.equal(result.fallbacks, fallback ? 1 : 0)
        assert.equal(result.verified, true)
      }
      assert.deepEqual(current.pageErrors, [], mode)
    }
    evidence.status = 'PASS'
    console.log('M2 Chrome smoke passed off, on, failure and rollback.')
  }
} catch (error) {
  evidence.failure = error.message
  throw error
} finally {
  try {
    await browser?.close()
  } finally {
    if (values.output) writeFileSync(values.output, JSON.stringify(evidence, null, 2) + '\n')
  }
}
