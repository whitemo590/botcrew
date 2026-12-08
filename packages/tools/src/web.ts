import { clearTimeout, setTimeout } from "node:timers";
import { z } from "zod";
import type { ToolSpec } from "./types.ts";
import { failure, parseArgs, success } from "./types.ts";

const FETCH_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_BYTES = 512 * 1024;

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  hellip: "…",
  mdash: "—",
  ndash: "–",
  laquo: "«",
  raquo: "»",
};

function decodeEntities(input: string): string {
  return input.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body.startsWith("#")) {
      const hex = body[1] === "x" || body[1] === "X";
      const digits = hex ? body.slice(2) : body.slice(1);
      const code = Number.parseInt(digits, hex ? 16 : 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return whole;
      try {
        return String.fromCodePoint(code);
      } catch {
        return whole;
      }
    }
    return NAMED_ENTITIES[body] ?? whole;
  });
}

/**
 * Deliberately crude HTML flattening: this is for reading pages, not rendering
 * them. Script/style bodies and tags never reach the model as markup.
 */
export function htmlToText(html: string): string {
  let text = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|section|article|li|tr|h[1-6]|blockquote)\s*>/gi, "\n")
    .replace(/<[^>]*>/g, " ");
  text = decodeEntities(text);
  return text
    .replace(/[ \t\f\v\u00a0]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const WebFetchParams = z.strictObject({
  url: z.string().min(1).max(2048),
  maxBytes: z.number().int().min(1).max(DEFAULT_MAX_BYTES).optional(),
});

export const webFetchTool: ToolSpec = {
  name: "web_fetch",
  description:
    "Fetch an http(s) URL and return its body as plain text, truncated to 512KB.",
  params: WebFetchParams,
  write: false,
  category: "web_fetch",
  run: async (ctx, rawArgs) => {
    const parsed = parseArgs(WebFetchParams, rawArgs);
    if (!parsed.ok) return parsed.result;
    if (ctx.signal.aborted) return failure("aborted");

    let url: URL;
    try {
      url = new URL(parsed.value.url);
    } catch {
      return failure("invalid_url");
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return failure("unsupported_scheme");
    }
    if (url.username !== "" || url.password !== "") {
      return failure("invalid_url");
    }

    const cap = parsed.value.maxBytes ?? DEFAULT_MAX_BYTES;
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, FETCH_TIMEOUT_MS);
    timer.unref();
    const onAbort = (): void => controller.abort();
    ctx.signal.addEventListener("abort", onAbort, { once: true });

    try {
      const response = await fetch(url, {
        redirect: "follow",
        signal: controller.signal,
        headers: {
          accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5",
          "user-agent": "BotCrew/0.1 (+tool)",
        },
      });

      const chunks: Uint8Array[] = [];
      let bytes = 0;
      let truncated = false;
      const reader = response.body?.getReader();
      if (reader !== undefined) {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value === undefined) continue;
          const remaining = cap - bytes;
          if (value.byteLength > remaining) {
            if (remaining > 0) {
              chunks.push(value.subarray(0, remaining));
              bytes += remaining;
            }
            truncated = true;
            await reader.cancel().catch(() => undefined);
            break;
          }
          chunks.push(value);
          bytes += value.byteLength;
        }
      }

      const raw = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
      const contentType = response.headers.get("content-type") ?? "";
      let text = raw.toString("utf8");
      if (
        contentType.toLowerCase().includes("html") ||
        /^\s*<(!doctype|html)/i.test(text)
      ) {
        text = htmlToText(text);
      }

      const finalUrl = response.url === "" ? url.toString() : response.url;
      let host = url.hostname;
      try {
        host = new URL(finalUrl).hostname;
      } catch {
        // Keep the requested host when the final URL is unusable.
      }

      return success(
        {
          status: response.status,
          host,
          text,
          bytes,
          truncated,
          contentType,
          url: finalUrl,
        },
        `HTTP ${response.status} from ${host}, ${bytes} bytes${truncated ? " (truncated)" : ""}`,
      );
    } catch {
      if (timedOut) return failure("timeout");
      if (ctx.signal.aborted) return failure("aborted");
      return failure("fetch_failed");
    } finally {
      clearTimeout(timer);
      ctx.signal.removeEventListener("abort", onAbort);
    }
  },
};
