// SPDX-License-Identifier: MPL-2.0
import { app, BrowserWindow, session } from 'electron'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

app.setPath('userData', join(__dirname, 'profile'))
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('force-device-scale-factor', '1')
const startup = Date.now()

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest(({ url }, callback) => callback({ cancel: !url.startsWith('file:') }))
  const win = new BrowserWindow({
    width: 1024, height: 640, show: false, title: 'M4 preview benchmark',
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  })
  const diagnostics = []
  const processSamples = []
  const note = (value) => { if (diagnostics.length < 20) diagnostics.push(value) }
  win.webContents.on('console-message', ({ level, message }) => {
    if (level === 'error' || level === 'warning') note({ level, message: message.replaceAll(__dirname, '<benchmark>') })
  })
  win.webContents.on('render-process-gone', (_, details) => note({ renderer: details.reason, exitCode: details.exitCode }))

  const sample = () => processSamples.push({
    at: Date.now(),
    processes: app.getAppMetrics().map(({ pid, type, cpu, memory }) => ({
      pid, type, cpuPercent: cpu.percentCPUUsage, cpuCumulativeSeconds: cpu.cumulativeCPUUsage ?? null,
      residentKiB: memory.workingSetSize ?? null, peakResidentKiB: memory.peakWorkingSetSize ?? null,
    })),
  })
  sample()
  const timer = setInterval(sample, 250)
  let evidence
  let rendererPid = null
  try {
    await win.loadFile(join(__dirname, 'index.html'))
    rendererPid = win.webContents.getOSProcessId()
    win.show()
    const ready = Date.now()
    const subset = process.argv.includes('--subset')
    evidence = await win.webContents.executeJavaScript(`globalThis.runPerf(${subset})`)
    evidence.cold.electronMainToWindowMs = ready - startup
  } catch (error) {
    evidence = { status: 'HOLD', error: error.message }
  } finally {
    clearInterval(timer)
    sample()
    writeFileSync(join(__dirname, 'result.json'), JSON.stringify({
      ...evidence, diagnostics, processSamples, rendererPid,
      electron: process.versions.electron, chromium: process.versions.chrome, gpuFeatureStatus: app.getGPUFeatureStatus(),
      metrics: { sampleIntervalMs: 250, clock: 'Unix epoch milliseconds', cpuPercent: 'Electron process CPU share',
        residentKiB: 'Electron process workingSetSize in KiB' },
    }))
    if (!win.isDestroyed()) win.destroy()
    app.quit()
  }
}).catch((error) => {
  console.error(error)
  app.exit(1)
})
