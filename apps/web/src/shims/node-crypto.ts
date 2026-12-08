/**
 * `@botcrew/protocol` imports `randomUUID` from `node:crypto` for `newId()`. The web client
 * never generates ids (the server owns them), but the import still reaches the bundler and
 * Rollup refuses to resolve a Node builtin with named exports. Vite aliases `node:crypto` to
 * this browser-safe module, which uses the same Web Crypto API when it is ever called.
 */
export function randomUUID(): string {
  return globalThis.crypto.randomUUID();
}
