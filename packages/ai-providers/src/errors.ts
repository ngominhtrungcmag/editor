/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const messages = {
  "invalid-input": "Unsupported provider request or job.",
  "missing-credential": "A credential for this provider is required.",
  "invalid-credential": "The provider rejected its credential.",
  "rate-limited": "The provider rate limit was reached.",
  "job-failed": "The provider reported that the job failed.",
  "request-failed": "The provider request failed.",
  "invalid-response": "The provider returned an invalid response.",
  "response-too-large": "The provider response exceeded the size limit.",
  timeout: "The provider request timed out.",
  aborted: "The provider request was aborted.",
  unavailable: "This operation is unavailable for the provider.",
} as const;

export type ProviderErrorCode = keyof typeof messages;

export class ProviderError extends Error {
  readonly code: ProviderErrorCode;
  readonly status?: number;

  constructor(code: ProviderErrorCode, status?: number) {
    super(messages[code]);
    this.name = "ProviderError";
    this.code = code;
    this.status = status;
  }
}
