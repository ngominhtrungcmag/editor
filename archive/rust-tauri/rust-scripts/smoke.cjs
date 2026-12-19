// SPDX-License-Identifier: MPL-2.0
const { app, BrowserWindow } = require('electron')
const assert = require('node:assert/strict')
const { mkdtempSync, rmSync } = require('node:fs')
const { resolve, join } = require('node:path')
const { tmpdir } = require('node:os')
const profile = mkdtempSync(join(tmpdir(), 'orbital-smoke-'))
app.setPath('userData', profile)
app.on('quit', () => rmSync(profile, { recursive: true, force: true }))
app
  .whenReady()
  .then(async () => {
    const win = new BrowserWindow({
      show: false,
      webPreferences: { backgroundThrottling: false },
    })
    const wc = win.webContents
    let block = false,
      requests = 0,
      diagnostic = ''
    wc.session.webRequest.onBeforeRequest(({ url }, cb) => {
      const loader = /\/loader-[\w-]+\.js/.test(url)
      if (loader) requests++
      cb({ cancel: /^https?:/.test(url) || (block && loader) })
    })
    wc.on('console-message', (event) => {
      if (event.message.startsWith('experimental.rust.math '))
        diagnostic = event.message
    })
    for (const mode of ['off', 'on', 'missing', 'rollback']) {
      diagnostic = ''
      requests = 0
      block = mode === 'missing'
      await wc.session.clearCache()
      await win.loadFile(
        resolve(process.argv[2] || 'apps/desktop/web/index.html'),
      )
      for (let i = 0; i < 100 && !diagnostic; i++)
        await new Promise((r) => setTimeout(r, 20))
      assert(
        await wc.executeJavaScript(
          "!!document.getElementById('root')?.firstElementChild",
        ),
        'app not mounted',
      )
      if (mode === 'off' || mode === 'rollback') {
        assert.equal(requests, 0)
        assert.equal(diagnostic, '')
      } else {
        assert(requests > 0, 'no loader request')
        const result = JSON.parse(
          diagnostic.slice('experimental.rust.math '.length),
        )
        assert.equal(result.backend, block ? 'typescript' : 'rust-wasm')
        assert(result.verified)
        assert.equal(result.fallbacks, block ? 1 : 0)
      }
      console.log(mode, diagnostic)
      await wc.executeJavaScript(
        'localStorage.' +
          (block
            ? "removeItem('dspro.ui.experimental.rust.math')"
            : "setItem('dspro.ui.experimental.rust.math',JSON.stringify({value:true}))"),
      )
    }
    app.quit()
  })
  .catch((e) => {
    console.error(e)
    app.exit(1)
  })
