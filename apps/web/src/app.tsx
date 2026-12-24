/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { Router, HashRouter, Route, useLocation, useNavigate } from '@solidjs/router';
import { ColorModeProvider } from '@kobalte/core';
import { Show, createEffect, createMemo, onCleanup, type JSX } from 'solid-js';
import { Toaster } from "@/components/ui/sonner";

import { AuthProvider, useAuth } from '@/context/auth';
import { CommandsProvider } from '@/context/commands';
import { CommandPalette, ReloadWindowCommand } from '@/components/commands';
import { PersistRoute } from '@/lib/persist-route';
import { canAccessLocalEditor } from '@/lib/local-mode';
import { useColorMode } from "@kobalte/core";
import { mainBridge } from "@/lib/ipc";
import { MAIN_CHANNELS } from "@desktop-host/main-channels";
import { EditorApi } from '@/dapi';
import { renderOverlay } from '@/context/render';
import { UpgradeDialog } from '@/components/upgrade-dialog';
import { PurchaseSuccess } from '@/components/purchase-success';
import { QuitDialog } from '@/components/quit-dialog';
import { ScreenTooSmall } from '@/components/screen-too-small';
import { UnsupportedBrowser } from '@/components/unsupported-browser';
import { ProjectPage } from '@/pages/project';
import { LoginPage } from '@/pages/login';
import { AuthCallbackPage } from '@/pages/auth-callback';
import { NotFoundPage } from '@/pages/not-found';
import { DashboardPage } from '@/pages/dashboard';

function AuthGate(props: { children: JSX.Element }) {
  const auth = useAuth();

  return (
    <Show when={!auth.isLoading() && canAccessLocalEditor()}>
      {props.children}
    </Show>
  );
}

function BootSplash() {
  const auth = useAuth();

  createEffect(() => {
    if (auth.isLoading()) return;
    document.getElementById('boot-splash')?.remove();
  });

  return null;
}

function DashboardRoute() {
  return <AuthGate><DashboardPage /></AuthGate>;
}

function AccountOverlays() {
  return (
    <>
      <UpgradeDialog />
      <PurchaseSuccess />
    </>
  );
}

function TitleBarColorMode() {
  const { colorMode } = useColorMode();

  createEffect(() => {
    if (window.desktop?.platform === "win32" || window.desktop?.platform === "darwin") {
      mainBridge.call(MAIN_CHANNELS.WINDOW_SET_COLOR_MODE, { mode: colorMode() });
    };
  });

  return null;
}

function AppMenuNavigation() {
  const navigate = useNavigate();

  createEffect(() => {
    if (!window.desktop) return;
    const unsubscribe = mainBridge.handle(MAIN_CHANNELS.APP_SETTINGS, () => {
      void navigate('/?dashboard=settings');
    });
    onCleanup(unsubscribe);
  });

  return null;
}

function ReportRendering() {
  const rendering = createMemo(() => renderOverlay() !== null);
  let reported = Promise.resolve();

  createEffect(() => {
    if (!window.desktop) return;
    const busy = rendering();
    reported = reported.then(() => mainBridge.call(MAIN_CHANNELS.WINDOW_SET_BUSY, { busy }))
      .catch(() => console.warn("Could not report the desktop render status."));
  });

  return null;
}

function EnvironmentOverlays() {
  const location = useLocation();
  const onCheckoutPage = () => location.pathname.startsWith('/checkout');

  return (
    <Show when={!onCheckoutPage()}>
      <ScreenTooSmall />
      <UnsupportedBrowser />
    </Show>
  );
}

function App() {
  const RouterComponent = window.desktop ? HashRouter : Router;
  return (
    <RouterComponent
      root={(props) => (
        <ColorModeProvider initialColorMode="dark">
          <AuthProvider>
            <CommandsProvider>
              {props.children}
              <AppMenuNavigation />
              <CommandPalette />
              <ReloadWindowCommand />
              <BootSplash />
              <AccountOverlays />
              <EditorApi />
            </CommandsProvider>
          </AuthProvider>
          <Toaster />
          <EnvironmentOverlays />
          <QuitDialog />
          <ReportRendering />
          <PersistRoute />
          <TitleBarColorMode />
        </ColorModeProvider>
      )}
    >
      <Route path="/login" component={LoginPage} />
      <Route path="/auth/callback" component={AuthCallbackPage} />
      <Route path="/" component={DashboardRoute} />
      <Route path="/projects/*ref" component={() => <AuthGate><ProjectPage /></AuthGate>} />
      <Route path="*404" component={NotFoundPage} />
    </RouterComponent>
  );
}

export default App;
