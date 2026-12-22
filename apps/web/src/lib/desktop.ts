/* Electron is the only supported desktop host. These no-op fallbacks keep
 * shared browser paths predictable while legacy callers are removed. */

/** Whether the legacy native bridge is present in the current host. */
export const isLegacyDesktop = (): boolean =>
  typeof window !== "undefined" && window.__LEGACY__ !== undefined;
export const legacyCutoverBuild = false;
export async function installLegacyDesktop(): Promise<void> {}

export type LegacyRecentProject = { dir: string; id: string; legacyIdentity?: string };

export async function legacyProjectRequest(_channel: string, _payload: unknown): Promise<any> {
  throw new Error("The legacy native project bridge is unavailable.");
}

export async function invokeLegacyMain(_core: unknown, _id: string, _channel: string, _payload: unknown): Promise<{ ok: boolean; id?: string; data?: unknown; error?: string }> {
  throw new Error("The legacy native bridge is unavailable.");
}

export async function beginLegacyCallback(_kind: string): Promise<string> {
  throw new Error("The legacy native callback is unavailable.");
}

export async function saveLegacyCredential(_provider: string): Promise<unknown> {
  throw new Error("The legacy native credential store is unavailable.");
}

export async function copyLegacyMcpConfiguration(_force = false): Promise<void> {
  throw new Error("The legacy native MCP configuration is unavailable.");
}

export async function readLegacyProjectFile(_path: string): Promise<File> {
  throw new Error("The legacy native file bridge is unavailable.");
}

export function bindFinderStage(_event: DragEvent, _guard: () => () => boolean): false {
  return false;
}

export function finderProjectFile(_file: File): undefined {
  return undefined;
}

export function finderChatFiles(_event: DragEvent, _guard: () => boolean): { files: Promise<{ name: string; path: string }[]>; verify: () => void } | undefined {
  return undefined;
}

export function legacyGuestDashboardView(value: string | string[] | undefined): string | undefined {
  const view = Array.isArray(value) ? value[0] : value;
  return view === "home" || view === "projects" || view === "drafts" || view === "settings"
    ? view
    : undefined;
}

declare global {
  interface Window {
    __LEGACY__?: { core?: { invoke?: (...args: unknown[]) => Promise<unknown> }; event: { listen: (event: string, handler: (payload: unknown) => void) => Promise<() => void> } };
    __orbitalWindowUi?: boolean;
  }
}
