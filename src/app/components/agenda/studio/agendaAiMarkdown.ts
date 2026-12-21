/**
 * Pure, zero-dependency, XSS-safe Markdown subset parser and TipTap HTML serializer
 * for untrusted Agenda Maker AI responses.
 *
 * Supported block syntax:
 * - Paragraphs (preserving single line breaks as <br>)
 * - Unordered lists (`- `, `* `, `• `)
 * - Ordered lists (`1. `, `2) `)
 *
 * Supported inline syntax:
 * - **bold** / __bold__
 * - *italic* / _italic_
 * - `inline code`
 * - [label](url) for strictly safe schemes (https:, http:, mailto:) only
 *
 * All raw HTML tags and unsafe link schemes (javascript:, data:, vbscript:, etc.)
 * are escaped or rejected as inert plain text.
 */

export type SafeAiInlineToken =
  | { type: "text"; text: string }
  | { type: "strong"; children: SafeAiInlineToken[] }
  | { type: "em"; children: SafeAiInlineToken[] }
  | { type: "code"; text: string }
  | { type: "link"; href: string; label: string }
  | { type: "br" };

export type SafeAiBlock =
  | { type: "paragraph"; lines: SafeAiInlineToken[][] }
  | { type: "bullet_list"; items: SafeAiInlineToken[][] }
  | { type: "ordered_list"; start: number; items: SafeAiInlineToken[][] };

const UNORDERED_RE = /^\s*[-*•]\s+(.*)$/;
const ORDERED_RE = /^\s*(\d+)[.)]\s+(.*)$/;
const SAFE_HREF_RE = /^(?:https?:\/\/|mailto:)/i;

export function isSafeAiLinkHref(rawHref: string): string | null {
  const trimmed = rawHref.trim();
  if (!trimmed || !SAFE_HREF_RE.test(trimmed)) return null;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:" || parsed.protocol === "mailto:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeAttr(value: string): string {
  return escapeHtml(value);
}

/**
 * Tokenizes inline Markdown safely without interpreting raw HTML.
 */
export function parseSafeAiInline(input: string, depth = 0): SafeAiInlineToken[] {
  if (!input) return [];
  if (depth > 4) return [{ type: "text", text: input }];

  const tokens: SafeAiInlineToken[] = [];
  let cursor = 0;

  const pushText = (chunk: string) => {
    if (!chunk) return;
    const prev = tokens[tokens.length - 1];
    if (prev && prev.type === "text") {
      prev.text += chunk;
    } else {
      tokens.push({ type: "text", text: chunk });
    }
  };

  while (cursor < input.length) {
    // Inline code: `...`
    if (input[cursor] === "`") {
      const end = input.indexOf("`", cursor + 1);
      if (end > cursor + 1) {
        tokens.push({ type: "code", text: input.slice(cursor + 1, end) });
        cursor = end + 1;
        continue;
      }
    }

    // Markdown link: [label](href)
    if (input[cursor] === "[") {
      const closeBracket = input.indexOf("]", cursor + 1);
      if (closeBracket > cursor + 1 && input[closeBracket + 1] === "(") {
        const closeParen = input.indexOf(")", closeBracket + 2);
        if (closeParen > closeBracket + 2) {
          const label = input.slice(cursor + 1, closeBracket);
          const rawHref = input.slice(closeBracket + 2, closeParen);
          const safeHref = isSafeAiLinkHref(rawHref);
          if (safeHref) {
            tokens.push({ type: "link", href: safeHref, label });
          } else {
            // Keep label inert as plain text — never emit javascript:/data: href
            pushText(label);
          }
          cursor = closeParen + 1;
          continue;
        }
      }
    }

    // Bold: **...** or __...__
    if (
      (input[cursor] === "*" && input[cursor + 1] === "*") ||
      (input[cursor] === "_" && input[cursor + 1] === "_")
    ) {
      const delim = input.slice(cursor, cursor + 2);
      const end = input.indexOf(delim, cursor + 2);
      if (end > cursor + 2) {
        const inner = input.slice(cursor + 2, end);
        tokens.push({ type: "strong", children: parseSafeAiInline(inner, depth + 1) });
        cursor = end + 2;
        continue;
      }
    }

    // Italic: *...* (avoid matching standalone bullet or spaced asterisk)
    if (input[cursor] === "*" && input[cursor + 1] !== "*" && input[cursor + 1] !== " ") {
      const end = input.indexOf("*", cursor + 1);
      if (end > cursor + 1 && input[end - 1] !== " ") {
        const inner = input.slice(cursor + 1, end);
        tokens.push({ type: "em", children: parseSafeAiInline(inner, depth + 1) });
        cursor = end + 1;
        continue;
      }
    }

    pushText(input[cursor]);
    cursor += 1;
  }

  return tokens;
}

/**
 * Parses AI text into safe semantic blocks (paragraphs, unordered lists, ordered lists).
 */
export function parseSafeAiMarkdownBlocks(rawText: string): SafeAiBlock[] {
  if (!rawText || typeof rawText !== "string") return [];
  const normalized = rawText.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  const blocks: SafeAiBlock[] = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }

    const bulletMatch = line.match(UNORDERED_RE);
    if (bulletMatch) {
      const items: SafeAiInlineToken[][] = [];
      while (i < lines.length) {
        const bm = lines[i].match(UNORDERED_RE);
        if (!bm) break;
        items.push(parseSafeAiInline(bm[1].trim()));
        i += 1;
      }
      blocks.push({ type: "bullet_list", items });
      continue;
    }

    const orderedMatch = line.match(ORDERED_RE);
    if (orderedMatch) {
      const start = Math.max(1, Number.parseInt(orderedMatch[1], 10) || 1);
      const items: SafeAiInlineToken[][] = [];
      while (i < lines.length) {
        const om = lines[i].match(ORDERED_RE);
        if (!om) break;
        items.push(parseSafeAiInline(om[2].trim()));
        i += 1;
      }
      blocks.push({ type: "ordered_list", start, items });
      continue;
    }

    const paraLines: SafeAiInlineToken[][] = [];
    while (i < lines.length) {
      const cur = lines[i];
      if (!cur.trim() || UNORDERED_RE.test(cur) || ORDERED_RE.test(cur)) break;
      paraLines.push(parseSafeAiInline(cur.trimEnd()));
      i += 1;
    }
    if (paraLines.length > 0) {
      blocks.push({ type: "paragraph", lines: paraLines });
    }
  }

  return blocks;
}

