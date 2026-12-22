/** How each kind of file is sent to the browser. Anything not listed here downloads. */

const TYPES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
  bmp: 'image/bmp', ico: 'image/x-icon', svg: 'image/svg+xml',
  pdf: 'application/pdf',
  mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg', wav: 'audio/wav',
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
};

const TEXT = new Set(
  ('txt md markdown csv tsv json jsonl yaml yml toml ini cfg conf log xml rst tex bib sql sh bash ps1 bat py r rmd jl ' +
    'ts tsx jsx c h cc cpp hpp cs java kt go rs rb php pl lua swift scss sass diff patch dax tmdl fasta fa fastq gff vcf bed nf smk').split(' ')
);

const extension = (path) => /\.([^./]+)$/.exec(path)?.[1].toLowerCase() || '';

export const isMarkdown = (path) => /\.(md|markdown)$/i.test(path);

export function fileHeaders(path) {
  const ext = extension(path);
  const name = path.split('/').pop();
  const known = Object.hasOwn(TYPES, ext) ? TYPES[ext] : '';
  const text = TEXT.has(ext) || /^(license|readme|makefile|dockerfile|changelog)(-\w+)?$/i.test(name);
  const headers = {
    'Content-Type': known || (text ? 'text/plain; charset=utf-8' : 'application/octet-stream'),
    'X-Content-Type-Options': 'nosniff',
  };
  if (!known && !text) headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`;
  // Pages that can run scripts are treated by the browser as a separate site from bfjia.net
  if (/^(html?|svg)$/.test(ext)) {
    headers['Content-Security-Policy'] = 'sandbox allow-scripts allow-popups allow-forms allow-modals allow-downloads';
  }
  return headers;
}

export function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
