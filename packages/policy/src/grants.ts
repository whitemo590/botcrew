import type { GrantScope } from "@botcrew/protocol";

/**
 * Path containment done properly: compare path segments, never string prefixes.
 * `C:\ws-evil` must not be considered inside `C:\ws`.
 */
export function isInside(parent: string, child: string): boolean {
  const a = normalize(parent);
  const b = normalize(child);
  if (a === b) return true;
  const withSep = a.endsWith("/") ? a : `${a}/`;
  return b.startsWith(withSep);
}

function normalize(p: string): string {
  let s = p.replace(/\\/g, "/");
  // Windows paths are case-insensitive; POSIX ones are not. The demo runs on Windows first.
  if (/^[a-zA-Z]:\//.test(s)) s = s.toLowerCase();
  while (s.length > 1 && s.endsWith("/")) s = s.slice(0, -1);
  return s;
}

/** Site covers only dot-boundary subdomains: `a.example.com` is covered by `example.com`, `evilexample.com` is not. */
export function hostCovered(granted: string, target: string): boolean {
  const g = granted.toLowerCase();
  const t = target.toLowerCase();
  return t === g || t.endsWith(`.${g}`);
}

export function programName(argv0: string): string {
  const base = argv0.replace(/\\/g, "/").split("/").pop() ?? argv0;
  return base.replace(/\.exe$/i, "").toLowerCase();
}

export interface ScopeFacts {
  resolvedPath?: string;
  host?: string;
  argv0?: string;
  cwd?: string;
  serverId?: string;
  write?: boolean;
}

/** Does an existing grant cover this request? Answered per scope kind — no generic "allow" flag. */
export function scopeCovers(
  scope: GrantScope,
  category: string,
  facts: ScopeFacts,
  allowedPrograms: string[],
): boolean {
  switch (scope.kind) {
    case "folder":
      return facts.resolvedPath !== undefined && isInside(scope.path, facts.resolvedPath);
    case "workplace":
      return facts.resolvedPath !== undefined && isInside(scope.root, facts.resolvedPath);
    case "programs": {
      if (category !== "command") return false;
      const prog = facts.argv0 ? programName(facts.argv0) : "";
      const listed = scope.programs.some((p) => programName(p) === prog);
      if (!listed) return false;
      return facts.cwd !== undefined && isInside(scope.root, facts.cwd);
    }
    case "domain":
      return facts.host !== undefined && hostCovered(scope.host, facts.host);
    case "mcp_server":
      if (facts.serverId !== scope.serverId) return false;
      // A read-only grant can never authorise a write tool.
      return facts.write ? scope.write : true;
    case "category":
      return category === scope.category;
    default:
      return false;
  }
}

export function makeFolderScope(path: string): GrantScope {
  return { kind: "folder", path };
}

export function makeDomainScope(host: string): GrantScope {
  return { kind: "domain", host: host.toLowerCase() };
}

export function makeProgramScope(root: string, programs: string[]): GrantScope {
  return { kind: "programs", root, programs };
}

export function makeMcpScope(serverId: string, write: boolean): GrantScope {
  return { kind: "mcp_server", serverId, write };
}

/** Only used to keep the compiler honest about unused allowlisted programs in facts. */
export function isProgramAllowlisted(program: string, allowedPrograms: string[]): boolean {
  return allowedPrograms.some((p) => programName(p) === program);
}
