/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { Button } from "@/components/ui/button";

export function DashboardSignInRequired(props: { onOpenProjects(): void }) {
  return (
    <div class="m-auto flex flex-col items-center gap-4 px-4 text-center">
      <h1 class="text-lg font-medium">Sign-in required</h1>
      <p class="text-sm text-muted-foreground">Use Electron to sign in and access online services.</p>
      <Button variant="secondary" onClick={props.onOpenProjects}>Local projects</Button>
    </div>
  );
}
