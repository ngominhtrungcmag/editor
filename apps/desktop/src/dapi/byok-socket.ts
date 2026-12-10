/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { chmodSync, mkdirSync, rmdirSync, unlinkSync } from "node:fs";
import { createServer } from "node:http";
import { createConnection } from "node:net";
import { dirname, join } from "node:path";

import type { RequestListener, Server } from "node:http";
import {
  byokSocketPaths,
  validateByokSocket,
  validateByokSocketDirectory,
} from "@diffusionstudio/dapi/byok-socket";

type ByokSocketServerOptions = {
  requestHandler: RequestListener;
  /** Test-only override for the macOS per-user temporary root. */
  root?: string;
};

export class ByokSocketServer {
  private readonly paths: ReturnType<typeof byokSocketPaths>;
  private readonly requestHandler: RequestListener;
  private running?: Promise<Server>;
  private stopping?: Promise<void>;

  constructor(options: ByokSocketServerOptions) {
    this.paths = byokSocketPaths(options.root);
    this.requestHandler = options.requestHandler;
  }

  get socketPath(): string {
    return this.paths.socket;
  }

  async start(): Promise<void> {
    if (this.stopping) throw new Error("BYOK socket is stopping");
    this.running ??= this.listen().catch((error) => {
      this.running = undefined;
      throw error;
    });
    await this.running;
  }

  stop(): Promise<void> {
    if (!this.running) return Promise.resolve();
    this.stopping ??= this.running.then(close, () => {}).finally(() => {
      this.running = undefined;
      this.stopping = undefined;
    });
    return this.stopping;
  }

  private async listen(): Promise<Server> {
    const { directory, socket } = this.paths;
    // Revalidate the root before creating anything in it.
    byokSocketPaths(dirname(directory));
    try {
      mkdirSync(directory, { mode: 0o700 });
    } catch (error) {
      if (!hasCode(error, "EEXIST")) throw error;
    }
    validateByokSocketDirectory(directory);
    await this.removeStaleSocket();
    validateByokSocketDirectory(directory);

    const server = createServer(this.requestHandler);
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socket, () => {
        server.off("error", reject);
        try {
          chmodSync(socket, 0o600);
          validateByokSocket(socket);
          server.on("error", () => console.error("[dapi] BYOK socket server error"));
          resolve();
        } catch (error) {
          reject(error);
        }
      });
    }).catch(async (error) => {
      if (server.listening) await close(server);
      throw error;
    });
    return server;
  }

  private async removeStaleSocket(): Promise<void> {
    const { directory, socket } = this.paths;
    let original;
    try {
      original = validateByokSocket(socket);
    } catch (error) {
      if (hasCode(error, "ENOENT")) return;
      throw error;
    }
    if (await socketIsListening(socket)) throw new Error("BYOK socket is already in use");

    // Serialize stale recovery across desktop processes before rechecking the inode.
    const lock = join(directory, "reap");
    // shortcut: SIGKILL can strand the guard, use an OS lock if that window needs automatic recovery.
    mkdirSync(lock, { mode: 0o700 });
    try {
      const current = validateByokSocket(socket);
      if (current.dev !== original.dev || current.ino !== original.ino ||
          current.birthtimeMs !== original.birthtimeMs) {
        throw new Error("BYOK socket changed during stale recovery");
      }
      unlinkSync(socket);
    } finally {
      rmdirSync(lock);
    }
  }
}

function socketIsListening(path: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(path);
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", (error) => {
      if (hasCode(error, "ECONNREFUSED")) resolve(false);
      else reject(error);
    });
    socket.setTimeout(1_000, () => {
      socket.destroy();
      reject(new Error("Timed out checking the BYOK socket"));
    });
  });
}

function close(server: Server): Promise<void> {
  // Node unlinks the listening socket as part of closing the server.
  return new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
    server.closeAllConnections();
  });
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}
