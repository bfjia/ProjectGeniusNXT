/** HTML for the content browser, Markdown pages and messages. */

import { escapeHtml } from './markdown.js';
import { MAX_FILE, MAX_FILES, isMarker } from './store.js';
import { formatSize } from './types.js';

export const encodePath = (path) => path.split('/').map(encodeURIComponent).join('/');

/** `view` describes where we are: { section, base, signedIn } */
function layout({ title, view, path, body, wide }) {
  const tab = (href, label, active) => `<a href="${href}"${active ? ' aria-current="page"' : ''}>${label}</a>`;
  const tabs = view.signedIn
    ? `<nav class="cb-tabs" aria-label="Section">${tab('/private/', 'Private', view.section === 'private')}${tab(
        '/private/@public/', 'Public', view.section === 'public')}</nav>`
    : '';

  const parts = path ? path.replace(/\/$/, '').split('/') : [];
  let href = view.base;
  const crumbs = [`<a href="${view.base}">${view.section}</a>`];
  parts.forEach((p, i) => {
    const last = i === parts.length - 1;
    href += encodeURIComponent(p) + (last ? '' : '/');
    crumbs.push(last ? `<span aria-current="page">${escapeHtml(p)}</span>` : `<a href="${href}">${escapeHtml(p)}</a>`);
  });
  const slash = '<span aria-hidden="true">/</span>';
  let location = `<nav class="cb-crumbs" aria-label="Location">${crumbs.join(slash)}</nav>`;
  if (!view.signedIn) {
    // Visitors see one tree that starts at "/", as in /docs/guides/. At the top, the heading already says so.
    const names = crumbs.slice(1).join(slash) + (path.endsWith('/') ? slash : '');
    location = path ? `<nav class="cb-crumbs cb-path" aria-label="Location"><a href="${view.base}" aria-label="Top folder">/</a>${names}</nav>` : '';
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<link rel="stylesheet" href="/assets/css/content.css">
</head>
<body>
<header class="cb-header"><a class="cb-logo" href="/profile">Justin Jia</a>${tabs}</header>
<main class="cb-main${wide ? ' cb-wide' : ''}">
${location}
${body}
</main>
${wide ? '<script src="/assets/js/zip.js" defer></script>\n' : ''}<script src="/assets/js/content.js" defer></script>
</body>
</html>`;
}

/** Direct children of a folder, folders first. Returns null when the folder doesn't exist. */
export function children(files, dir) {
  const folders = new Map();
  const here = [];
  let found = !dir;
  for (const f of files) {
    if (!f.path.startsWith(dir)) continue;
    found = true;
    const rest = f.path.slice(dir.length);
    if (!rest) continue;
    const slash = rest.indexOf('/');
    if (slash < 0) here.push({ name: rest, size: f.size });
    else {
      const name = rest.slice(0, slash);
      const entry = folders.get(name) || { name, count: 0 };
      if (!isMarker(f.path)) entry.count++;
      folders.set(name, entry);
    }
  }
  if (!found) return null;
  const byName = (a, b) => a.name.localeCompare(b.name, 'en', { numeric: true });
  return { folders: [...folders.values()].sort(byName), files: here.sort(byName) };
}

export function folderPage({ view, dir, files, readme }) {
  const { folders, files: here } = children(files, dir);
  const rows = [];
  const blank = view.signedIn ? '<td></td>' : '';
  const deleteFolder = (path) => `<button type="button" data-delete-folder="${escapeHtml(`${view.section}/${path}`)}">Delete folder</button>`;
  const pick = (path, name) => `<input type="checkbox" data-pick="${escapeHtml(`${view.section}/${path}`)}" aria-label="Select ${escapeHtml(name)}" autocomplete="off">`;
  if (dir) rows.push(`<tr class="cb-up"><td><a href="../">Up one folder</a></td><td></td>${blank}</tr>`);
  for (const f of folders) {
    rows.push(
      `<tr class="cb-folder"><td>${pick(`${dir}${f.name}/`, `folder ${f.name}`)}<a href="${encodeURIComponent(f.name)}/">${escapeHtml(f.name)}</a></td><td>${f.count ? `${f.count} file${f.count === 1 ? '' : 's'}` : 'Empty'}</td>${
        view.signedIn ? `<td class="cb-buttons">${deleteFolder(`${dir}${f.name}/`)}</td>` : ''}</tr>`
    );
  }
  for (const f of here) {
    // "./" keeps a name with a colon from looking like a link scheme
    const key = escapeHtml(`${view.section}/${dir}${f.name}`);
    const actions = view.signedIn
      ? `<td class="cb-buttons"><button type="button" data-move="${key}">Move</button><button type="button" data-delete="${key}">Delete</button></td>`
      : '';
    rows.push(`<tr class="cb-file"><td>${pick(`${dir}${f.name}`, f.name)}<a href="./${encodeURIComponent(f.name)}">${escapeHtml(f.name)}</a></td><td>${formatSize(f.size)}</td>${actions}</tr>`);
  }
  const empty = !folders.length && !here.length ? '<p class="cb-empty">There’s nothing here yet.</p>' : '';

  const name = dir ? dir.replace(/\/$/, '').split('/').pop() : view.signedIn ? (view.section === 'public' ? 'Public files' : 'Private files') : 'Content';
  // The tab keeps a name, because "/" says little there
  const heading = dir || view.signedIn ? escapeHtml(name) : '<span aria-hidden="true">/</span><span class="cb-hidden">Top folder</span>';
  const body = `<h1 class="cb-title">${heading}</h1>
${view.signedIn ? `<p class="cb-actions cb-buttons"><button type="button" data-new-folder="${escapeHtml(`${view.section}/${dir}`)}">New folder</button>${dir ? deleteFolder(dir) : ''}</p>` : ''}
<div class="cb-search"><label for="cb-q">Search file names</label><input id="cb-q" type="search" autocomplete="off" data-index="${view.indexUrl}"></div>
${selectionBar(view, dir)}<div id="cb-results" hidden></div>
<div id="cb-listing">
${rows.length ? `<table class="cb-table"><thead><tr><th>Name</th><th>Size</th>${view.signedIn ? '<th>Change</th>' : ''}</tr></thead><tbody>\n${rows.join('\n')}\n</tbody></table>` : ''}${empty}
${view.signedIn ? uploadForm(view, dir) : ''}
${readme ? `<article class="md">${readme}</article>` : ''}
</div>${dialogBox(view)}`;
  return layout({ title: `${name} · Justin Jia`, view, path: dir, body, wide: true });
}

const selectionBar = (view, dir) => `<div id="cb-bar" class="cb-bar cb-buttons" data-here="${escapeHtml(`${view.section}/${dir}`)}" hidden>
<label><input type="checkbox" id="cb-all" autocomplete="off"> Select all</label>
<span id="cb-count" role="status"></span>
<span id="cb-picked" hidden><button type="button" id="cb-download">Download</button>${view.signedIn ? '<button type="button" id="cb-move">Move</button>' : ''}<button type="button" id="cb-clear">Clear</button></span>
</div>
`;

const moveFields = `<div id="cb-dialog-fields" class="cb-fields" hidden>
<label>Move to<select id="cb-to"></select></label>
<label>New folder inside it (optional)<input id="cb-to-new" autocomplete="off"></label>
</div>
`;

const dialogBox = (view) => `
<dialog id="cb-dialog" class="cb-dialog" aria-labelledby="cb-dialog-title" aria-describedby="cb-dialog-text">
<h2 id="cb-dialog-title"></h2>
<p id="cb-dialog-text" aria-live="polite"></p>
${view.signedIn ? moveFields : ''}<div class="cb-dialog-buttons"><button type="button" id="cb-dialog-no" autofocus>Cancel</button><button type="button" id="cb-dialog-yes"></button></div>
</dialog>`;

function uploadForm(view, dir) {
  const option = (value, label) => `<option value="${value}"${view.section === value ? ' selected' : ''}>${label}</option>`;
  return `<form id="cb-upload" class="cb-upload" data-max="${MAX_FILE}" data-max-files="${MAX_FILES}">
<h2>Upload files</h2>
<div class="cb-fields">
<label>Section<select name="section">${option('private', 'Private: only you')}${option('public', 'Public: everyone')}</select></label>
<label>Folder<input name="folder" value="${escapeHtml(dir.replace(/\/$/, ''))}" placeholder="Top level" autocomplete="off"></label>
</div>
<label class="cb-drop">Choose files, or drop them here<input name="files" type="file" multiple></label>
<p id="cb-problem" class="cb-problem" role="alert"></p>
<p class="cb-hint">Up to ${MAX_FILES} files at once, ${MAX_FILE / 1e9} GB each. Replacing or deleting a file can’t be undone.</p>
<ul id="cb-progress" aria-live="polite"></ul>
</form>`;
}

export function markdownPage({ view, path, html, title }) {
  const name = path.split('/').pop();
  return layout({
    title: `${title || name} · Justin Jia`,
    view,
    path,
    body: `<p class="cb-actions"><a href="${view.base}${encodePath(path)}?raw">View source</a></p>\n<article class="md">${html}</article>`,
  });
}

export function messagePage(title, text) {
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title><link rel="stylesheet" href="/assets/css/content.css"></head>
<body><header class="cb-header"><a class="cb-logo" href="/profile">Justin Jia</a></header>
<main class="cb-main"><h1 class="cb-title">${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p></main></body></html>`;
}
