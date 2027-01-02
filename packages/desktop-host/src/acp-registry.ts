export type AcpInstallRequest = {
  id: string;
  name: string;
  version?: string;
  packageName: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
};

export type InstalledAcpAgent = Omit<AcpInstallRequest, "packageName"> & { path: string };

// ACP Registry v1, Auggie's npx distribution.
export const auggie = {
  id: "auggie",
  name: "Auggie CLI",
  version: "v1.3.1",
  packageName: "@augmentcode/auggie@1.3.1",
  command: "auggie",
  args: ["--acp"],
  env: { AUGMENT_DISABLE_AUTO_UPDATE: "1" },
} satisfies AcpInstallRequest;
