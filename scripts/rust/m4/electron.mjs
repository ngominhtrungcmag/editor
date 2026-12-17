// SPDX-License-Identifier: MPL-2.0
import { app, BrowserWindow, session } from 'electron'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

app.setPath('userData', join(__dirname, 'profile'))
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('force-device-scale-factor', '1')
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest(({ url }, callback) => callback({ cancel: !url.startsWith('file:') }))
  const win = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  })
  const diagnostics = []
  const note = (value) => { if (diagnostics.length < 20) diagnostics.push(value) }
  win.webContents.on('console-message', ({ level, message, sourceId, lineNumber }) => {
    if (level === 'error' || level === 'warning') {
      note({ level, message, source: sourceId?.replaceAll(__dirname, '<pilot>'), line: lineNumber })
    }
  })
  win.webContents.on('render-process-gone', (_, details) => note({ renderer: details.reason, exitCode: details.exitCode }))
  let evidence
  try {
    await win.loadFile(join(__dirname, 'index.html'))
    evidence = await win.webContents.executeJavaScript(
      'typeof globalThis.runM4 === "function" ? globalThis.runM4() : ({status: "HOLD", error: "pilot script did not initialize"})',
    )
  } catch (error) {
    evidence = { status: 'HOLD', error: error.message }
  } finally {
    writeFileSync(join(__dirname, 'result.json'), JSON.stringify({
      ...evidence, diagnostics, electron: process.versions.electron, chromium: process.versions.chrome,
      gpuFeatureStatus: app.getGPUFeatureStatus(),
    }))
    if (!win.isDestroyed()) win.destroy()
    app.quit()
  }
}).catch((error) => {
  console.error(error)
  app.exit(1)
})
