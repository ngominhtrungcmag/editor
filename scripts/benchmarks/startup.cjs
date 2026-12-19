// SPDX-License-Identifier: MPL-2.0
const { app, BrowserWindow } = require('electron')
const { mkdtempSync, rmSync } = require('node:fs')
const { join, resolve } = require('node:path')
const assert = require('node:assert/strict')
const profile = mkdtempSync(join(require('node:os').tmpdir(), 'orbital-start-'))
app.setPath('userData', profile)
app.on('quit', () => rmSync(profile, { recursive: true, force: true }))
app
  .whenReady()
  .then(async () => {
    const files = process.argv.slice(2).map((p) => resolve(p))
    assert.equal(files.length, 2)
    const win = new BrowserWindow({
      show: false,
      webPreferences: { backgroundThrottling: false },
    })
    const wc = win.webContents
    wc.session.webRequest.onBeforeRequest(({ url }, cb) =>
      cb({ cancel: /^https?:/.test(url) }),
    )
    const runs = []
    for (let i = 0; i < 24; i++) {
      for (const index of i % 2 ? [1, 0] : [0, 1]) {
        const t = performance.now()
        await win.loadFile(files[index])
        const ms = performance.now() - t
        assert(
          await wc.executeJavaScript(
            "!!document.getElementById('root')?.firstElementChild",
          ),
        )
        runs.push({
          candidate: !!index,
          phase: i === 0 ? 'first' : i < 4 ? 'warmup' : 'measured',
          ms,
        })
      }
    }
    console.log(JSON.stringify(runs))
    app.quit()
  })
  .catch((e) => {
    console.error(e)
    app.exit(1)
  })
