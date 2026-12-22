/**
 * Small Markdown → HTML converter with no dependencies.
 *
 * Covers CommonMark basics plus the GitHub extras: tables, task lists, strikethrough, bare links,
 * footnotes, alerts (> [!NOTE]) and front matter. Not supported: math, diagrams, syntax colouring.
 *
 * Safety: everything is escaped by default. Raw HTML is rebuilt from the allowlists below, so
 * a tag or attribute that isn't listed can never reach the page. Links only keep safe schemes.
 */

/** Bump when output changes, so cached pages are rendered again. */
export const RENDER_VERSION = 1;

const MAX_DEPTH = 40;

const HTML_TAGS = new Set(
  ('a b blockquote br code dd del details div dl dt em h1 h2 h3 h4 h5 h6 hr i img ins kbd li mark ol p pre q s ' +
    'samp small span strong sub summary sup table tbody td tfoot th thead tr u ul var').split(' ')
);
const VOID_TAGS = new Set(['br', 'hr', 'img']);
const HTML_BLOCK_TAGS = new Set(
  'blockquote dd details div dl dt h1 h2 h3 h4 h5 h6 hr li ol p pre summary table tbody td tfoot th thead tr ul'.split(' ')
);
const SAFE_SCHEMES = new Set(['http', 'https', 'mailto', 'tel']);
const ALERTS = { NOTE: 'Note', TIP: 'Tip', IMPORTANT: 'Important', WARNING: 'Warning', CAUTION: 'Caution' };

