# Electron benchmark utilities

Run from the repository root on macOS or Linux with Node.js 24 or later and npm.
The Electron checks require a graphical session and 1080p AVC encoding support.

```sh
npm ci
npm test
npm run check
node scripts/benchmarks/m2.mjs
```

### Desktop console retention (standalone, no npm install or GUI)

```sh
node --expose-gc scripts/benchmarks/console-mirror.mjs
```

Feeds 64 synthetic ~1 MiB messages into the old substring-based reference and
the actual desktop mirror in the same Node process. Both keep the same visible
4,000 UTF-16 code units per message plus a count of omitted units. The mirror
also bounds source labels (1,024 units plus marker) and keeps the last 2,000
entries across renderer documents. The benchmark uses only synthetic labels
and reports counts and memory deltas, not log contents.

One run on Node 24.24.0 (V8 13.6, Linux), after forced GC:

| Input | Heap delta, reference → current | External delta, reference → current |
| --- | ---: | ---: |
| JS strings | 64.0 MiB → 277 KiB | 40 B → 64 KiB |
| Buffer-backed Latin-1 strings | 26 KiB → 262 KiB | 64.0 MiB → 0 B |

Each run stored 257,408 visible message characters. The allocator, Node version
and string representation affect these figures; they are not pass/fail
thresholds or measurements of Electron RSS, CPU or an entire video workflow.
