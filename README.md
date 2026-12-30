# ProjectGeniusNXT (bfjia.net)

Repo for the published bfjia.net website.

- **Continuing work on it?** Start with [HANDOVER.md](HANDOVER.md): full context, setup, decisions and open items.
- **Using the file pages?** See [GUIDE.md](GUIDE.md).

---

## How deployment works (Cloudflare Workers)

The site is deployed as a **single Cloudflare Worker** that does two things:

1. **Serves the static site** — the home and profile pages, and the other files in this repo that `.assetsignore` doesn’t list.
2. **Answers a few addresses itself** — background photos at `/api/background`, and shared files at `/content/` and `/private/`.

### Architecture

| Request | Who answers |
|---|---|
| `/api/background` | `worker/backgrounds/`: one random photo with its credit, from a list in R2 |
| `/content/`, `/private/` | `worker/content/`: shared files from R2 |
| Everything else | The **ASSETS** binding: static files such as `/` → `index.html` and `/assets/css/main.css` |

The Worker runs first on every request (`run_worker_first = true` in `wrangler.toml`). It also runs on a schedule, to update the photo list.

### Background photos

The home and 404 pages show a random [featured picture](https://commons.wikimedia.org/wiki/Commons:Featured_pictures) from Wikimedia Commons, with its credit. For a plain-language version, see [GUIDE.md](GUIDE.md#9-background-photos).

- **Categories** are at the top of `worker/backgrounds/index.js`. Each has to exist on Commons as `Category:Featured pictures of <name>`. After changing them, run `node dev/update-seed.mjs`, and keep the number of categories × 3 hours in mind: that's how long a full update takes.
- **Schedule:** every 3 hours the Worker updates one category (its newest 50 pictures) and saves the list in R2 at `site/backgrounds.json`. One at a time keeps each run small. If Commons fails, the old list stays. Until a category has been updated, the photos in `worker/backgrounds/seed.js` are used, so nothing has to be set up in R2.
- **Which photos fit:** horizontal (1.3 to 2.4 times as wide as high), at least 1920 pixels wide, JPEG, licensed as CC BY, CC BY-SA, CC0 or public domain, with a short author name, and not of buildings, people or vehicles.
- **Credit:** `assets/js/background.js` shows the title and author. The title links to the photo's Commons page, which states the license, and its tooltip has the license's name and address. CC 4.0 accepts such a link; CC 2.0 to 3.0 also ask for the license's address, which is why it's in the tooltip. Keep all of it.
- **Images** load straight from Wikimedia, which [allows it](https://commons.wikimedia.org/wiki/Commons:Reusing_content_outside_Wikimedia/technical#Hotlinking). Use only its [standard widths](https://www.mediawiki.org/wiki/Common_thumbnail_sizes); others are strictly limited. If three photos in a row fail to load, the page keeps its plain dark background.
- **`WIKIMEDIA_CONTACT`** in `wrangler.toml` is empty on purpose: the owner chose not to give Wikimedia a contact. Its [rules](https://foundation.wikimedia.org/wiki/Policy:Wikimedia_Foundation_User-Agent_Policy) ask automated visitors for a web page or email address, so it may block the updates. The stored photos then stay in use. If it's set, it's sent with each update.
- **Try an update locally:** with `dev/start.sh` running, open http://localhost:8788/cdn-cgi/handler/scheduled. Tests: `node --test dev/backgrounds.test.mjs`.

### Config files

| File | Role |
|------|------|
| **`wrangler.toml`** | Worker name, entry script (`worker/index.js`), and `[assets]`: directory `"."`, binding `ASSETS`, `run_worker_first = true`. |
| **`worker/index.js`** | Request handler: sends each request to the right part, listed above, and runs the photo schedule. |
| **`.assetsignore`** | What is kept off the site: `worker/`, `dev/`, `orig/`, `wrangler.toml`, the guides, etc. **Everything not listed is public**, so add new notes and source folders to it. |

### Deploy

**Pushing to `main` on GitHub deploys the live site.** Look at changes locally first. See [HANDOVER.md](HANDOVER.md#10-deploy-and-roll-back) for the checks before a push, and how to roll back.

It can also be done by hand from the project root, with a Cloudflare login:

```bash
npx wrangler deploy
```

- **Wrangler** uploads the Worker script and the static assets (respecting `.assetsignore`).
- The live app is at: `https://projectgeniusnxt.<your-account-subdomain>.workers.dev/`.

### Serve locally

From the project root, in WSL:

```bash
bash dev/start.sh
```

- Starts the Worker on **http://localhost:8788** with everything kept on this computer: other sites are blocked (except Wikimedia, for the background photos), R2 is simulated (in `dev/.wrangler`), and `/private` has a pretend sign-in. See `dev/worker.js`.
- `npx wrangler dev` also works, on http://localhost:8787, but it lets requests to other sites, such as Google Fonts, through and keeps `/private` closed.
- Tests: `node --test dev/content.test.mjs dev/backgrounds.test.mjs`. They need no server or packages.
- Uses the same `.assetsignore` as the live site. The profile page is at http://localhost:8788/profile.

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

The routes for `bfjia.net` and `www.bfjia.net` are in `wrangler.toml`, so a deploy sets them. To add one by hand:

1. In **Cloudflare Dashboard** → your zone (e.g. `bfjia.net`) → **Workers Routes**.
2. **Add route**: Route `*bfjia.net/*` (or `bfjia.net/*`) → Worker **projectgeniusnxt**.
3. The same Worker then serves the whole site on your domain.

### What gets deployed

- **Included:** everything not in `.assetsignore`: `index.html`, `profile.html`, `assets/`, `img/`, `images/`, `files/`, `projects/`, `presentations/`, `m/`, `caho/`, `company/`, and this README.
- **Excluded (via `.assetsignore`):** `worker/`, `dev/`, `orig/`, `docs/`, `content/`, `wrangler.toml`, `robots.txt`, `*.psd`, `GUIDE.md`, `HANDOVER.md`, `CLAUDE.md`, `GEMINI.md`, etc.
