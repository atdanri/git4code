/**
 * Helpers for commit hashes.
 * This file must not import 'vscode', Node or DOM APIs: the extension host and the webviews use it.
 */

/** Whether the text is a full commit hash (SHA-1 or SHA-256). */
export function isHash(value: string): boolean {
  return /^[0-9a-f]{40,64}$/.test(value);
}

/** The abbreviated hash shown in the UI. */
export function shortHash(hash: string): string {
  return hash.slice(0, 8);
}
