import { promises as fs } from "node:fs";
import type { SkillContent, SkillInfo } from "@botcrew/protocol";

export function createSkillReader(skillDir: string) {
  async function listSkills(): Promise<SkillInfo[]> {
    try {
      const entries = await fs.readdir(skillDir, { withFileTypes: true });
      const out: SkillInfo[] = [];
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
        const name = entry.name.slice(0, -3);
        if (!/^[a-z0-9-]{1,40}$/.test(name)) continue;
        const abs = `${skillDir}/${entry.name}`;
        try {
          const [buffer, stat] = await Promise.all([fs.readFile(abs), fs.stat(abs)]);
          const text = buffer.toString("utf8");
          out.push({
            name,
            title: skillTitle(text, name),
            bytes: buffer.byteLength,
            updatedAt: Math.round(stat.mtimeMs),
          });
        } catch {
          // A file that disappears between readdir and read is not worth failing the list.
        }
      }
      return out.sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return [];
    }
  }

  function skillTitle(text: string, fallback: string): string {
    const line = text
      .replace(/^\uFEFF/, "")
      .split(/\r?\n/)
      .find((candidate) => candidate.startsWith("# "));
    return line === undefined ? fallback : line.slice(2).trim().slice(0, 120);
  }

  async function readSkill(name: string): Promise<SkillContent> {
    if (!/^[a-z0-9-]{1,40}$/.test(name)) throw new Error("skill.not_found");
    const abs = `${skillDir}/${name}.md`;
    try {
      const buffer = await fs.readFile(abs);
      const truncated = buffer.byteLength > 64 * 1024;
      const raw = truncated
        ? `${buffer.subarray(0, 64 * 1024).toString("utf8")}\n\n… [truncated] …`
        : buffer.toString("utf8");
      const text = raw.replace(/^\uFEFF/, "");
      return {
        name,
        title: skillTitle(text, name),
        text,
        bytes: buffer.byteLength,
        truncated,
      };
    } catch {
      throw new Error("skill.not_found");
    }
  }

  return { listSkills, readSkill };
}
