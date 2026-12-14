/**
 * A deliberately small Markdown renderer for artifact previews.
 *
 * It escapes the whole document first and only then adds a known set of tags, so a model-written
 * "brief" cannot inject HTML into the app. That is the whole reason not to pull in a renderer
 * with an allow-list we would have to keep auditing.
 */

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeHref(raw: string): string | null {
  const href = raw.trim();
  if (/^https?:\/\//i.test(href) || href.startsWith("/")) return href;
  return null;
}

function inline(value: string): string {
  let text = value;
  text = text.replace(/`([^`]+)`/g, "<code>$1</code>");
  text = text.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/(^|[\s(])\*([^*\n]+)\*(?=$|[\s).,])/g, "$1<em>$2</em>");
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_whole, label: string, href: string) => {
    const safe = safeHref(href);
    if (safe === null) return label;
    return `<a href="${safe}" target="_blank" rel="noreferrer noopener">${label}</a>`;
  });
  return text;
}

export function renderMarkdown(source: string): string {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let inCode = false;
  let list: "ul" | "ol" | null = null;
  let paragraph: string[] = [];

  const closeParagraph = (): void => {
    if (paragraph.length > 0) {
      out.push(`<p>${paragraph.map(inline).join("<br>")}</p>`);
      paragraph = [];
    }
  };
  const closeList = (): void => {
    if (list !== null) {
      out.push(`</${list}>`);
      list = null;
    }
  };
  const openList = (kind: "ul" | "ol"): void => {
    if (list === kind) return;
    closeList();
    list = kind;
    out.push(`<${kind}>`);
  };

  for (const line of lines) {
    const fence = /^```/.test(line);
    if (fence) {
      closeParagraph();
      closeList();
      if (inCode) {
        out.push("</code></pre>");
        inCode = false;
      } else {
        out.push("<pre><code>");
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      out.push(escapeHtml(line));
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading !== null) {
      closeParagraph();
      closeList();
      const level = heading[1]!.length;
      out.push(`<h${level}>${inline(escapeHtml(heading[2]!))}</h${level}>`);
      continue;
    }

    const unordered = /^\s*[-*+]\s+(.*)$/.exec(line);
    if (unordered !== null) {
      closeParagraph();
      openList("ul");
      out.push(`<li>${inline(escapeHtml(unordered[1]!))}</li>`);
      continue;
    }
    const ordered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (ordered !== null) {
      closeParagraph();
      openList("ol");
      out.push(`<li>${inline(escapeHtml(ordered[1]!))}</li>`);
      continue;
    }

    const quote = /^>\s?(.*)$/.exec(line);
    if (quote !== null) {
      closeParagraph();
      closeList();
      out.push(`<blockquote>${inline(escapeHtml(quote[1]!))}</blockquote>`);
      continue;
    }

    if (line.trim() === "") {
      closeParagraph();
      closeList();
      continue;
    }

    closeList();
    paragraph.push(line);
  }

  closeParagraph();
  closeList();
  if (inCode) out.push("</code></pre>");
  return out.join("\n");
}
