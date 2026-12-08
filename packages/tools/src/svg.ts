import { z } from "zod";
import type { ToolSpec } from "./types.ts";
import { failure, parseArgs, success } from "./types.ts";
import { resolveWorkspacePath } from "./fs.ts";
import { writeTextFile } from "./write.ts";

const WIDTH = 800;
const HEIGHT = 450;

/**
 * FNV-1a over the title. Colors and decoration derive from it, so the same
 * title always renders the same picture — no models, no network, no clock.
 */
function hash32(input: string): number {
  let hash = 0x811c9dc5;
  for (const ch of input) {
    hash ^= ch.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function escapeXml(input: string): string {
  const entities: Readonly<Record<string, string>> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&apos;",
  };
  return input.replace(/[&<>"']/g, (ch) => entities[ch] ?? ch);
}

/** Crude advance width: CJK/fullwidth count as one em, ASCII as roughly half. */
function charUnits(ch: string): number {
  const code = ch.codePointAt(0) ?? 32;
  return code <= 0x7e ? 0.55 : 1;
}

function wrapText(
  input: string,
  maxUnits: number,
  maxLines: number,
): string[] {
  const text = input.replace(/\s+/g, " ").trim();
  if (text === "") return [];
  const chars = [...text];
  const lines: string[] = [];
  let current = "";
  let width = 0;
  let index = 0;

  while (index < chars.length) {
    const ch = chars[index] ?? "";
    const units = charUnits(ch);
    if (width + units > maxUnits && current !== "") {
      lines.push(current.replace(/\s+$/, ""));
      current = "";
      width = 0;
      if (lines.length >= maxLines) {
        if (chars.slice(index).join("").trim() !== "") {
          const last = lines.length - 1;
          lines[last] = `${lines[last] ?? ""}…`;
        }
        return lines;
      }
      // Re-evaluate the same character on the fresh line.
      continue;
    }
    current += ch;
    width += units;
    index += 1;
  }
  if (current !== "") lines.push(current.replace(/\s+$/, ""));
  return lines.slice(0, maxLines);
}

function hsl(hue: number, saturation: number, lightness: number): string {
  return `hsl(${Math.round(hue)}, ${saturation}%, ${lightness}%)`;
}

/** Pure renderer, exported so determinism is testable without touching disk. */
export function renderIllustration(
  title: string,
  bullets: readonly string[],
): string {
  const items = bullets.slice(0, 6);
  const hash = hash32(title);
  const hue = hash % 360;
  const hue2 = (hue + 40 + ((hash >>> 7) % 60)) % 360;
  const accentHue = (hue + 180) % 360;

  const titleFont = 38;
  const titleLines = wrapText(
    title,
    Math.floor((WIDTH - 112) / titleFont),
    2,
  );

  const bulletFont = items.length >= 5 ? 15 : 17;
  const lineHeight = bulletFont + 5;
  const bulletStartY = 176;
  const perBullet = Math.max(
    1,
    Math.min(
      3,
      Math.floor(240 / (lineHeight * Math.max(1, items.length))),
    ),
  );
  const bulletUnits = Math.floor((WIDTH - 126) / bulletFont);

  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}" role="img" aria-label="${escapeXml(title)}">`,
  );
  parts.push(`<title>${escapeXml(title)}</title>`);
  parts.push(
    `<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">` +
      `<stop offset="0" stop-color="${hsl(hue, 45, 12)}"/>` +
      `<stop offset="1" stop-color="${hsl(hue2, 50, 20)}"/>` +
      `</linearGradient></defs>`,
  );
  parts.push(
    `<rect x="0" y="0" width="${WIDTH}" height="${HEIGHT}" fill="url(#bg)"/>`,
  );

  // Decoration positions come from hash bits, so they change with the title but
  // never between two runs of the same call.
  const circles = [
    {
      cx: 500 + (hash % 240),
      cy: 80 + ((hash >>> 8) % 260),
      r: 70 + ((hash >>> 16) % 110),
      opacity: 0.14,
    },
    {
      cx: 360 + ((hash >>> 5) % 320),
      cy: 200 + ((hash >>> 12) % 180),
      r: 40 + ((hash >>> 20) % 70),
      opacity: 0.1,
    },
    {
      cx: 620 + ((hash >>> 3) % 120),
      cy: 40 + ((hash >>> 10) % 380),
      r: 24 + ((hash >>> 18) % 48),
      opacity: 0.18,
    },
  ];
  for (const circle of circles) {
    parts.push(
      `<circle cx="${circle.cx}" cy="${circle.cy}" r="${circle.r}" fill="${hsl(accentHue, 75, 60)}" opacity="${circle.opacity}"/>`,
    );
  }
  parts.push(
    `<rect x="0" y="0" width="10" height="${HEIGHT}" fill="${hsl(accentHue, 85, 62)}"/>`,
  );

  titleLines.forEach((line, index) => {
    const y = 96 + index * 46;
    parts.push(
      `<text x="56" y="${y}" font-family="'Segoe UI', 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif" font-size="${titleFont}" font-weight="700" fill="#f7f9ff">${escapeXml(line)}</text>`,
    );
  });

  let y = bulletStartY;
  for (const item of items) {
    const lines = wrapText(item, bulletUnits, perBullet);
    parts.push(
      `<circle cx="66" cy="${y - 5}" r="4" fill="${hsl(accentHue, 85, 68)}"/>`,
    );
    for (const line of lines) {
      parts.push(
        `<text x="84" y="${y}" font-family="'Segoe UI', 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif" font-size="${bulletFont}" fill="#dbe3f0">${escapeXml(line)}</text>`,
      );
      y += lineHeight;
    }
    y += 4;
  }

  parts.push(`</svg>`);
  return `${parts.join("\n")}\n`;
}

const IllustrationParams = z.strictObject({
  path: z.string().min(1).max(1024),
  title: z.string().min(1).max(120),
  bullets: z.array(z.string().min(1).max(300)).max(6).default([]),
});

export const generateIllustrationTool: ToolSpec = {
  name: "generate_illustration",
  description:
    "Render a deterministic 800x450 SVG illustration from a title and up to six bullets.",
  params: IllustrationParams,
  write: true,
  category: "file_write",
  run: async (ctx, rawArgs) => {
    const parsed = parseArgs(IllustrationParams, rawArgs);
    if (!parsed.ok) return parsed.result;
    if (ctx.signal.aborted) return failure("aborted");

    const resolved = await resolveWorkspacePath(ctx.workspace, parsed.value.path);
    if (!resolved.ok) return failure(resolved.reason);

    const svg = renderIllustration(parsed.value.title, parsed.value.bullets);
    try {
      const written = await writeTextFile(resolved.abs, svg);
      return success(
        {
          resolvedPath: resolved.abs,
          bytes: written.bytes,
          width: WIDTH,
          height: HEIGHT,
        },
        `Wrote a ${WIDTH}x${HEIGHT} SVG (${written.bytes} bytes)`,
      );
    } catch {
      return failure("write_failed");
    }
  },
};
