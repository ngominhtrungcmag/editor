export type ChangelogEntry = {
  title: string;
  details: string[];
};

export const CHANGELOG_ENTRIES: readonly ChangelogEntry[] = [
  {
    title: "Deterministic composition rendering",
    details: [
      "Shared composition contracts, frame clocks, readiness barriers and render manifests.",
      "Golden frame hashes, progress reporting and deterministic render checks.",
    ],
  },
  {
    title: "Timeline and player workflow",
    details: [
      "CompositionPlayer, timeline state, scrubber controls and undo/redo commands.",
      "Thumbnail, filmstrip, caption and font preflight support.",
    ],
  },
  {
    title: "Orbital agent tools",
    details: [
      "Orbital CLI contracts, production loop, registry blocks and P0 skills.",
      "Catalog blocks, visual regression fixtures and local-only OAuth/sync workflows.",
    ],
  },
  {
    title: "Electron packaging reliability",
    details: [
      "Desktop packaging now includes the current web, CLI, runtime and docs bundles.",
      "Startup smoke coverage detects missing Electron runtime resources before release.",
    ],
  },
];

export function formatChangelog(entries: readonly ChangelogEntry[] = CHANGELOG_ENTRIES): string {
  return entries
    .map((entry) => `${entry.title}\n${entry.details.map((detail) => `• ${detail}`).join("\n")}`)
    .join("\n\n");
}