function serializeInlineToHtml(tokens: readonly SafeAiInlineToken[]): string {
  return tokens
    .map((tok) => {
      switch (tok.type) {
        case "text":
          return escapeHtml(tok.text);
        case "strong":
          return `<strong>${serializeInlineToHtml(tok.children)}</strong>`;
        case "em":
          return `<em>${serializeInlineToHtml(tok.children)}</em>`;
        case "code":
          return `<code>${escapeHtml(tok.text)}</code>`;
        case "link":
          return `<a href="${escapeAttr(tok.href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(tok.label)}</a>`;
        case "br":
          return "<br>";
      }
    })
    .join("");
}

/**
 * Converts untrusted AI Markdown output into safe semantic HTML matching TipTap StarterKit
 * (`<p>`, `<ul><li>`, `<ol><li>`, `<strong>`, `<em>`, `<code>`, safe `<a>`).
 * Falls back cleanly to escaped paragraphs if no blocks are parsed.
 */
export function aiMarkdownToSafeHtml(rawText: string): string {
  if (!rawText || typeof rawText !== "string") return "";
  const blocks = parseSafeAiMarkdownBlocks(rawText);
  if (blocks.length === 0) {
    const trimmed = rawText.trim();
    return trimmed ? `<p>${escapeHtml(trimmed)}</p>` : "";
  }
  return blocks
    .map((block) => {
      if (block.type === "paragraph") {
        return `<p>${block.lines.map((l) => serializeInlineToHtml(l)).join("<br>")}</p>`;
      }
      if (block.type === "bullet_list") {
        return `<ul>${block.items.map((item) => `<li><p>${serializeInlineToHtml(item)}</p></li>`).join("")}</ul>`;
      }
      const startAttr = block.start !== 1 ? ` start="${block.start}"` : "";
      return `<ol${startAttr}>${block.items.map((item) => `<li><p>${serializeInlineToHtml(item)}</p></li>`).join("")}</ol>`;
    })
    .join("");
}

/**
 * Returns true if the prompt likely asks for live web/current-date/market facts
 * that cannot be retrieved because convay-agenda-ai has no web search enabled.
 */
export function isLiveWebOrCurrentFactsQuestion(prompt: string): boolean {
  const clean = (prompt ?? "").trim();
  if (!clean) return false;
  return /\b(latest|current|today|right now|this week|breaking news|stock price|exchange rate|fx rate|live price|search the web|browse|google|internet|real[- ]?time)\b|আজকের|সর্বশেষ|বর্তমান বাজার|এক্সচেঞ্জ রেট|ওয়েব সার্চ/i.test(
    clean,
  );
}
