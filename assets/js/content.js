/* Search and uploads for the content browser (/content/ and /private/). */
(function () {
	'use strict';

	const el = (tag, props, ...kids) => {
		const node = Object.assign(document.createElement(tag), props);
		node.append(...kids);
		return node;
	};

	// Search
	const box = document.getElementById('cb-q');
	if (box) {
		const results = document.getElementById('cb-results');
		const listing = document.getElementById('cb-listing');
		const LIMIT = 100;
		let index = null;

		const load = () => {
			index = index || fetch(box.dataset.index).then((r) => {
				if (!r.ok) throw new Error(r.status);
				return r.json();
			});
			index.catch(() => { index = null; });
			return index;
		};

		const show = async () => {
			const words = box.value.toLowerCase().split(/\s+/).filter(Boolean);
			listing.hidden = words.length > 0;
			results.hidden = !words.length;
			if (!words.length) return;
			const typed = box.value;
			let files;
			try {
				files = await load();
			} catch {
				results.replaceChildren(el('p', { className: 'cb-empty', textContent: 'Search didn’t load. Please try again.' }));
				return;
			}
			if (typed !== box.value) return;
			const found = files.filter((f) => words.every((w) => f.name.toLowerCase().includes(w)));
			const count = found.length > LIMIT ? `First ${LIMIT} of ${found.length} files` : `${found.length} file${found.length === 1 ? '' : 's'}`;
			const list = el('ul', { className: 'cb-found' });
			for (const f of found.slice(0, LIMIT)) {
				const item = el('li', {}, el('a', { href: f.url, textContent: f.name }));
				if (f.section) item.append(el('span', { className: 'cb-tag', textContent: f.section }));
				list.append(item);
			}
			results.replaceChildren(el('p', { className: 'cb-empty', textContent: found.length ? count : 'No files match.' }), list);
		};

		box.addEventListener('focus', () => load().catch(() => {}), { once: true });
		box.addEventListener('input', show);
		if (box.value) show();
	}

	// Changes (signed in only)
	const api = (key, query) => '/private/@api/files/' + key.split('/').map(encodeURIComponent).join('/') + (query || '');

	const call = async (method, url, body, headers) => {
		const res = await fetch(url, { method, body, headers });
		const data = await res.json().catch(() => null);
		// A sign-in page instead of JSON means the Access session ended
		if (!data) throw new Error('Reload the page and sign in again.');
		if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status });
		return data;
	};

	document.addEventListener('click', async (e) => {
		const button = e.target.closest('[data-move], [data-delete]');
		if (!button) return;
		const { move, delete: remove } = button.dataset;
		try {
			if (remove) {
				if (!confirm(`Delete ${remove}? This can’t be undone.`)) return;
				await call('DELETE', api(remove));
			} else {
				const to = prompt('Move or rename to. Start with public/ or private/ to choose who can see it.', move);
				if (!to || to === move) return;
				await call('POST', api(move, '?move=' + encodeURIComponent(to.trim())));
			}
			location.reload();
		} catch (err) {
			alert('That didn’t work. ' + err.message);
		}
	});

	const form = document.getElementById('cb-upload');
	if (form) {
		const progress = document.getElementById('cb-progress');
		const { section, folder, files: input, tree } = form.elements;
		const max = Number(form.dataset.max);
		const PART = 50 * 1000 * 1000;
		const AT_ONCE = 4;
		const waiting = [];
		let running = 0;
		// Only one "Replace it?" question at a time
		let asking = Promise.resolve();
		const askReplace = (key) => (asking = asking.then(() => confirm(`${key} already exists. Replace it?`)));

		const send = async (key, file, status, headers) => {
			if (file.size <= PART) return call('PUT', api(key), file, headers);
			const { id } = await call('POST', api(key, '?parts'), null, headers);
			const at = '?id=' + encodeURIComponent(id);
			try {
				const parts = [];
				for (let from = 0; from < file.size; from += PART) {
					status.textContent = ` is uploading, ${Math.floor((from / file.size) * 100)}% done…`;
					parts.push(await call('PUT', api(key, `${at}&part=${parts.length + 1}`), file.slice(from, from + PART)));
				}
				return await call('POST', api(key, at), JSON.stringify(parts));
			} catch (err) {
				call('DELETE', api(key, at)).catch(() => {});
				throw err;
			}
		};

		const upload = async ({ key, file, status }) => {
			if (file.size > max) return `is over ${max / 1e9} GB, so it wasn’t uploaded.`;
			status.textContent = ' is uploading…';
			let data;
			let replaced = false;
			try {
				data = await send(key, file, status, { 'If-None-Match': '*' });
			} catch (err) {
				if (err.status !== 412) throw err;
				if (!(await askReplace(key))) return 'was skipped.';
				replaced = true;
				data = await send(key, file, status);
			}
			status.previousSibling.replaceWith(el('a', { href: data.url, textContent: key }));
			return replaced ? 'was replaced.' : 'was added.';
		};

		const next = () => {
			while (running < AT_ONCE && waiting.length) {
				const job = waiting.shift();
				running++;
				upload(job)
					.catch((err) => 'didn’t upload. ' + err.message)
					.then((text) => {
						job.status.textContent = ' ' + text;
						running--;
						next();
					});
			}
		};

		/** @param {{ file: File, path: string }[]} items */
		const add = (items) => {
			const dir = folder.value.trim().replace(/^\/+|\/+$/g, '');
			for (const { file, path } of items) {
				// Skips .DS_Store, .git and similar
				if (path.split('/').some((p) => p.startsWith('.'))) continue;
				const key = [section.value, dir, path].filter(Boolean).join('/');
				const status = el('span', { textContent: ' is waiting…' });
				progress.append(el('li', {}, el('strong', { textContent: key }), status));
				waiting.push({ key, file, status });
			}
			next();
		};

		const readEntry = async (entry, prefix) => {
			if (entry.isFile) {
				const file = await new Promise((ok, no) => entry.file(ok, no));
				return [{ file, path: prefix + entry.name }];
			}
			const reader = entry.createReader();
			const found = [];
			// readEntries returns at most 100 at a time
			for (let batch; (batch = await new Promise((ok, no) => reader.readEntries(ok, no))).length; ) found.push(...batch);
			return (await Promise.all(found.map((e) => readEntry(e, prefix + entry.name + '/')))).flat();
		};

		for (const field of [input, tree]) {
			field.addEventListener('change', () => {
				add([...field.files].map((file) => ({ file, path: file.webkitRelativePath || file.name })));
				field.value = '';
			});
		}
		form.addEventListener('submit', (e) => e.preventDefault());
		window.addEventListener('beforeunload', (e) => { if (running) e.preventDefault(); });
		const drop = input.closest('.cb-drop');
		for (const type of ['dragenter', 'dragover']) {
			drop.addEventListener(type, (e) => { e.preventDefault(); drop.classList.add('is-over'); });
		}
		drop.addEventListener('dragleave', () => drop.classList.remove('is-over'));
		drop.addEventListener('drop', async (e) => {
			e.preventDefault();
			drop.classList.remove('is-over');
			const entries = [...e.dataTransfer.items].map((i) => i.webkitGetAsEntry()).filter(Boolean);
			add((await Promise.all(entries.map((entry) => readEntry(entry, '')))).flat());
		});
	}
})();
