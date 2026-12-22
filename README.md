# ProjectGeniusNXT (bfjia.net)

Repo for the published bfjia.net website.

---

## How deployment works (Cloudflare Workers)

The site is deployed as a **single Cloudflare Worker** that does two things:

1. **Serves the static site** — `index.html`, `assets/`, `img/`, `images/` at `/` and under.
2. **Proxies the Reddit API** — `GET /api/reddit` returns JSON from Reddit’s EarthPorn API so the home page can show a random background image **without CORS or corsproxy.io**.

### Architecture

```
                    Request
                       │
                       ▼
              ┌────────────────────┐
              │  Cloudflare Worker │
              │  (projectgeniusnxt) │
              └─────────┬──────────┘
                        │
         ┌──────────────┴──────────────┐
         │                             │
    path === /api/reddit           everything else
         │                             │
         ▼                             ▼
  ┌─────────────┐              ┌─────────────┐
  │ Reddit API  │              │   ASSETS    │
  │ (server-side│              │ (static site│
  │  fetch)     │              │  from KV)   │
  └─────────────┘              └─────────────┘
         │                             │
         ▼                             ▼
  JSON response              index.html, CSS,
  to browser                 JS, images, etc.
```

- **Worker runs first** on every request (`run_worker_first = true` in `wrangler.toml`).
- **`/api/reddit`** → Worker fetches `https://www.reddit.com/r/EarthPorn/top/.json?sort=top&t=week` on the server and returns the JSON. No browser CORS.
- **All other paths** → Worker forwards the request to the **ASSETS** binding, which serves files from the uploaded static directory (e.g. `/` → `index.html`, `/assets/css/main.css`, `/img/...`, `/images/...`).

### Config files

| File | Role |
|------|------|
| **`wrangler.toml`** | Worker name, entry script (`worker/index.js`), and `[assets]`: directory `"."`, binding `ASSETS`, `run_worker_first = true`. |
| **`worker/index.js`** | Request handler: `/api/reddit` → Reddit proxy; else → `env.ASSETS.fetch(request)`. |
| **`.assetsignore`** | Excludes from upload: `worker/`, `wrangler.toml`, `orig/`, other HTML, PDFs, etc. Only what the home page needs is deployed. |

### Deploy

From the project root:

```bash
npx wrangler deploy
```

- **Wrangler** uploads the Worker script and the static assets (respecting `.assetsignore`).
- The live app is at: `https://projectgeniusnxt.<your-account-subdomain>.workers.dev/`.

### Serve locally

From the project root:

```bash
dev/start.sh
```

- Starts the Worker on **http://localhost:8788** with everything kept on this computer: other sites are blocked, R2 is simulated (in `dev/.wrangler`), and `/private` has a pretend sign-in. See `dev/worker.js`.
- `npx wrangler dev` also works, on http://localhost:8787, but it lets requests to Reddit and Google Fonts through and keeps `/private` closed.
- Tests: `node --test dev/content.test.mjs`. They need no server or packages.
- Uses the same `.assetsignore`, so `profile.html`, `files/`, etc. are not served. To test the profile page and `files/project.tsv` locally, temporarily remove `profile.html` and `files/` from `.assetsignore`, or run a separate static server (e.g. `npx serve .`) and open `http://localhost:3000/profile.html` when working on that page.

### Shared files (`/content` and `/private`)

Files live in the R2 bucket `bfjia-content`, not in this repo. For a plain-language guide to using it and setting it up, see [GUIDE.md](GUIDE.md).

| Address | Bucket folder | Who can see it |
|---|---|---|
| `/content/` | `public/` | Everyone |
| `/private/` | `private/` | Only people Cloudflare Access lets in. Uploading (up to 10 files at once, no folders), moving and deleting files, and making and deleting folders, are here too. |

- Code: `worker/content/`. Markdown is converted by `worker/content/markdown.js`, with no packages.
- `/private` stays closed until `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` are filled in in `wrangler.toml`. They come from an Access application for `bfjia.net/private`.
- The bucket has to exist before deploying. Leave its own public access (r2.dev or custom domain) off, or private files would be readable there.
- Tick files and folders to download them, on both pages. More than one file comes as a zip, which the browser makes itself (`assets/js/zip.js`), so the Worker only sends the files. One zip holds up to 1,000 files and 500 MB.
- Signed in, ticked files and folders can also be moved. A move never replaces a file, and the page asks before it makes private files public.
- R2 has no real folders. One made with “New folder” is kept by an empty object whose key ends in `/`, which is never listed as a file. Visitors don’t see empty folders.
- HTML and SVG files run in a browser sandbox, apart from the rest of the site.
- Scripts can upload with an Access service token: `curl -T file.pdf -H "CF-Access-Client-Id: …" -H "CF-Access-Client-Secret: …" https://bfjia.net/private/@api/files/public/file.pdf`

### Custom domain (e.g. bfjia.net)

1. In **Cloudflare Dashboard** → your zone (e.g. `bfjia.net`) → **Workers Routes**.
2. **Add route**: Route `*bfjia.net/*` (or `bfjia.net/*`) → Worker **projectgeniusnxt**.
3. The same Worker then serves the site and `/api/reddit` on your domain; `index.html`’s `fetch('/api/reddit')` stays same-origin.

### What gets deployed

- **Included (static assets):** `index.html`, `assets/`, `img/`, `images/` (and anything not in `.assetsignore`).
- **Excluded (via `.assetsignore`):** `worker/` source, `wrangler.toml`, `orig/`, other HTML pages, `presentations/`, `projects/`, `files/`, etc.

The home page uses only the Reddit proxy; other pages (e.g. profile, presentations) are not part of this Worker deployment.
