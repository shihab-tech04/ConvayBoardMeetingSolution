// Shared browser-compatible fingerprint; CI checks exact parity with agendaComposerStore.ts.
const BLOCK_BOUNDARY_TAGS = new Set([
  "p",
  "div",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "blockquote",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "pre",
  "hr",
]);

const VOID_TAGS = new Set(["br", "hr", "img", "input", "meta", "link", "col", "area", "base", "embed", "param", "source", "track", "wbr"]);

function canonicalizeTagToken(rawTag: string): { tagName: string; isClosing: boolean; rendered: string } {
  const trimmed = rawTag.trim();
  const isClosing = /^<\s*\//.test(trimmed);
  if (isClosing) {
    const match = /^<\s*\/\s*([a-zA-Z0-9:-]+)/.exec(trimmed);
    const name = (match?.[1] ?? "").toLowerCase();
    return { tagName: name, isClosing: true, rendered: `</${name}>` };
  }
  const match = /^<\s*([a-zA-Z0-9:-]+)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)\s*>$/.exec(trimmed);
  const name = (match?.[1] ?? "").toLowerCase();
  const attrBody = (match?.[2] ?? "").trim();
  if (!attrBody) {
    return { tagName: name, isClosing: false, rendered: `<${name}>` };
  }
  const attrs: Array<[string, string]> = [];
  const attrRe = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let attrMatch: RegExpExecArray | null;
  while ((attrMatch = attrRe.exec(attrBody)) !== null) {
    const attrName = attrMatch[1].toLowerCase();
    const attrVal = attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? "";
    const hasExplicitVal = attrMatch[2] !== undefined || attrMatch[3] !== undefined || attrMatch[4] !== undefined;
    attrs.push([attrName, hasExplicitVal ? attrVal : ""]);
  }
  attrs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const serializedAttrs = attrs
    .map(([k, v]) => (v !== "" ? `${k}="${v.replace(/"/g, "&quot;")}"` : k))
    .join(" ");
  const selfClosing = VOID_TAGS.has(name) ? "" : "";
  return {
    tagName: name,
    isClosing: false,
    rendered: serializedAttrs ? `<${name} ${serializedAttrs}${selfClosing}>` : `<${name}>`,
  };
}

export function canonicalizeStructuredHtml(rawHtml: string): string {
  const input = (rawHtml ?? "").replace(/\r\n?/g, "\n").trim();
  if (!input) return "";

  const tokens: Array<{ type: "tag" | "text"; raw: string; tagName?: string; isClosing?: boolean }> = [];
  // R5-04: Quote-aware HTML tag tokenizer so '>' inside double- or single-quoted attributes is never split prematurely.
  const tagOrTextRe = /(<(?:[^>"']|"[^"]*"|'[^']*')+>|[^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = tagOrTextRe.exec(input)) !== null) {
    const part = m[1];
    if (part.startsWith("<") && part.endsWith(">")) {
      const parsed = canonicalizeTagToken(part);
      tokens.push({ type: "tag", raw: parsed.rendered, tagName: parsed.tagName, isClosing: parsed.isClosing });
    } else {
      tokens.push({ type: "text", raw: part });
    }
  }

  let preDepth = 0;
  let codeDepth = 0;
  const out: string[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok.type === "tag") {
      if (tok.tagName === "pre") {
        preDepth = tok.isClosing ? Math.max(0, preDepth - 1) : preDepth + 1;
      } else if (tok.tagName === "code") {
        codeDepth = tok.isClosing ? Math.max(0, codeDepth - 1) : codeDepth + 1;
      }
      out.push(tok.raw);
      continue;
    }

    // Preserve pre/code whitespace verbatim (newlines + spaces + NBSP).
    if (preDepth > 0 || codeDepth > 0) {
      out.push(tok.raw.replace(/\u00a0/g, "&nbsp;"));
      continue;
    }

    // Outside pre/code: decode NBSP explicitly to &nbsp; sentinel so it never collapses to space.
    const normalizedNbsp = tok.raw.replace(/\u00a0/g, "&nbsp;");

    // Check if this text node is formatting whitespace purely between block boundaries or at document edges.
    const prevTok = i > 0 ? tokens[i - 1] : null;
    const nextTok = i + 1 < tokens.length ? tokens[i + 1] : null;
    const touchesBlockPrev = !prevTok || (prevTok.type === "tag" && BLOCK_BOUNDARY_TAGS.has(prevTok.tagName ?? ""));
    const touchesBlockNext = !nextTok || (nextTok.type === "tag" && BLOCK_BOUNDARY_TAGS.has(nextTok.tagName ?? ""));

    if (/^[ \t\n\f]+$/.test(normalizedNbsp)) {
      if (touchesBlockPrev || touchesBlockNext) {
        // Pure indentation / formatting whitespace adjacent to a block tag boundary
        continue;
      }
      // Meaningful single space separating adjacent inline elements (e.g. <span>a</span> <span>b</span>)
      out.push(" ");
      continue;
    }

    // Preserve NBSP verbatim; collapse only ordinary ASCII whitespace runs [ \t\n\f]+ to a single space.
    let collapsed = normalizedNbsp.replace(/[ \t\n\f]+/g, " ");
    if (touchesBlockPrev) collapsed = collapsed.replace(/^ +/, "");
    if (touchesBlockNext) collapsed = collapsed.replace(/ +$/, "");
    out.push(collapsed);
  }

  const joined = out.join("").trim();
  if (!joined || joined === "<p></p>" || joined === "<p><br></p>") return "";
  return joined;
}

export function normalizeComparableHtml(html: string): string {
  return canonicalizeStructuredHtml(html);
}

/**
 * Compares meaningful sanitized HTML structure deterministically so tag-nesting, pre/code
 * indentation, NBSP, inline element separating spaces, and attribute values are NEVER masked,
 * while tolerating block indentation whitespace and attribute ordering normalized by SQL/TipTap.
 */
export function areCanonicalHtmlEquivalent(expectedHtml: string, actualHtml: string): boolean {
  return canonicalizeStructuredHtml(expectedHtml) === canonicalizeStructuredHtml(actualHtml);
}

export function computeContentDigest(html: string): string {
  const normalized = normalizeComparableHtml(html);
  let hash = 2166136261;
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${normalized.length}:${(hash >>> 0).toString(16)}`;
}

