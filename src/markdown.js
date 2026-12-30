/**
 * Between Markdown, which Automatio writes, and Atlassian Document Format,
 * which Jira shows. Everything becomes text nodes and the few marks below, and
 * a link only when it is https or http.
 */
const text = (value, marks) => ({ type: 'text', text: value, ...(marks?.length && { marks }) });
const paragraph = (content) => ({ type: 'paragraph', content });

const INLINE =
  /`([^`\n]+)`|!?\[([^\]\n]*)\]\((https?:\/\/[^\s)]+)[^)\n]*\)|\*\*(.+?)\*\*|(?<![\w*])\*([^*\s](?:[^*\n]*[^*\s])?)\*(?![\w*])|(https?:\/\/[^\s<>)\]]*[^\s<>)\].,;:!?])/;

function inline(source, marks = []) {
  const nodes = [];
  let rest = source;
  while (rest) {
    const found = INLINE.exec(rest);
    if (!found) break;
    if (found.index) nodes.push(text(rest.slice(0, found.index), marks));
    const [whole, code, label, address, bold, italic, bare] = found;
    const linked = marks.some(({ type }) => type === 'link');
    if (code) nodes.push(text(code, [...marks.filter(({ type }) => type === 'link'), { type: 'code' }]));
    else if (address || bare) {
      const href = address ?? bare;
      nodes.push(text(label || href, linked ? marks : [...marks, { type: 'link', attrs: { href } }]));
    } else if (bold) nodes.push(...inline(bold, marks.some(({ type }) => type === 'strong') ? marks : [...marks, { type: 'strong' }]));
    else nodes.push(...inline(italic, marks.some(({ type }) => type === 'em') ? marks : [...marks, { type: 'em' }]));
    rest = rest.slice(found.index + whole.length);
  }
  if (rest) nodes.push(text(rest, marks));
  return nodes;
}

const ITEM = /^(\s*)(?:([-*+])|(\d{1,9})[.)])\s+(.*)$/;
const cells = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim());
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const isTable = (lines, at) => /\|/.test(lines[at]) && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[at + 1] ?? '');

function list(lines, from) {
  const [, indent, bullet, number] = ITEM.exec(lines[from]);
  const node = bullet
    ? { type: 'bulletList', content: [] }
    : { type: 'orderedList', attrs: { order: Number(number) }, content: [] };
  let at = from;
  while (at < lines.length) {
    const found = ITEM.exec(lines[at]);
    if (!found || found[1].length < indent.length) break;
    if (found[1].length > indent.length) {
      const inner = list(lines, at);
      node.content.at(-1).content.push(inner.node);
      at = inner.next;
      continue;
    }
    if (Boolean(found[2]) !== Boolean(bullet)) break;
    node.content.push({ type: 'listItem', content: [paragraph(inline(found[4]))] });
    at += 1;
  }
  return { node, next: at };
}

function table(lines, from) {
  const width = cells(lines[from]).length;
  const row = (line, type) => ({
    type: 'tableRow',
    content: Array.from({ length: width }, (_, column) => ({ type, content: [paragraph(inline(cells(line)[column] ?? ''))] })),
  });
  const content = [row(lines[from], 'tableHeader')];
  let at = from + 2;
  while (at < lines.length && lines[at].includes('|')) content.push(row(lines[at++], 'tableCell'));
  return { node: { type: 'table', content }, next: at };
}

export function toAdf(markdown) {
  const lines = String(markdown).replace(/\r\n?/g, '\n').split('\n');
  const content = [];
  let at = 0;
  const starts = (index) =>
    !lines[index].trim() || /^\s*(```|#{1,6}\s)/.test(lines[index]) || ITEM.test(lines[index]) || RULE.test(lines[index]) || isTable(lines, index);
  while (at < lines.length) {
    const line = lines[at];
    const heading = /^\s*(#{1,6})\s+(.*?)\s*#*$/.exec(line);
    if (!line.trim()) at += 1;
    else if (/^\s*```/.test(line)) {
      let end = at + 1;
      while (end < lines.length && !/^\s*```/.test(lines[end])) end += 1;
      const code = lines.slice(at + 1, end).join('\n');
      content.push({ type: 'codeBlock', content: code ? [text(code)] : [] });
      at = end + 1;
    } else if (heading) {
      content.push({ type: 'heading', attrs: { level: heading[1].length }, content: inline(heading[2]) });
      at += 1;
    } else if (RULE.test(line)) {
      content.push({ type: 'rule' });
      at += 1;
    } else if (ITEM.test(line) || isTable(lines, at)) {
      const { node, next } = ITEM.test(line) ? list(lines, at) : table(lines, at);
      content.push(node);
      at = next;
    } else {
      const from = at;
      do at += 1;
      while (at < lines.length && !starts(at));
      const nodes = [];
      for (const part of lines.slice(from, at)) {
        if (nodes.length) nodes.push({ type: 'hardBreak' });
        nodes.push(...inline(part.trim()));
      }
      content.push(paragraph(nodes));
    }
  }
  return { version: 1, type: 'doc', content: content.length ? content : [paragraph([])] };
}

const BLOCKS = new Set(['paragraph', 'heading', 'codeBlock', 'blockquote', 'listItem', 'tableRow', 'panel', 'rule', 'taskItem']);

/** The words of a Jira description. */
export function toText(node) {
  if (!node) return '';
  const words = (part) => {
    if (part.type === 'text') {
      const href = part.marks?.find(({ type }) => type === 'link')?.attrs?.href;
      return href && href !== part.text ? `${part.text} (${href})` : part.text;
    }
    if (part.type === 'hardBreak') return '\n';
    if (part.type === 'inlineCard' || part.type === 'blockCard') return part.attrs?.url ?? '';
    if (part.type === 'mention' || part.type === 'emoji') return part.attrs?.text ?? '';
    const inner = (part.content ?? []).map(words).join('');
    if (part.type === 'listItem') return `- ${inner.trimEnd()}\n`;
    if (part.type === 'tableCell' || part.type === 'tableHeader') return `${inner.trim()} | `;
    return BLOCKS.has(part.type) ? `${inner}\n` : inner;
  };
  return words(node).replace(/\n{3,}/g, '\n\n').trim();
}
