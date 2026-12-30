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
import { flushActiveProject } from "@/context/project";
import { renderOverlay } from "@/context/render";
import { mainBridge } from "@/lib/ipc";
import { MAIN_CHANNELS } from "@desktop-host/main-channels";
import { createSignal, onCleanup } from "solid-js";

/** The confirmation the desktop app asks for before it quits. */
export function QuitDialog() {
  const [open, setOpen] = createSignal(false);
  const [name, setName] = createSignal("");
  const [count, setCount] = createSignal(0);

  const stopQuit = mainBridge.handle(MAIN_CHANNELS.APP_QUIT_REQUESTED, (request) => {
    setName(request.name);
    setCount(request.count);
    setOpen(true);
    void mainBridge.call(MAIN_CHANNELS.APP_QUIT_SHOWN, undefined);
  });
  const stopFlush = mainBridge.handle(MAIN_CHANNELS.APP_FLUSH_REQUESTED, ({ id, unloading }) => {
    const acknowledge = (saved: boolean) => mainBridge.call(MAIN_CHANNELS.APP_FLUSH_DONE, { id, saved }).catch(() => {});
    if (unloading && renderOverlay()) {
      void acknowledge(false);
      return;
    }
    void flushActiveProject(unloading).then(() => acknowledge(true), (error) => {
      console.warn("Could not flush project edits before closing the editor.", error);
      return acknowledge(false);
    });
  });
  onCleanup(() => {
    stopQuit();
    stopFlush();
  });

  return (
    <AlertDialog open={open()} onOpenChange={setOpen}>
      <AlertDialogPortal>
        {/* Above every other dialog and the full-page overlays (z-[100]). */}
        <AlertDialogContent class="z-[110]">
          <AlertDialogHeader>
            <AlertDialogTitle>Quit {name()}?</AlertDialogTitle>
            <AlertDialogDescription>
              {count() > 1
                ? `Quitting will close ${count()} projects and stop any exports or agents still working. To continue, reopen the app.`
                : "Quitting will close the app and stop any exports or agents still working. To continue, reopen the app."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button onClick={() => void mainBridge.call(MAIN_CHANNELS.APP_QUIT, undefined)}>Quit</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialogPortal>
    </AlertDialog>
  );
}
