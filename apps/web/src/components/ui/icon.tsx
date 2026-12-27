/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import antigravityIcon from "@/assets/antigravity.svg?url";
import { cx } from "@/lib/cva";
import type { Component, JSX } from "solid-js";

// Eagerly load all icons as components
const icons = import.meta.glob<{ default: Component<JSX.SvgSVGAttributes<SVGSVGElement>> }>(
  '/src/assets/icons/*.svg',
  { eager: true }
);

type IconProps = {
  name: string;
  class?: string
}

export function Icon(props: IconProps) {
  const getIcon = () => {
    const path = `/src/assets/icons/${props.name}.svg`;
    return icons[path]?.default;
  };

  return (
    <>
      {(() => {
        const className = cx("size-[25px] shrink-0", props.class);
        if (APP_CHANNEL === "beta" && props.name.startsWith("orbital-logo")) {
          return <img src={`${import.meta.env.BASE_URL}mark-beta.png`} alt="" class={className} />;
        }
        if (props.name === "agent.google-antigravity") {
          return <img src={antigravityIcon} alt="" class={className} />;
        }
        const IconComponent = getIcon();
        return IconComponent ? <IconComponent class={className} /> : null;
      })()}
    </>
  )
}
