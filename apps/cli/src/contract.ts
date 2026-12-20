/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export const CLI_SCHEMA_VERSION = 1 as const;

export const CLI_EXIT_CODES = {
  SUCCESS: 0,
  INPUT_ERROR: 2,
  RENDER_ERROR: 3,
  CANCELLED: 4,
} as const;

export type CliStatus = "ok" | "input_error" | "render_error" | "cancelled";

export type CliErrorDetail = {
  code: string;
  message: string;
  remediation?: string;
};

export type CliEnvelope<T = unknown> = {
  schemaVersion: typeof CLI_SCHEMA_VERSION;
  command: string;
  status: CliStatus;
  exitCode: number;
  data?: T;
  error?: CliErrorDetail;
};

export class CliInputError extends Error {
  readonly code: string;
  readonly remediation?: string;

  constructor(message: string, code = "INVALID_INPUT", remediation?: string) {
    super(message);
    this.name = "CliInputError";
    this.code = code;
    this.remediation = remediation;
  }
}

export class CliTimeoutError extends Error {
  readonly code = "TIMEOUT";
  readonly timeoutMs: number;
  readonly remediation = "Increase --timeout or inspect slow assets with `check`.";

  constructor(timeoutMs: number) {
    super(`Command timed out after ${timeoutMs}ms`);
    this.name = "CliTimeoutError";
    this.timeoutMs = timeoutMs;
  }
}

export class CliCancelledError extends Error {
  readonly code = "CANCELLED";
  readonly remediation = "Re-run the command when ready.";

  constructor(message = "Command cancelled", cause?: unknown) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = "CliCancelledError";
  }
}

export class CliRenderError extends Error {
  readonly code: string;
  readonly remediation?: string;

  constructor(message: string, code = "RENDER_ERROR", remediation?: string) {
    super(message);
    this.name = "CliRenderError";
    this.code = code;
    this.remediation = remediation;
  }
}

const STATUS_TO_EXIT_CODE: Record<Exclude<CliStatus, "ok">, number> = {
  input_error: CLI_EXIT_CODES.INPUT_ERROR,
  render_error: CLI_EXIT_CODES.RENDER_ERROR,
  cancelled: CLI_EXIT_CODES.CANCELLED,
};

/** Builds a versioned CLI success envelope. */
export function createSuccessEnvelope<T>(command: string, data: T): CliEnvelope<T> {
  return {
    schemaVersion: CLI_SCHEMA_VERSION,
    command,
    status: "ok",
    exitCode: CLI_EXIT_CODES.SUCCESS,
    data,
  };
}

/** Builds a versioned CLI error envelope mapped to `CLI_EXIT_CODES`. */
export function createErrorEnvelope(
  command: string,
  status: Exclude<CliStatus, "ok">,
  code: string,
  message: string,
  remediation?: string,
): CliEnvelope<never> {
  return {
    schemaVersion: CLI_SCHEMA_VERSION,
    command,
    status,
    exitCode: STATUS_TO_EXIT_CODE[status],
    error: {
      code,
      message,
      ...(remediation ? { remediation } : {}),
    },
  };
}

/** Parses and validates `--timeout <ms>` as a positive finite number. */
export function parseTimeoutMs(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  const value = trimmed.length > 0 ? Number(trimmed) : Number.NaN;
  if (!Number.isFinite(value) || value <= 0) {
    throw new CliInputError(
      `Invalid --timeout "${raw}": expected a positive number of milliseconds.`,
      "INVALID_TIMEOUT",
      "Pass a positive number of milliseconds, e.g. --timeout 5000.",
    );
  }
  return value;
}

/** Executes an async operation with optional timeout and `AbortSignal` cancellation. */
export async function executeWithTimeoutAndCancel<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  options?: { timeoutMs?: number; signal?: AbortSignal },
): Promise<T> {
  const timeoutMs = options?.timeoutMs;
  const externalSignal = options?.signal;

  if (externalSignal?.aborted) {
    throw new CliCancelledError("Command cancelled", externalSignal.reason);
  }

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onExternalAbort: (() => void) | undefined;

  const lifecyclePromise = new Promise<never>((_, reject) => {
    if (externalSignal) {
      onExternalAbort = () => {
        const err = new CliCancelledError("Command cancelled", externalSignal.reason);
        controller.abort(err);
        reject(err);
      };
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }

    if (timeoutMs !== undefined) {
      timer = setTimeout(() => {
        const err = new CliTimeoutError(timeoutMs);
        controller.abort(err);
        reject(err);
      }, timeoutMs);
    }
  });

  try {
    return await Promise.race([fn(controller.signal), lifecyclePromise]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (externalSignal && onExternalAbort) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  }
}

/** Classifies a thrown CLI error into contract status, exit code, and remediation. */
export function classifyCliError(error: unknown): {
  status: Exclude<CliStatus, "ok">;
  exitCode: number;
  code: string;
  message: string;
  remediation?: string;
} {
  if (
    error instanceof CliCancelledError
    || (error instanceof Error
      && (error.name === "AbortError"
        || error.name === "ReadinessCancelledError"
        || /\bcancell?ed\b/i.test(error.message)))
  ) {
    return {
      status: "cancelled",
      exitCode: CLI_EXIT_CODES.CANCELLED,
      code: "CANCELLED",
      message: error instanceof Error ? error.message : "Command cancelled",
      remediation: "Re-run the command when ready.",
    };
  }

  if (error instanceof CliInputError) {
    return {
      status: "input_error",
      exitCode: CLI_EXIT_CODES.INPUT_ERROR,
      code: error.code,
      message: error.message,
      ...(error.remediation ? { remediation: error.remediation } : {}),
    };
  }

  if (error instanceof CliTimeoutError) {
    return {
      status: "render_error",
      exitCode: CLI_EXIT_CODES.RENDER_ERROR,
      code: error.code,
      message: error.message,
      remediation: error.remediation,
    };
  }

  if (error instanceof CliRenderError) {
    return {
      status: "render_error",
      exitCode: CLI_EXIT_CODES.RENDER_ERROR,
      code: error.code,
      message: error.message,
      ...(error.remediation ? { remediation: error.remediation } : {}),
    };
  }

  const message = error instanceof Error ? error.message : String(error);
  if (/invalid input|not valid json|file not found|expected/i.test(message)) {
    return {
      status: "input_error",
      exitCode: CLI_EXIT_CODES.INPUT_ERROR,
      code: "INVALID_INPUT",
      message,
    };
  }

  return {
    status: "render_error",
    exitCode: CLI_EXIT_CODES.RENDER_ERROR,
    code: "RENDER_ERROR",
    message,
  };
}
