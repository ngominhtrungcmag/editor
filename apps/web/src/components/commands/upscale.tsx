/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { useCommand } from "@/context/commands";
import { appleCan } from "@/lib/apple-ai";
import { byokOnly } from "@/lib/byok-mode";
import { useTransforms } from "@/components/genai/use-transforms";
import { TransformBar } from "./transform-bar";

export function UpscaleCommand() {
  const { targets, run, price } = useTransforms();

  useCommand({
    id: "upscale",
    title: "Upscale",
    group: "Media",
    icon: "arrow-scale",
    keywords: ["resolution", "enhance", "sharpen"],
    available: () => !byokOnly() || appleCan("upscale"),
    ready: () => targets("upscale").length > 0,
    run: () => run("upscale"),
    credits: () => price("upscale"),
    bar: () => <TransformBar type="upscale" verb="Upscale" empty="Select an image or video to upscale" />,
  });

  return null;
}
