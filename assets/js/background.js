/**
 * Shows a random Wikimedia Commons photo behind the home and 404 pages, and credits it in
 * #intro-text. Load it after main.js, which adds the .bg element.
 * If no photo loads, the page keeps its plain dark background and its own text.
 */
(function () {
	const TRIES = 3;
	const bg = document.querySelector('#wrapper > .bg');
	const introText = document.getElementById('intro-text');
	if (!bg || !introText) return;

	const load = (src) => new Promise((resolve, reject) => {
		const img = new Image();
		img.onload = resolve;
		img.onerror = reject;
		img.src = src;
	});

	function link(text, href, title) {
		const a = document.createElement('a');
		a.textContent = text;
		a.href = href;
		a.target = '_blank';
		a.rel = 'noopener';
		if (title) a.title = title;
		return a;
	}

	// The licenses ask for the title, the author, and links to the photo's page and the license
	function credit(photo) {
		const title = photo.title.length > 60 ? photo.title.slice(0, 57).trimEnd() + '…' : photo.title;
		const small = document.createElement('small');
		small.style.fontSize = '0.75em';
		small.append(
			link(title, photo.page, photo.title), ' by ', photo.author, ', ',
			photo.licenseUrl ? link(photo.license, photo.licenseUrl) : photo.license,
			', via Wikimedia Commons'
		);
		introText.append(
			// The spaces matter on phones, where the line breaks are hidden
			document.createElement('br'), ' In its place, enjoy this view. ',
			document.createElement('br'), small
		);
	}

	async function show() {
		for (let i = 0; i < TRIES; i++) {
			try {
				const response = await fetch('/api/background');
				if (!response.ok) return;
				const photo = await response.json();
				await load(photo.image);
				bg.style.backgroundImage =
					'url("/images/overlay.png"), ' +
					'linear-gradient(0deg, rgba(0,0,0,0.1), rgba(0,0,0,0.1)), ' +
					`url("${photo.image}")`;
				bg.style.backgroundSize = 'auto, auto, cover';
				bg.style.backgroundPosition = 'center, center, center';
				credit(photo);
				return;
			} catch {
				// Try another photo
			}
		}
	}

	show();
})();
