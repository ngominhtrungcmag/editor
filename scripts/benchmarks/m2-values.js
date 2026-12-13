// SPDX-License-Identifier: MPL-2.0
export const check = (condition, message) => {
  if (!condition) throw Error(message)
}

export async function digest(bytes) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
    (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function digestValue(value) {
  return digest(new TextEncoder().encode(JSON.stringify(value, (_, item) => {
    if (typeof item === 'number' && (!Number.isFinite(item) || Object.is(item, -0))) {
      return { number: Object.is(item, -0) ? '-0' : String(item) }
    }
    return item === undefined ? { undefined: true } : item
  })))
}