const PUNCT = /[!-/:-@[-`{-~\u00a1-\u00bf\u2010-\u2027\u2030-\u205e\u3001-\u3003]/;
const ENTITY = /&(?:#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{1,31});/y;
const TAG = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s+[a-zA-Z_:@][\w:.@-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/y;

const FENCE = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})\s*([^\s`{]*)/;
const HEADING = /^ {0,3}(#{1,6})(?:\s+(.*?))?(?:\s+#+)?\s*$/;
const HR = /^ {0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/;
const LIST_ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])( +|$)/;
const QUOTE = /^ {0,3}> ?/;
const LINK_DEF = /^ {0,3}\[([^\]^][^\]]*)\]:\s*(?:<([^>]*)>|(\S+))(?:\s+(?:"([^"]*)"|'([^']*)'|\(([^)]*)\)))?\s*$/;
const FOOTNOTE_DEF = /^ {0,3}\[\^([^\]\s]+)\]:\s*(.*)$/;
const TABLE_RULE = /^ {0,3}\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** Returns a URL that is safe in href/src, or '' when its scheme isn't allowed. */
export function safeUrl(raw) {
  // Browsers ignore control characters and spaces inside a scheme, so drop them before checking.
  const url = String(raw).replace(/&amp;/g, '&').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  const scheme = /^([^/?#]*?):/.exec(url.replace(/\s/g, ''));
  if (scheme && !SAFE_SCHEMES.has(scheme[1].toLowerCase())) return '';
  return url.replace(/ /g, '%20');
}

/** @returns {{ html: string, title: string }} */
export function renderMarkdown(source) {
  let lines = String(source).replace(/^\ufeff/, '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008]/g, '\ufffd').split('\n');
  let title = '';

  // Front matter: dropped from the page, but its title is kept
  if (lines[0].trimEnd() === '---') {
    const end = lines.findIndex((l, i) => i > 0 && /^(---|\.\.\.)\s*$/.test(l));
    if (end > 0) {
      const t = lines.slice(1, end).map((l) => /^title:\s*(.+)$/.exec(l)).find(Boolean);
      if (t) title = t[1].trim().replace(/^(["'])(.*)\1$/, '$2');
      lines = lines.slice(end + 1);
    }
  }

  const ctx = { refs: new Map(), notes: new Map(), noteOrder: [], slugs: new Map(), open: [], heading: '' };
  collectDefinitions(lines, ctx);

  let html = blocks(lines, ctx, 0);
  html += closeOpenTags(ctx);
  html += footnotes(ctx);
  return { html, title: title || ctx.heading };
}

function collectDefinitions(lines, ctx) {
  let fence = null;
  for (const line of lines) {
    const f = /^\s*(?:>\s*)*(`{3,}|~{3,})/.exec(line);
    if (f) {
      if (!fence) fence = f[1];
      else if (f[1][0] === fence[0] && f[1].length >= fence.length) fence = null;
      continue;
    }
    if (fence || line.indexOf(']:') < 0) continue;
    const m = LINK_DEF.exec(line.trimStart());
    if (m) {
      const key = refKey(m[1]);
      if (!ctx.refs.has(key)) ctx.refs.set(key, { url: m[2] ?? m[3], title: m[4] ?? m[5] ?? m[6] ?? '' });
      continue;
    }
    const n = FOOTNOTE_DEF.exec(line.trimStart());
    if (n && !ctx.notes.has(n[1])) ctx.notes.set(n[1], { lines: [], number: 0 });
  }
}

const refKey = (s) => s.trim().replace(/\s+/g, ' ').toLowerCase();

/* ------------------------------------------------------------------ blocks */

const isBlank = (l) => !/\S/.test(l);

function expandTabs(line) {
  if (line.indexOf('\t') < 0) return line;
  let out = '';
  let i = 0;
  for (; i < line.length && (line[i] === ' ' || line[i] === '\t'); i++) {
    out += line[i] === '\t' ? ' '.repeat(4 - (out.length % 4)) : ' ';
  }
  return out + line.slice(i);
}

const indentOf = (l) => l.length - l.trimStart().length;

function htmlBlockTag(line) {
  const m = /^ {0,3}<\/?([a-zA-Z][a-zA-Z0-9]*)(?=[\s/>]|$)/.exec(line);
  return m && HTML_BLOCK_TAGS.has(m[1].toLowerCase());
}

/** Would this line end an open paragraph? */
function startsBlock(line) {
  if (HEADING.test(line) || FENCE.test(line) || HR.test(line) || QUOTE.test(line)) return true;
  if (/^ {0,3}<!--/.test(line) || htmlBlockTag(line)) return true;
  const li = LIST_ITEM.exec(line);
  // Only a list starting at 1 can interrupt a paragraph, and never an empty item
  return !!li && line.length > li[0].length && (!/\d/.test(li[2]) || parseInt(li[2], 10) === 1);
}

function blocks(lines, ctx, depth, state = {}) {
  if (depth > MAX_DEPTH) return `<p>${escapeHtml(lines.join('\n'))}</p>\n`;
  let out = '';
  let i = 0;
  let count = 0;
  let sawBlank = false;

  while (i < lines.length) {
    const line = (lines[i] = expandTabs(lines[i]));
    if (isBlank(line)) {
      sawBlank = true;
      i++;
      continue;
    }
    if (count > 0 && sawBlank) state.loose = true;
    sawBlank = false;
    count++;

    let m;

    // Indented code
    if (indentOf(line) >= 4) {
      const code = [];
      while (i < lines.length && (isBlank(lines[i]) || indentOf(expandTabs(lines[i])) >= 4)) {
        code.push(expandTabs(lines[i++]).slice(4));
      }
      while (code.length && isBlank(code[code.length - 1])) {
        code.pop();
        sawBlank = true;
      }
      out += `<pre><code>${escapeHtml(code.join('\n'))}\n</code></pre>\n`;
      continue;
    }

    // Fenced code
    if ((m = FENCE.exec(line))) {
      const [, mark, lang] = m;
      const indent = indentOf(line);
      const closing = new RegExp(`^ {0,3}\\${mark[0]}{${mark.length},}\\s*$`);
      const code = [];
      i++;
      while (i < lines.length && !closing.test(lines[i])) {
        const l = lines[i++];
        code.push(l.slice(Math.min(indent, indentOf(l))));
      }
      i++;
      const cls = lang ? ` class="language-${escapeHtml(lang)}"` : '';
      out += `<pre><code${cls}>${escapeHtml(code.join('\n'))}\n</code></pre>\n`;
      continue;
    }

    if ((m = HEADING.exec(line))) {
      out += heading(m[1].length, m[2] || '', ctx);
      i++;
      continue;
    }

    if (HR.test(line)) {
      out += '<hr>\n';
      i++;
      continue;
    }

    // Block quote, or a GitHub alert
    if (QUOTE.test(line)) {
      const inner = [];
      while (i < lines.length) {
        const l = expandTabs(lines[i]);
        if (QUOTE.test(l)) inner.push(l.replace(QUOTE, ''));
        else if (!isBlank(l) && inner.length && !isBlank(inner[inner.length - 1]) && !startsBlock(l)) inner.push(l);
        else break;
        i++;
      }
      const alert = /^\s*\[!([A-Za-z]+)\]\s*$/.exec(inner[0]);
      const kind = alert && alert[1].toUpperCase();
      if (kind && Object.hasOwn(ALERTS, kind)) {
        out += `<div class="md-alert md-alert-${kind.toLowerCase()}"><p class="md-alert-title">${ALERTS[kind]}</p>\n`;
        out += `${blocks(inner.slice(1), ctx, depth + 1)}</div>\n`;
      } else {
        out += `<blockquote>\n${blocks(inner, ctx, depth + 1)}</blockquote>\n`;
      }
      continue;
    }

    if (LIST_ITEM.test(line)) {
      const list = parseList(lines, i, ctx, depth);
      out += list.html;
      i = list.next;
      sawBlank = list.trailingBlank;
      continue;
    }

    // Comments are dropped
    if (/^ {0,3}<!--/.test(line)) {
      let j = i;
      while (j < lines.length && lines[j].indexOf('-->', j === i ? line.indexOf('<!--') + 4 : 0) < 0) j++;
      if (j < lines.length) {
        const rest = lines[j].slice(lines[j].indexOf('-->', j === i ? line.indexOf('<!--') + 4 : 0) + 3);
        i = j + 1;
        if (!isBlank(rest)) out += `<p>${inline(rest.trim(), ctx)}</p>\n`;
        continue;
      }
    }

    // Raw HTML block: runs to the next blank line
    if (htmlBlockTag(line)) {
      const raw = [];
      while (i < lines.length && !isBlank(lines[i])) raw.push(lines[i++]);
      out += `${sanitizeHtml(raw.join('\n'), ctx)}\n`;
      continue;
    }

    if (LINK_DEF.test(line)) {
      i++;
      continue;
    }

    if ((m = FOOTNOTE_DEF.exec(line))) {
      const body = [m[2]];
      i++;
      while (i < lines.length) {
        const l = expandTabs(lines[i]);
        if (isBlank(l)) {
          const next = lines.slice(i, i + 5).map(expandTabs).find((x) => !isBlank(x));
          if (!next || indentOf(next) < 2) break;
          body.push('');
        } else if (indentOf(l) >= 2) body.push(l.slice(Math.min(4, indentOf(l))));
        else if (!isBlank(body[body.length - 1]) && !startsBlock(l) && !FOOTNOTE_DEF.test(l)) body.push(l);
        else break;
        i++;
      }
      const note = ctx.notes.get(m[1]);
      if (note && !note.lines.length) note.lines = body;
      continue;
    }

    // Table
    if (line.indexOf('|') >= 0 && i + 1 < lines.length && TABLE_RULE.test(lines[i + 1])) {
      const head = splitRow(line);
      const rule = splitRow(lines[i + 1]);
      if (head.length === rule.length) {
        const align = rule.map((c) => (/^:-+:$/.test(c) ? 'center' : /^-+:$/.test(c) ? 'right' : /^:-+$/.test(c) ? 'left' : ''));
        const cell = (tag, text, k) => `<${tag}${align[k] ? ` class="md-${align[k]}"` : ''}>${inline(text, ctx)}</${tag}>`;
        out += `<div class="md-table"><table>\n<thead><tr>${head.map((c, k) => cell('th', c, k)).join('')}</tr></thead>\n<tbody>\n`;
        i += 2;
        while (i < lines.length && !isBlank(lines[i]) && !startsBlock(lines[i])) {
          const row = splitRow(lines[i++]);
          out += `<tr>${head.map((_, k) => cell('td', row[k] ?? '', k)).join('')}</tr>\n`;
        }
        out += '</tbody></table></div>\n';
        continue;
      }
    }

    // Paragraph, or a heading underlined with === or ---
    const text = [line.trimStart()];
    let level = 0;
    i++;
    while (i < lines.length) {
      const l = expandTabs(lines[i]);
      if (isBlank(l)) break;
      const underline = /^ {0,3}(=+|-+)\s*$/.exec(l);
      if (underline) {
        level = underline[1][0] === '=' ? 1 : 2;
        i++;
        break;
      }
      if (startsBlock(l)) break;
      if (l.indexOf('|') >= 0 && i + 1 < lines.length && lines[i + 1].indexOf('|') >= 0 && TABLE_RULE.test(lines[i + 1])) break;
      text.push(l.trimStart());
      i++;
    }
    const joined = text.join('\n').trimEnd();
    if (level) out += heading(level, joined, ctx);
    else if (state.tight) out += `\u0001${inline(joined, ctx)}\u0002\n`; // resolved in parseList
    else out += `<p>${inline(joined, ctx)}</p>\n`;
  }
  return out;
}

function heading(level, text, ctx) {
  const html = inline(text.trim(), ctx);
  const plain = html
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .trim();
  if (!ctx.heading) ctx.heading = plain;
  const base = plain.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-') || 'section';
  const seen = ctx.slugs.get(base) || 0;
  ctx.slugs.set(base, seen + 1);
  const id = escapeHtml(seen ? `${base}-${seen}` : base);
  return `<h${level} id="${id}">${html}</h${level}>\n`;
}

function splitRow(line) {
  let s = line.trim();
  if (s[0] === '|') s = s.slice(1);
  const cells = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && s[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (s[i] === '\\' && i + 1 < s.length) {
      cur += s[i] + s[++i];
    } else if (s[i] === '|') {
      cells.push(cur.trim());
      cur = '';
    } else cur += s[i];
  }
  if (cur.trim() || !cells.length) cells.push(cur.trim());
  return cells;
}

function parseList(lines, start, ctx, depth) {
  const first = LIST_ITEM.exec(lines[start]);
  const ordered = /\d/.test(first[2]);
  const kind = first[2].slice(-1);
  const items = [];
  let loose = false;
  let i = start;
  let blankBefore = false;

  while (i < lines.length) {
    const line = (lines[i] = expandTabs(lines[i]));
    const m = LIST_ITEM.exec(line);
    if (!m || m[2].slice(-1) !== kind || HR.test(line)) break;
    if (blankBefore && items.length) loose = true;

    // Text that starts more than 4 spaces after the marker is indented code
    const pad = m[3].length > 4 || line.length === m[0].length ? 1 : m[3].length;
    const width = m[1].length + m[2].length + pad;
    const body = [line.slice(width)];
    let fence = null;
    const trackFence = (l) => {
      const f = /^ *(`{3,}|~{3,})/.exec(l);
      if (!f) return;
      if (!fence) fence = f[1];
      else if (f[1][0] === fence[0] && f[1].length >= fence.length && !l.slice(f[0].length).trim()) fence = null;
    };
    trackFence(body[0]);
    i++;
    blankBefore = false;

    while (i < lines.length) {
      const l = expandTabs(lines[i]);
      if (isBlank(l)) {
        if (body.length === 1 && isBlank(body[0])) break; // an empty item can't hold later text
        body.push('');
        blankBefore = true;
      } else if (indentOf(l) >= width) {
        const inner = l.slice(width);
        trackFence(inner);
        body.push(inner);
        blankBefore = false;
      } else if (!blankBefore && !fence && !startsBlock(l) && !LIST_ITEM.test(l)) {
        body.push(l.trimStart());
      } else break;
      i++;
    }
    while (body.length > 1 && isBlank(body[body.length - 1])) {
      body.pop();
      blankBefore = true;
    }

    let task = null;
    const t = /^\[([ xX])\]\s+(?=\S)/.exec(body[0]);
    if (t) {
      task = t[1] !== ' ';
      body[0] = body[0].slice(t[0].length);
    }
    const state = { tight: true };
    items.push({ html: blocks(body, ctx, depth + 1, state), task });
    if (state.loose) loose = true;
  }

  const tag = ordered ? 'ol' : 'ul';
  const number = ordered ? parseInt(first[2], 10) : 1;
  const html = items
    .map(({ html: h, task }) => {
      const box = task === null ? '' : `<input type="checkbox" disabled${task ? ' checked' : ''}> `;
      let body = h.replace(/\u0001/g, loose ? '<p>' : '').replace(/\u0002/g, loose ? '</p>' : '').trimEnd();
      if (box) body = body.startsWith('<p>') ? `<p>${box}${body.slice(3)}` : box + body;
      return `<li${task === null ? '' : ' class="md-task"'}>${body}</li>\n`;
    })
    .join('');
  return {
    html: `<${tag}${number !== 1 ? ` start="${number}"` : ''}>\n${html}</${tag}>\n`,
    next: i,
    trailingBlank: blankBefore,
  };
}

function footnotes(ctx) {
  let items = '';
  // noteOrder can grow while a footnote's own text is rendered
  for (let k = 0; k < ctx.noteOrder.length; k++) {
    const id = ctx.noteOrder[k];
    const body = blocks([...ctx.notes.get(id).lines], ctx, 1) + closeOpenTags(ctx);
    items += `<li id="fn-${k + 1}">${body}<a href="#fnref-${k + 1}" aria-label="Back to text">↩</a></li>\n`;
  }
  return items ? `<section class="md-footnotes"><hr><ol>\n${items}</ol></section>\n` : '';
}

/* ---------------------------------------------------------------- raw HTML */

function rebuildTag(m, ctx) {
  const tag = m[2].toLowerCase();
  if (!HTML_TAGS.has(tag)) return null;
  if (m[1]) {
    // Only close what this document opened, so it can't break out of the page layout
    const at = ctx.open.lastIndexOf(tag);
    if (at < 0) return '';
    ctx.open.splice(at, 1);
    return `</${tag}>`;
  }
  const attr = (name) => {
    const a = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\`]+))`, 'i').exec(m[3]);
    return a ? a[1] ?? a[2] ?? a[3] : null;
  };
  let attrs = '';
  if (tag === 'a') {
    const href = safeUrl(attr('href') || '');
    if (href) attrs += ` href="${escapeHtml(href)}"`;
  } else if (tag === 'img') {
    const src = safeUrl(attr('src') || '');
    if (!src) return '';
    attrs += ` src="${escapeHtml(src)}" alt="${escapeHtml(attr('alt') || '')}" loading="lazy"`;
    for (const n of ['width', 'height']) if (/^\d{1,4}%?$/.test(attr(n) || '')) attrs += ` ${n}="${attr(n)}"`;
  } else if (tag === 'td' || tag === 'th') {
    for (const n of ['colspan', 'rowspan']) if (/^\d{1,2}$/.test(attr(n) || '')) attrs += ` ${n}="${attr(n)}"`;
  } else if (tag === 'details' && /\sopen(?=[\s=]|$)/i.test(m[3])) {
    attrs += ' open';
  }
  if (!VOID_TAGS.has(tag)) ctx.open.push(tag);
  return `<${tag}${attrs}>`;
}

function closeOpenTags(ctx) {
  let out = '';
  while (ctx.open.length) out += `</${ctx.open.pop()}>`;
  return out;
}

function sanitizeHtml(text, ctx) {
  let out = '';
  let i = 0;
  const special = /[<&]/g;
  while (i < text.length) {
    special.lastIndex = i;
    const hit = special.exec(text);
    if (!hit) return out + escapeHtml(text.slice(i));
    out += escapeHtml(text.slice(i, hit.index));
    i = hit.index;
    const r = text[i] === '&' ? entityAt(text, i) : htmlAt(text, i, ctx);
    out += r.html;
    i = r.next;
  }
  return out;
}

function entityAt(s, i) {
  ENTITY.lastIndex = i;
  const m = ENTITY.exec(s);
  return m ? { html: m[0], next: i + m[0].length } : { html: '&amp;', next: i + 1 };
}

function htmlAt(s, i, ctx) {
  if (s.startsWith('<!--', i)) {
    const end = s.indexOf('-->', i + 4);
    if (end >= 0) return { html: '', next: end + 3 };
  }
  TAG.lastIndex = i;
  const m = TAG.exec(s);
  if (m) {
    const html = rebuildTag(m, ctx);
    if (html !== null) return { html, next: i + m[0].length };
  }
  return { html: '&lt;', next: i + 1 };
}

/* ------------------------------------------------------------------ inline */

const AUTOLINK = /<([a-zA-Z][a-zA-Z0-9+.-]{1,31}:[^\s<>]*)>/y;
const EMAIL = /<([\w.!#$%&'*+/=?^`{|}~-]+@[\w-]+(?:\.[\w-]+)+)>/y;

function inline(src, ctx) {
  const nodes = [];
  const brackets = [];
  const missingTicks = new Set();
  const special = /[\\`*_~![\]<>&\n"']|https?:\/\/|www\./g;
  let i = 0;

  while (i < src.length) {
    special.lastIndex = i;
    const hit = special.exec(src);
    if (!hit) {
      nodes.push(src.slice(i));
      break;
    }
    if (hit.index > i) nodes.push(src.slice(i, hit.index));
    i = hit.index;
    const c = src[i];

    if (hit[0].length > 1) {
      // Bare link
      const m = /^[^\s<\]`]+/.exec(src.slice(i, i + 2048));
      let url = m[0].replace(/[?!.,:;*_~'"]+$/, '');
      while (url.endsWith(')') && url.split(')').length > url.split('(').length) url = url.slice(0, -1);
      if (/[\w/@.-]/.test(src[i - 1] || '') || url.length <= hit[0].length) {
        nodes.push(hit[0]);
        i += hit[0].length;
      } else {
        const href = safeUrl(hit[0] === 'www.' ? `http://${url}` : url);
        nodes.push(href ? `<a href="${escapeHtml(href)}">${escapeHtml(url)}</a>` : escapeHtml(url));
        i += url.length;
      }
    } else if (c === '\\') {
      const n = src[i + 1];
      if (n === '\n') nodes.push('<br>\n');
      else if (n && /[!-/:-@[-`{-~]/.test(n)) nodes.push(escapeHtml(n));
      else {
        nodes.push('\\');
        i--;
      }
      i += 2;
    } else if (c === '`') {
      let n = 1;
      while (src[i + n] === '`') n++;
      let end = -1;
      if (!missingTicks.has(n)) {
        const run = /`+/g;
        run.lastIndex = i + n;
        for (let r; (r = run.exec(src)); ) {
          if (r[0].length === n) {
            end = r.index;
            break;
          }
        }
        if (end < 0) missingTicks.add(n);
      }
      if (end < 0) {
        nodes.push('`'.repeat(n));
        i += n;
      } else {
        let code = src.slice(i + n, end).replace(/\n/g, ' ');
        if (/^ .*[^ ].* $|^ [^ ] $/.test(code)) code = code.slice(1, -1);
        nodes.push(`<code>${escapeHtml(code)}</code>`);
        i = end + n;
      }
    } else if (c === '*' || c === '_' || c === '~') {
      let n = 1;
      while (src[i + n] === c) n++;
      const before = i === 0 ? ' ' : src[i - 1];
      const after = src[i + n] ?? ' ';
      const left = !/\s/.test(after) && (!PUNCT.test(after) || /\s/.test(before) || PUNCT.test(before));
      const right = !/\s/.test(before) && (!PUNCT.test(before) || /\s/.test(after) || PUNCT.test(after));
      nodes.push({
        c,
        n,
        size: n,
        open: c === '_' ? left && (!right || PUNCT.test(before)) : left,
        close: c === '_' ? right && (!left || PUNCT.test(after)) : right,
        live: c !== '~' || n <= 2,
        pre: '',
        post: '',
      });
      i += n;
    } else if (c === '[' || (c === '!' && src[i + 1] === '[')) {
      const image = c === '!';
      const note = !image && /^\[\^([^\]\s]+)\]/.exec(src.slice(i, i + 128));
      if (note && ctx.notes.has(note[1])) {
        const entry = ctx.notes.get(note[1]);
        const again = entry.number > 0;
        if (!again) entry.number = ctx.noteOrder.push(note[1]);
        nodes.push(`<sup><a href="#fn-${entry.number}"${again ? '' : ` id="fnref-${entry.number}"`}>${entry.number}</a></sup>`);
        i += note[0].length;
      } else {
        i += image ? 2 : 1;
        brackets.push({ node: nodes.push(image ? '![' : '[') - 1, at: i, image, live: true });
      }
    } else if (c === ']') {
      const b = brackets.pop();
      const link = b && b.live && linkTarget(src, i, src.slice(b.at, i), ctx);
      if (!link) {
        nodes.push(']');
        i++;
        continue;
      }
      const inner = nodes.splice(b.node).slice(1);
      const label = emphasis(inner);
      const href = safeUrl(link.url);
      const titleAttr = link.title ? ` title="${escapeHtml(link.title)}"` : '';
      if (b.image) {
        const alt = label.replace(/<img[^>]* alt="([^"]*)"[^>]*>/g, '$1').replace(/<[^>]*>/g, '').replace(/"/g, '&quot;');
        nodes.push(href ? `<img src="${escapeHtml(href)}" alt="${alt}"${titleAttr} loading="lazy">` : alt);
      } else {
        const text = label.replace(/<\/?a(?:\s[^>]*)?>/g, '');
        // An empty target is a valid link to the page itself; an unsafe one is plain text
        nodes.push(href || !link.url ? `<a href="${escapeHtml(href)}"${titleAttr}>${text}</a>` : text);
        for (const other of brackets) if (!other.image) other.live = false;
      }
      i = link.next;
    } else if (c === '<') {
      AUTOLINK.lastIndex = EMAIL.lastIndex = i;
      const auto = AUTOLINK.exec(src);
      const mail = !auto && EMAIL.exec(src);
      if (auto || mail) {
        const m = auto || mail;
        const href = safeUrl(mail ? `mailto:${m[1]}` : m[1]);
        nodes.push(href ? `<a href="${escapeHtml(href)}">${escapeHtml(m[1])}</a>` : escapeHtml(m[0]));
        i += m[0].length;
      } else {
        const r = htmlAt(src, i, ctx);
        nodes.push(r.html);
        i = r.next;
      }
    } else if (c === '&') {
      const r = entityAt(src, i);
      nodes.push(r.html);
      i = r.next;
    } else if (c === '\n') {
      const last = nodes[nodes.length - 1];
      let hard = false;
      if (typeof last === 'string') {
        hard = / {2,}$/.test(last);
        nodes[nodes.length - 1] = last.replace(/ +$/, '');
      }
      nodes.push(hard ? '<br>\n' : '\n');
      i++;
    } else {
      nodes.push(c === '!' ? '!' : escapeHtml(c)); // > " '
      i++;
    }
  }
  return emphasis(nodes);
}

function linkTarget(src, close, label, ctx) {
  let i = close + 1;
  if (src[i] === '(') {
    const m = /^\(\s*(?:<([^<>\n]*)>|((?:[^\s()\\]|\\.|\((?:[^\s()\\]|\\.)*\))*))(?:\s+(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'))?\s*\)/.exec(
      src.slice(i, i + 4096)
    );
    if (m) {
      const plain = (s) => s.replace(/\\([!-/:-@[-`{-~])/g, '$1');
      return { url: plain(m[1] ?? m[2] ?? ''), title: plain(m[3] ?? m[4] ?? ''), next: i + m[0].length };
    }
  }
  let key = label;
  if (src[i] === '[') {
    const end = src.indexOf(']', i + 1);
    if (end >= 0) {
      if (end > i + 1) key = src.slice(i + 1, end);
      i = end + 1;
    }
  }
  const ref = ctx.refs.get(refKey(key));
  return ref ? { url: ref.url, title: ref.title, next: i } : null;
}

/** Pairs up * _ and ~ markers, then joins everything into one string. */
function emphasis(nodes) {
  const marks = nodes.filter((n) => typeof n === 'object');
  const bottom = {};
  for (let k = 0; k < marks.length; k++) {
    const closer = marks[k];
    if (!closer.live || !closer.close) continue;
    while (closer.n > 0) {
      const key = `${closer.c}${closer.open}${closer.size % 3}${closer.c === '~' ? closer.n : ''}`;
      let j = k - 1;
      const floor = bottom[key] ?? 0;
      for (; j >= floor; j--) {
        const o = marks[j];
        if (!o.live || !o.open || o.c !== closer.c || o.n === 0) continue;
        if (closer.c === '~') {
          if (o.n === closer.n) break;
        } else if (!((o.close || closer.open) && (o.size + closer.size) % 3 === 0 && (o.size % 3 || closer.size % 3))) break;
      }
      if (j < floor) {
        bottom[key] = k;
        break;
      }
      const opener = marks[j];
      const use = closer.c === '~' ? closer.n : opener.n >= 2 && closer.n >= 2 ? 2 : 1;
      const tag = closer.c === '~' ? 'del' : use === 2 ? 'strong' : 'em';
      opener.post = `<${tag}>${opener.post}`;
      closer.pre += `</${tag}>`;
      opener.n -= use;
      closer.n -= use;
      for (let x = j + 1; x < k; x++) marks[x].live = false;
    }
  }
  return nodes.map((n) => (typeof n === 'string' ? n : n.pre + n.c.repeat(n.n) + n.post)).join('');
}
