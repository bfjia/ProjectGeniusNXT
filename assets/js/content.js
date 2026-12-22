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
				if (f.section) {
					const remove = el('button', { type: 'button', textContent: 'Delete' });
					remove.dataset.delete = `${f.section}/${f.name}`;
					item.append(el('span', { className: 'cb-tag', textContent: f.section }), el('span', { className: 'cb-buttons' }, remove));
				}
				list.append(item);
			}
			results.replaceChildren(el('p', { className: 'cb-empty', textContent: found.length ? count : 'No files match.' }), list);
		};

		box.addEventListener('focus', () => load().catch(() => {}), { once: true });
		box.addEventListener('input', show);
		// Deleting a search result reloads the page, so pick the search up again
		if (history.state?.search) {
			box.value = history.state.search;
			history.replaceState(null, '');
		}
		if (box.value) show();
	}

	// Changes (signed in only)
	const api = (key, query) => '/private/@api/files/' + key.split('/').map(encodeURIComponent).join('/') + (query || '');

	const call = async (method, url, body, headers) => {
		// Access answers with a redirect to its sign-in page once the session has ended
		const res = await fetch(url, { method, body, headers, redirect: 'manual' }).catch(() => {
			throw new Error('The connection failed. Check it and try again.');
		});
		const data = await res.json().catch(() => null);
		if (res.ok && data) return data;
		throw Object.assign(new Error((data && data.error) || problem(res)), { status: res.status });
	};

	/** The worker always answers in JSON, so anything else came from Cloudflare in front of it. */
	const problem = (res) => {
		if (res.type === 'opaqueredirect' || res.status === 401) return 'Reload the page and sign in again.';
		if (res.status === 429) {
			const seconds = Number(res.headers.get('Retry-After'));
			return `Too many requests in a short time. Wait ${seconds > 0 ? `${seconds} seconds` : 'a minute'}, then try again.`;
		}
		if (res.status === 403) return 'Cloudflare blocked the request (error 403). Reload the page and try again.';
		return `The server had a problem (error ${res.status}). Please try again.`;
	};

	document.addEventListener('click', async (e) => {
		const button = e.target.closest('[data-move], [data-delete]');
		if (!button) return;
		const { move, delete: remove } = button.dataset;
		try {
			if (remove) {
				if (!confirm(`Delete ${remove}? This can’t be undone.`)) return;
				const { folder } = await call('DELETE', api(remove));
				// The folder is gone too if that was its last file, so go to the nearest one that's left
				if (button.closest('#cb-listing')) return location.assign(folder);
				history.replaceState({ search: box.value }, '');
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

	// Deleting a folder. The server deletes in batches, one request after another.
	const dialog = document.getElementById('cb-dialog');
	if (dialog) {
		const title = document.getElementById('cb-dialog-title');
		const text = document.getElementById('cb-dialog-text');
		const cancel = document.getElementById('cb-dialog-cancel');
		const go = document.getElementById('cb-dialog-delete');
		const count = (n) => `${n.toLocaleString('en')} file${n === 1 ? '' : 's'}`;
		let job = null;
		let busy = false;

		const finish = (heading, message, folder) => {
			title.textContent = heading;
			text.textContent = message;
			job = { folder };
			go.hidden = true;
			cancel.hidden = false;
			cancel.textContent = 'Close';
			cancel.focus();
		};

		const deleteFolder = async ({ key, files, before }) => {
			let deleted = 0;
			let kept = 0;
			let after = null;
			let folder;
			title.textContent = 'Deleting the folder';
			cancel.hidden = go.hidden = true;
			try {
				do {
					text.textContent = `Deleted ${deleted.toLocaleString('en')} of ${count(files)}…`;
					const at = after === null ? '' : '&after=' + encodeURIComponent(after);
					const batch = await call('DELETE', api(key, `?folder&before=${before}${at}`));
					deleted += batch.deleted;
					kept += batch.kept;
					({ after, folder } = batch);
				} while (after !== null);
			} catch (err) {
				// A failed batch may still have deleted something, so ask what's left
				const left = await call('GET', api(key, `?folder&before=${before}`)).catch(() => null);
				const result = left
					? `${count(files - left.files)} deleted, ${left.files.toLocaleString('en')} still there.`
					: `At least ${count(deleted)} of ${files.toLocaleString('en')} deleted.`;
				return finish('The folder wasn’t fully deleted', `${err.message} ${result} You can delete the folder again to finish.`, location.pathname);
			}
			if (!kept) {
				busy = false;
				return location.assign(folder);
			}
			finish('Folder deleted, except new files', `${count(deleted)} deleted. ${count(kept)} added or changed since you opened this message ${kept === 1 ? 'was' : 'were'} kept.`, folder);
		};

		document.addEventListener('click', async (e) => {
			const button = e.target.closest('[data-delete-folder]');
			if (!button || busy) return;
			busy = true;
			const key = button.dataset.deleteFolder;
			try {
				const { files, before } = await call('GET', api(key, '?folder'));
				if (!files) throw new Error('That folder no longer exists. Reload the page.');
				job = { key, files, before };
				title.textContent = 'Delete this folder?';
				text.textContent = `${key} and everything in it, ${count(files)} including subfolders, will be deleted. This can’t be undone.`;
				cancel.textContent = 'Cancel';
				go.textContent = `Delete ${count(files)}`;
				cancel.hidden = go.hidden = false;
				dialog.showModal();
			} catch (err) {
				alert('That didn’t work. ' + err.message);
			}
			busy = false;
		});
		go.addEventListener('click', async () => {
			busy = true;
			await deleteFolder(job);
			busy = false;
		});
		cancel.addEventListener('click', () => dialog.close());
		// Escape closes the message too, but not while files are being deleted
		dialog.addEventListener('cancel', (e) => { if (busy) e.preventDefault(); });
		dialog.addEventListener('close', () => { if (!busy && job.folder) location.assign(job.folder); });
		window.addEventListener('beforeunload', (e) => { if (busy) e.preventDefault(); });
	}

	const form = document.getElementById('cb-upload');
	if (form) {
		const progress = document.getElementById('cb-progress');
		const problems = document.getElementById('cb-problem');
		const { section, folder, files: input } = form.elements;
		const max = Number(form.dataset.max);
		const maxFiles = Number(form.dataset.maxFiles);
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

		/** Takes all of the files or none of them. */
		const add = (files) => {
			const busy = running + waiting.length;
			problems.textContent = '';
			if (busy + files.length > maxFiles) {
				problems.textContent = `Nothing was uploaded: you chose ${files.length} file${files.length === 1 ? '' : 's'}${
					busy ? ` while ${busy} ${busy === 1 ? 'is' : 'are'} still uploading` : ''}, and the limit is ${maxFiles} at once.`;
				return;
			}
			const dir = folder.value.trim().replace(/^\/+|\/+$/g, '');
			for (const file of files) {
				const key = [section.value, dir, file.name].filter(Boolean).join('/');
				const status = el('span', { textContent: ' is waiting…' });
				progress.append(el('li', {}, el('strong', { textContent: key }), status));
				waiting.push({ key, file, status });
			}
			next();
		};

		input.addEventListener('change', () => {
			add([...input.files]);
			input.value = '';
		});
		form.addEventListener('submit', (e) => e.preventDefault());
		window.addEventListener('beforeunload', (e) => { if (running) e.preventDefault(); });
		const drop = input.closest('.cb-drop');
		for (const type of ['dragenter', 'dragover']) {
			drop.addEventListener(type, (e) => { e.preventDefault(); drop.classList.add('is-over'); });
		}
		drop.addEventListener('dragleave', () => drop.classList.remove('is-over'));
		drop.addEventListener('drop', (e) => {
			e.preventDefault();
			drop.classList.remove('is-over');
			const isFolder = (item) => item.kind === 'file' && item.webkitGetAsEntry()?.isDirectory;
			if ([...e.dataTransfer.items].some(isFolder)) {
				problems.textContent = 'Nothing was uploaded: folders can’t be uploaded. Choose the files inside instead.';
				return;
			}
			add([...e.dataTransfer.files]);
		});
	}
})();
