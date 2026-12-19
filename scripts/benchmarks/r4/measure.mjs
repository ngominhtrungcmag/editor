// SPDX-License-Identifier: MPL-2.0

export function stats(values) {
  if (!values.length) return { n: 0, median: null, p95: null }
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return { n: sorted.length, median: (sorted[middle] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2,
    p95: sorted[Math.ceil(sorted.length * 0.95) - 1] }
}

export function coveredMs(start, end, spans) {
  let covered = 0
  let cursor = start
  for (const [left, right] of [...spans].sort((a, b) => a[0] - b[0])) {
    const from = Math.max(left, cursor)
    const to = Math.min(right, end)
    if (to <= from) continue
    covered += to - from
    cursor = to
  }
  return covered
}

function cpuSeconds(time) {
  const [clock, days = '0'] = time.split('-').reverse()
  return Number(days) * 86400 + clock.split(':').reduce((total, part) => total * 60 + Number(part), 0)
}

export function processTree(output, electronPid, launcherPid, labels) {
  const rows = output.trim().split('\n').filter(Boolean).map((line) => {
    const [pid, ppid, rss, cpu, command] = line.trim().split(/\s+/, 5)
    return { pid: Number(pid), ppid: Number(ppid), rssKiB: Number(rss), cpuSeconds: cpuSeconds(cpu), command }
  })
  const tree = new Set([electronPid])
  const launcher = new Set([launcherPid])
  for (let previous = 0; previous !== tree.size + launcher.size;) {
    previous = tree.size + launcher.size
    for (const { pid, ppid } of rows) {
      if (tree.has(ppid)) tree.add(pid)
      else if (launcher.has(ppid) && pid !== electronPid) launcher.add(pid)
    }
  }
  const select = (ids) => rows.filter(({ pid }) => ids.has(pid)).map(({ command, ...row }) => ({ ...row,
    role: labels[row.pid] ?? (command?.endsWith('/esbuild') || command === 'esbuild' ? 'esbuild' : 'unclassified') }))
  const electron = select(tree)
  const orchestration = select(launcher)
  const missingPids = [...new Set([electronPid, ...Object.keys(labels).map(Number)])]
    .filter((pid) => !electron.some((row) => row.pid === pid))
  return { electron, orchestration, missingPids,
    observedTreeRssKiB: electron.length ? electron.reduce((total, row) => total + row.rssKiB, 0) : null }
}
