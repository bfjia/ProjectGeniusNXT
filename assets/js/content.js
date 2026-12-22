/* Search, downloads and changes for the content browser (/content/ and /private/). */
(function () {
	'use strict';

	const el = (tag, props, ...kids) => {
		const node = Object.assign(document.createElement(tag), props);
		node.append(...kids);
		return node;
	};

	// Visitors only get public files, so their list doesn't name the section
	const keyOf = (f) => `${f.section || 'public'}/${f.name}`;

	// Visitors see one tree that starts at "/"; signed in, the section comes first
	const signedIn = /^\/private(\/|$)/.test(location.pathname);
	const shownKey = (key) => (signedIn ? key : key.replace(/^public\//, '/'));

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
			document.dispatchEvent(new Event('cb-list'));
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
				const item = el('li', {}, el('a', { href: f.url, textContent: signedIn ? f.name : shownKey(keyOf(f)) }));
				const pick = el('input', { type: 'checkbox', ariaLabel: `Select ${f.name}` });
				pick.dataset.pick = keyOf(f);
				item.prepend(pick);
				if (f.section) {
					const remove = el('button', { type: 'button', textContent: 'Delete' });
					remove.dataset.delete = `${f.section}/${f.name}`;
					item.append(el('span', { className: 'cb-tag', textContent: f.section }), el('span', { className: 'cb-buttons' }, remove));
				}
				list.append(item);
			}
			results.replaceChildren(el('p', { className: 'cb-empty', textContent: found.length ? count : 'No files match.' }), list);
			document.dispatchEvent(new Event('cb-list'));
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

	// Folders and ticked items. Long jobs run in batches on the server, one request after another.
	const dialog = document.getElementById('cb-dialog');
	if (dialog) {
		const title = document.getElementById('cb-dialog-title');
		const text = document.getElementById('cb-dialog-text');
		const no = document.getElementById('cb-dialog-no');
		const yes = document.getElementById('cb-dialog-yes');
		const fields = document.getElementById('cb-dialog-fields');
		const number = (n) => n.toLocaleString('en');
		const count = (n) => `${number(n)} file${n === 1 ? '' : 's'}`;
		let running = false;
		// Files are changing, so the message has to stay open
		let busy = false;
		let answer = () => {};

		const show = (heading, message, yesLabel, noLabel, danger) => {
			title.textContent = heading;
			text.textContent = message;
			yes.hidden = !yesLabel;
			yes.textContent = yesLabel || '';
			yes.classList.toggle('cb-danger', Boolean(danger));
			no.hidden = !noLabel;
			no.textContent = noLabel || '';
			if (fields) fields.hidden = true;
			if (!dialog.open) dialog.showModal();
		};
		/** Resolves to true for the yes button, and false for Cancel or Escape. */
		const ask = (heading, message, yesLabel, danger) => new Promise((resolve) => {
			busy = false;
			answer = resolve;
			show(heading, message, yesLabel, yesLabel ? 'Cancel' : 'Close', danger);
			no.focus();
		});
		const tell = (heading, message) => ask(heading, message);
		const progress = (heading, message) => {
			busy = true;
			show(heading, message);
		};
		yes.addEventListener('click', () => answer(true));
		no.addEventListener('click', () => {
			dialog.close();
			answer(false);
		});
		dialog.addEventListener('cancel', (e) => { if (busy) e.preventDefault(); });
		// For Escape. This event can come late, when the next message is already open.
		dialog.addEventListener('close', () => { if (!dialog.open) answer(false); });
		window.addEventListener('beforeunload', (e) => { if (busy) e.preventDefault(); });

		const run = async (task) => {
			if (running) return;
			running = true;
			try {
				await task();
			} catch (err) {
				await tell('That didn’t work', err.message);
			}
			running = busy = false;
			dialog.close();
		};

		const deleteFolder = async (key) => {
			const { files, markers, before } = await call('GET', api(key, '?folder'));
			if (!files && !markers) throw new Error('That folder no longer exists. Reload the page.');
			const what = files ? `${key} and everything in it, ${count(files)} including subfolders,` : `${key} has no files in it. The folder`;
			if (!(await ask('Delete this folder?', `${what} will be deleted. This can’t be undone.`, files ? `Delete ${count(files)}` : 'Delete folder', true))) return;

			let deleted = 0;
			let kept = 0;
			let after = null;
			let folder;
			try {
				do {
					progress('Deleting the folder', `Deleted ${number(deleted)} of ${count(files)}…`);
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
					? `${count(files - left.files)} deleted, ${number(left.files)} still there.`
					: `At least ${count(deleted)} of ${number(files)} deleted.`;
				await tell('The folder wasn’t fully deleted', `${err.message} ${result} You can delete the folder again to finish.`);
				return location.reload();
			}
			if (kept) {
				await tell('Folder deleted, except new files', `${count(deleted)} deleted. ${count(kept)} added or changed since you opened this message ${kept === 1 ? 'was' : 'were'} kept.`);
			}
			busy = false;
			location.assign(folder);
		};

		const newFolder = async (parent) => {
			const name = prompt('Name of the new folder');
			if (!name || !name.trim()) return;
			await call('POST', api(parent, '?newfolder=' + encodeURIComponent(name.trim())));
			location.reload();
		};

		// Selecting and moving several items. Only what's on screen can be selected.
		const bar = document.getElementById('cb-bar');
		const all = document.getElementById('cb-all');
		const status = document.getElementById('cb-count');
		const picked = document.getElementById('cb-picked');
		const toList = document.getElementById('cb-to');
		const toNew = document.getElementById('cb-to-new');
		const shown = () => [...document.querySelectorAll('[data-pick]')].filter((box) => !box.closest('[hidden]'));
		const items = (n) => `${number(n)} item${n === 1 ? '' : 's'}`;

		const update = (note) => {
			const boxes = shown();
			const n = boxes.filter((box) => box.checked).length;
			bar.hidden = !boxes.length && !note;
			all.checked = n > 0 && n === boxes.length;
			all.indeterminate = n > 0 && n < boxes.length;
			picked.hidden = !n;
			status.textContent = n ? `${number(n)} selected` : note || '';
		};
		const clear = (note) => {
			let had = false;
			for (const box of document.querySelectorAll('[data-pick]:checked')) {
				box.checked = false;
				had = true;
			}
			update(had ? note : status.textContent === note ? note : '');
		};
		all.addEventListener('change', () => {
			for (const box of shown()) box.checked = all.checked;
			update();
		});
		document.addEventListener('change', (e) => { if (e.target.matches('[data-pick]')) update(); });
		document.getElementById('cb-clear').addEventListener('click', () => {
			clear();
			all.focus();
		});
		document.addEventListener('cb-list', () => clear('Selection cleared, because the list changed.'));
		toNew?.addEventListener('keydown', (e) => { if (e.key === 'Enter') yes.click(); });
		update();
		const chosenKeys = () => shown().filter((box) => box.checked).map((box) => box.dataset.pick);

		// Downloading. One file comes straight from the server; anything more is made into a zip here, see zip.js.
		const { MAX_FILES, MAX_BYTES, plan, fetchAll, build } = window.cbZip;
		const megabytes = (bytes) => (bytes < 1e6 ? `${number(Math.ceil(bytes / 1000))} KB` : `${number(Math.round(bytes / 1e5) / 10)} MB`);
		const save = (href, name) => {
			const link = el('a', { href, download: name });
			document.body.append(link);
			link.click();
			link.remove();
		};
		const explain = (res) => (res.status === 404 ? 'It’s no longer there.' : problem(res));

		const downloadItems = async () => {
			const chosen = chosenKeys();
			const fetched = new Map();
			for (;;) {
				const index = await call('GET', box.dataset.index);
				const { files, missing } = plan(chosen, index.map((f) => ({ key: keyOf(f), url: `${f.url}?raw`, size: f.size })));
				const leftOut = missing.length ? `Not included, because there are no files there: ${missing.map(shownKey).join(', ')}.` : '';
				if (!files.length) throw new Error('There are no files in what you selected.');

				if (files.length === 1 && !chosen.some((key) => key.endsWith('/'))) {
					// Without this check, a failure would be saved as if it were the file
					const res = await fetch(files[0].url, { method: 'HEAD', redirect: 'manual' }).catch(() => { throw new Error('The connection failed. Check it and try again.'); });
					if (!res.ok) throw new Error(explain(res));
					if (leftOut && !(await ask('Download 1 file?', leftOut, 'Download'))) return;
					return save(files[0].url, files[0].key.split('/').pop());
				}

				const total = files.reduce((sum, f) => sum + f.size, 0);
				const limit = `One zip can hold up to ${number(MAX_FILES)} files and ${megabytes(MAX_BYTES)}.`;
				if (files.length > MAX_FILES || total > MAX_BYTES) {
					throw new Error(`You selected ${count(files.length)}, ${megabytes(total)} in total. ${limit} Select less at a time. Nothing was downloaded.`);
				}
				if (!fetched.size) {
					const reply = ask(`Download ${count(files.length)}?`, `${megabytes(total)} in total, as one zip. ${limit} ${leftOut}`, 'Download');
					yes.focus();
					if (!(await reply)) return;
				}

				for (const f of files) {
					const had = fetched.get(f.url);
					if (had?.size === f.size) Object.assign(f, { blob: had.blob, crc: had.crc });
				}
				const abort = new AbortController();
				answer = () => abort.abort();
				let pausedUntil = 0;
				const progressText = () => {
					const wait = Math.ceil((pausedUntil - Date.now()) / 1000);
					const note = wait > 0 ? ` There were too many requests, so this is waiting ${number(wait)} second${wait === 1 ? '' : 's'}.` : '';
					return `${number(files.filter((f) => f.blob).length)} of ${count(files.length)} so far…${note}`;
				};
				show('Downloading', progressText(), '', 'Cancel');
				try {
					await fetchAll(files, {
						signal: abort.signal,
						explain,
						onProgress: () => { text.textContent = progressText(); },
						onWait: (seconds) => {
							pausedUntil = Date.now() + seconds * 1000;
							text.textContent = progressText();
						},
					});
				} catch (err) {
					if (abort.signal.aborted) return;
					throw err;
				}
				for (const f of files) if (f.blob) fetched.set(f.url, f);

				const failed = files.filter((f) => !f.blob);
				if (!failed.length) {
					const here = bar.dataset.here.split('/').slice(1, -1).pop();
					const folder = chosen.length === 1 ? files[0].name.split('/')[0] : here || 'files';
					const url = URL.createObjectURL(build(files));
					save(url, `${folder}.zip`);
					setTimeout(() => URL.revokeObjectURL(url), 5 * 60 * 1000);
					return;
				}
				const names = failed.slice(0, 10).map((f) => `${shownKey(f.key)}: ${f.problem}`).join('\n');
				const more = failed.length > 10 ? `\nand ${number(failed.length - 10)} more` : '';
				if (!(await ask(`${count(failed.length)} didn’t download`, `No zip was made, because it would be incomplete.\n${names}${more}`, 'Try again'))) return;
			}
		};
		document.getElementById('cb-download').addEventListener('click', () => run(downloadItems));

		/** Reloads, or goes up to the nearest folder that's left when this one was moved away. */
		const refresh = async () => {
			busy = false;
			const root = location.pathname.startsWith('/private/@public/') ? '/private/@public/' : '/private/';
			let at = location.pathname;
			while (at !== root && (await fetch(at, { method: 'HEAD' })).status === 404) at = at.replace(/[^/]+\/$/, '');
			location.assign(at);
		};

		const askWhere = async (chosen) => {
			const folders = (await call('GET', '/private/@api/folders')).filter((f) => !chosen.some((item) => item.endsWith('/') && f.startsWith(item)));
			toList.replaceChildren(...['private', 'public'].map((section) => {
				const group = el('optgroup', { label: section === 'public' ? 'Public: everyone' : 'Private: only you' });
				for (const f of folders) {
					if (f.startsWith(section + '/')) group.append(el('option', { value: f, textContent: f === section + '/' ? `${section} (top level)` : f.slice(0, -1) }));
				}
				return group;
			}));
			toList.value = bar.dataset.here;
			toNew.value = '';
			const reply = ask(`Move ${items(chosen.length)}`, 'Folders move with everything in them.', 'Continue');
			fields.hidden = false;
			toList.focus();
			if (!(await reply)) return null;
			const name = toNew.value.trim();
			if (name.includes('/')) throw new Error('A folder name can’t contain “/”.');
			return { parent: toList.value, name, to: toList.value + (name && name + '/') };
		};

		const moveItems = async () => {
			const chosen = chosenKeys();
			const where = await askWhere(chosen);
			if (!where) return;
			const { parent, name, to } = where;
			const move = (more) => call('POST', '/private/@api/move', JSON.stringify({ items: chosen, to, ...more }), { 'Content-Type': 'application/json' });
			const { files, folders, publishes, conflicts, examples, merges, missing, before } = await move({ check: true });

			const names = `${examples.join(', ')}${conflicts > examples.length ? ' and others' : ''}`;
			const notes = [];
			if (conflicts) notes.push(`${count(conflicts)} won’t move, because the name is taken there or chosen twice: ${names}.`);
			if (merges.length) notes.push(`${merges.join(', ')} already exists, so the files will be added to it.`);
			if (missing) notes.push(`${items(missing)} no longer ${missing === 1 ? 'exists' : 'exist'}.`);
			if (!files && !folders) throw new Error(notes.join(' ') || 'Everything you selected is already in that folder.');
			if (publishes) {
				const text = `Anyone will be able to see ${publishes === 1 ? 'it' : 'them'}. This moves ${count(files)}, including those inside folders, to ${to}. ${notes.join(' ')}`;
				if (!(await ask(`Make ${count(publishes)} public?`, text, `Make ${count(publishes)} public`, true))) return;
			} else if (notes.length && !(await ask(`Move ${count(files)} to ${to}?`, notes.join(' '), `Move ${count(files)}`))) return;

			let moved = 0;
			let last;
			try {
				progress('Moving', `Moved 0 of ${count(files)}…`);
				// A folder with that name may exist already, which is fine
				if (name) await call('POST', api(parent, '?newfolder=' + encodeURIComponent(name))).catch((err) => { if (err.status !== 409) throw err; });
				do {
					last = await move({ before, public: publishes > 0 });
					moved += last.moved;
					progress('Moving', `Moved ${number(moved)} of ${count(files)}…`);
				} while (!last.done);
			} catch (err) {
				const left = await move({ check: true, before }).catch(() => null);
				const result = left ? `${count(files - left.files)} moved, ${number(left.files)} not moved.` : `At least ${count(moved)} of ${number(files)} moved.`;
				await tell('Not everything was moved', `${err.message} ${result} Nothing was lost. You can move the rest again.`);
				return refresh();
			}
			const stayed = [];
			if (last.conflicts) stayed.push(`${count(last.conflicts)} stayed, because the name is taken there or was chosen twice: ${last.examples.join(', ')}${last.conflicts > last.examples.length ? ' and others' : ''}.`);
			if (last.newer) stayed.push(`${count(last.newer)} added or changed meanwhile stayed too.`);
			if (stayed.length) await tell(`${count(moved)} moved`, stayed.join(' '));
			await refresh();
		};
		document.getElementById('cb-move')?.addEventListener('click', () => run(moveItems));

		document.addEventListener('click', (e) => {
			const button = e.target.closest('[data-delete-folder], [data-new-folder]');
			if (!button) return;
			const { deleteFolder: gone, newFolder: parent } = button.dataset;
			run(() => (gone ? deleteFolder(gone) : newFolder(parent)));
		});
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
