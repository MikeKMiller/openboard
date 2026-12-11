// Notes are Markdown. This renders the same set the desktop apps format: headings, lists, `- [ ]`
// checklists, quotes, fenced and inline code, rules, bold, italic, strikethrough, and links.
// Everything is escaped first, so a note can't add its own HTML; links keep to http, https, and mailto.

function escape(text) {
  return text.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
}

function inline(text) {
  const codes = [];
  let html = escape(text).replace(/`([^`]+)`/g, (_, code) => {
    codes.push(`<code>${code}</code>`);
    return `\u0000${codes.length - 1}\u0000`;
  });
  html = html
    .replace(/\[([^\]]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/(^|[\s(])((?:https?:\/\/)[^\s<]+[^\s<.,;:!?)])/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>')
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/__([^_]+)__/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>")
    .replace(/(^|[^\w_])_([^_\s][^_]*)_(?!\w)/g, "$1<em>$2</em>")
    .replace(/~~([^~]+)~~/g, "<del>$1</del>");
  return html.replace(/\u0000(\d+)\u0000/g, (_, index) => codes[Number(index)]);
}

/** HTML for `source`. Checklist boxes carry `data-line`, the line they toggle. */
export function renderMarkdown(source) {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let list = null; // "ul" or "ol"
  let paragraph = [];
  let quote = [];

  const flushParagraph = () => {
    if (paragraph.length) out.push(`<p>${paragraph.map(inline).join("<br>")}</p>`);
    paragraph = [];
  };
  const flushQuote = () => {
    if (quote.length) out.push(`<blockquote>${quote.map(inline).join("<br>")}</blockquote>`);
    quote = [];
  };
  const closeList = () => {
    if (list) out.push(`</${list}>`);
    list = null;
  };
  const flush = () => {
    flushParagraph();
    flushQuote();
    closeList();
  };

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const fence = line.match(/^\s*```\s*([\w+-]*)\s*$/);
    if (fence) {
      flush();
      const code = [];
      index++;
      while (index < lines.length && !/^\s*```\s*$/.test(lines[index])) code.push(lines[index++]);
      const language = fence[1] ? ` data-language="${escape(fence[1])}"` : "";
      out.push(`<pre${language}><code>${escape(code.join("\n"))}</code></pre>`);
      continue;
    }
    if (/^\s*$/.test(line)) {
      flush();
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      flush();
      const level = Math.min(heading[1].length, 3);
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush();
      out.push("<hr>");
      continue;
    }
    const quoted = line.match(/^\s*>\s?(.*)$/);
    if (quoted) {
      flushParagraph();
      closeList();
      quote.push(quoted[1]);
      continue;
    }
    const task = line.match(/^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/);
    const bullet = line.match(/^\s*[-*+]\s+(.*)$/);
    const numbered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (task || bullet || numbered) {
      flushParagraph();
      flushQuote();
      const kind = numbered ? "ol" : "ul";
      if (list !== kind) {
        closeList();
        list = kind;
        out.push(`<${kind}>`);
      }
      if (task) {
        const done = task[1] !== " ";
        out.push(
          `<li class="task${done ? " done" : ""}"><input type="checkbox" data-line="${index}"${done ? " checked" : ""}><span>${inline(task[2])}</span></li>`,
        );
      } else {
        out.push(`<li>${inline((bullet ?? numbered)[1])}</li>`);
      }
      continue;
    }
    flushQuote();
    closeList();
    paragraph.push(line);
  }
  flush();
  return out.join("");
}

/** `source` with the checklist box on `line` ticked or cleared. */
export function toggleChecklist(source, line) {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const match = lines[line]?.match(/^(\s*[-*+]\s+\[)([ xX])(\].*)$/);
  if (!match) return source;
  lines[line] = `${match[1]}${match[2] === " " ? "x" : " "}${match[3]}`;
  return lines.join("\n");
}
