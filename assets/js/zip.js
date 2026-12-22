/*
 * Zip downloads for the content browser, made in the visitor's browser from the normal file addresses.
 * Files are stored without compression. Used by content.js; has no page code of its own.
 */
(function () {
	'use strict';

	const MAX_FILES = 1000;
	const MAX_BYTES = 500 * 1000 * 1000;
	// Few requests at a time, because Cloudflare limits how many come in quickly
	const AT_ONCE = 3;
	const TRIES = 5;
	const LONGEST_WAIT = 120;

	/** A path that's safe to unpack anywhere, including on Windows */
	const safePath = (path) => path.split('/').map((part) => {
		const name = part.replace(/[\u0000-\u001f\u007f<>:"\\|?*]/g, '_').replace(/[. ]+$/, (end) => '_'.repeat(end.length));
		return name || '_';
	}).join('/');

	/**
	 * Turns ticked items into the files to download. `picked` has keys like "public/a/b.txt", with a "/" at
	 * the end for folders, and `index` is every file as { key, url, size }. Each file is included once.
	 * `missing` has the ticked items without any files.
	 */
	const plan = (picked, index) => {
		const folders = picked.filter((p) => p.endsWith('/'));
		const top = [...new Set(picked)].filter((p) => !folders.some((f) => f !== p && p.startsWith(f)));
		const files = [];
		const missing = [];
		for (const item of top) {
			const parent = item.slice(0, item.lastIndexOf('/', item.length - 2) + 1);
			const found = index.filter((f) => (item.endsWith('/') ? f.key.startsWith(item) : f.key === item));
			if (!found.length) missing.push(item);
			for (const { key, url, size } of found) files.push({ key, url, size, name: safePath(key.slice(parent.length)) });
		}

		// Some computers treat "A.txt" and "a.txt" as the same, so neither may appear twice
		const same = (name) => name.normalize('NFC').toLowerCase();
		const taken = new Set();
		for (const { name } of files) {
			for (let i = name.indexOf('/'); i > 0; i = name.indexOf('/', i + 1)) taken.add(same(name.slice(0, i)));
		}
		for (const file of files) {
			const [, start, ending] = /^(.*?[^/]*?)(\.[^./]+)?$/.exec(file.name);
			for (let n = 2; taken.has(same(file.name)); n++) file.name = `${start} (${n})${ending || ''}`;
			taken.add(same(file.name));
		}
		return { files, missing };
	};

	const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
		for (let k = 0; k < 8; k++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1;
		return n;
	});

	const checksum = async (blob) => {
		let crc = -1;
		const reader = blob.stream().getReader();
		for (let step; !(step = await reader.read()).done; ) {
			for (const byte of step.value) crc = (crc >>> 8) ^ TABLE[(crc ^ byte) & 255];
		}
		return ~crc >>> 0;
	};

	const sleep = (seconds, signal) => new Promise((resolve, reject) => {
		const timer = setTimeout(resolve, seconds * 1000);
		signal.addEventListener('abort', () => {
			clearTimeout(timer);
			reject(signal.reason);
		}, { once: true });
	});

	/**
	 * Downloads files, adding `blob` and `crc` to each, or `problem` when it didn't work. Files that already
	 * have a blob are skipped. Only throws when `signal` is aborted. `explain` turns a response into a message.
	 */
	const fetchAll = async (files, { signal, explain, onProgress = () => {}, onWait = () => {}, wait = sleep }) => {
		const queue = files.filter((f) => !f.blob);
		let pause = null;
		let stop = '';

		const one = async (file) => {
			for (let attempt = 1; ; attempt++) {
				await pause;
				signal.throwIfAborted();
				if (stop) throw new Error(stop);
				const lost = () => {
					signal.throwIfAborted();
					throw new Error('The connection failed.');
				};
				const res = await fetch(file.url, { redirect: 'manual', signal }).catch(lost);
				if (res.status === 429) {
					const asked = Number(res.headers.get('Retry-After'));
					const seconds = asked > 0 ? asked : 5 * 2 ** (attempt - 1);
					if (attempt < TRIES && seconds <= LONGEST_WAIT) {
						onWait(seconds);
						pause = wait(seconds, signal);
						// Cancelling is handled where it's awaited, and a later pause may replace this one
						pause.catch(() => {});
						continue;
					}
				}
				if (!res.ok) {
					// More requests won't help when the limit is reached or the sign-in has ended
					if (res.status === 429 || res.status === 401 || res.type === 'opaqueredirect') stop = explain(res);
					throw new Error(explain(res));
				}
				const blob = await res.blob().catch(lost);
				if (blob.size !== file.size) throw new Error('It changed since the list was made.');
				file.crc = await checksum(blob);
				file.blob = blob;
				return;
			}
		};

		const worker = async () => {
			while (queue.length) {
				const file = queue.shift();
				file.problem = '';
				try {
					await one(file);
				} catch (err) {
					signal.throwIfAborted();
					file.problem = err.message;
				}
				onProgress();
			}
		};
		await Promise.all(Array.from({ length: AT_ONCE }, worker));
	};

	/** Puts downloaded files into one zip. The browser may keep the parts on disk, so they're never joined in memory. */
	const build = (files, now = new Date()) => {
		const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
		const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
		const record = (length, fields) => {
			const view = new DataView(new ArrayBuffer(length));
			let at = 0;
			for (const [bytes, value] of fields) {
				if (bytes === 2) view.setUint16(at, value, true);
				else view.setUint32(at, value, true);
				at += bytes;
			}
			return view;
		};
		const parts = [];
		const directory = [];
		let offset = 0;
		let directorySize = 0;
		for (const { name, blob, crc } of files) {
			const path = new TextEncoder().encode(name);
			// Version 2.0, UTF-8 names, not compressed
			const shared = [[2, 20], [2, 0x0800], [2, 0], [2, time], [2, date], [4, crc], [4, blob.size], [4, blob.size], [2, path.length], [2, 0]];
			parts.push(record(30, [[4, 0x04034b50], ...shared]), path, blob);
			directory.push(record(46, [[4, 0x02014b50], [2, 20], ...shared, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]]), path);
			offset += 30 + path.length + blob.size;
			directorySize += 46 + path.length;
		}
		const end = record(22, [[4, 0x06054b50], [2, 0], [2, 0], [2, files.length], [2, files.length], [4, directorySize], [4, offset], [2, 0]]);
		return new Blob([...parts, ...directory, end], { type: 'application/zip' });
	};

	globalThis.cbZip = { MAX_FILES, MAX_BYTES, plan, fetchAll, build, safePath };
})();
