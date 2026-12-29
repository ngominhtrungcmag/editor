/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPortal,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox, CheckboxControl, CheckboxInput, CheckboxLabel } from "@/components/ui/checkbox";
import { openQuestion, setOpenTarget, type OpenTarget } from "@/lib/open-target";
import { createEffect, createSignal } from "solid-js";

/** Asks which window a project opens in; put up by `opensHere`. */
export function OpenProjectDialog() {
  const [remember, setRemember] = createSignal(false);
  let primary: HTMLButtonElement | undefined;

  createEffect(() => {
    if (openQuestion()) setRemember(false);
  });

  const answer = (target: OpenTarget | null) => {
    if (target && remember()) setOpenTarget(target);
    openQuestion()?.(target);
  };

  return (
    <AlertDialog open={openQuestion() !== null} onOpenChange={(open) => !open && answer(null)}>
      <AlertDialogPortal>
        <AlertDialogContent
          onOpenAutoFocus={(event: Event) => {
            event.preventDefault();
            primary?.focus();
          }}
        >
          <div class="flex gap-4">
            <div aria-hidden="true" class="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary text-xl font-semibold text-primary-foreground">
              ?
            </div>
            <div class="flex min-w-0 flex-col gap-4">
              <AlertDialogHeader class="text-left">
                <AlertDialogTitle>Open Project</AlertDialogTitle>
                <AlertDialogDescription>
                  Projects can either be opened in a new window, or replace the project in the current window.
                  <span class="mt-3 block">How would you like to open the project?</span>
                </AlertDialogDescription>
              </AlertDialogHeader>
              <Checkbox checked={remember()} onChange={setRemember} class="flex items-center">
                <CheckboxInput />
                <CheckboxControl class="peer-focus-visible:ring-2 peer-focus-visible:ring-ring" />
                <CheckboxLabel>Don't ask again</CheckboxLabel>
              </Checkbox>
            </div>
          </div>
          <AlertDialogFooter>
            <Button variant="outline" onClick={() => answer(null)}>Cancel</Button>
            <Button variant="outline" onClick={() => answer("new")}>New Window</Button>
            <Button ref={primary} onClick={() => answer("this")}>This Window</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialogPortal>
    </AlertDialog>
  );
}
