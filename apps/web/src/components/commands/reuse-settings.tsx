/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { toast } from "somoto";
import { byokOnly } from "@/lib/byok-mode";
import { api } from "@/lib/api";
import { useCommand } from "@/context/commands";
import { usePromptInput } from "@/context/prompt-input";
import { useMediaSelection } from "@/components/genai/selection";
import { canRerun, cloudJob, inputToConfig } from "@/components/genai/byok-models";
import { fitToModel, toConfig } from "@/components/genai/requests";

/**
 * Opens the prompt box with the settings the first selected generated image
 * was made with. The job is fetched on pick rather than kept up with the
 * selection, which this command is mounted for the whole time. A BYOK asset
 * carries its request itself.
 */
export function ReuseSettingsCommand() {
  const { openPromptInput } = usePromptInput();
  const { imageMedia } = useMediaSelection();

  const first = () => imageMedia().find((entry) => canRerun(byokOnly(), entry.asset))?.asset;

  const reuse = async () => {
    const asset = first();
    if (!asset) return;

    try {
      const own = asset.byok && inputToConfig(asset.byok);
      const id = cloudJob(asset);
      const config = byokOnly() ? own && fitToModel(own) : id ? toConfig((await api.jobs.get.query({ id })).request) : undefined;
      if (!config) {
        toast("No generation config found", { description: "This asset wasn't generated with a prompt." });
        return;
      }
      openPromptInput(config);
    } catch (error) {
      toast("Failed to load the generation", { description: error instanceof Error ? error.message : "Unknown error" });
    }
  };

  useCommand({
    id: "reuse-settings",
    title: "Reuse generation settings",
    group: "Generate",
    icon: "reuse-settings",
    keywords: ["prompt", "config"],
    available: () => first() !== undefined,
    run: () => void reuse(),
  });

  return null;
}
