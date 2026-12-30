# Handover

For a new agent session, or a developer, with no earlier context. Written 2026-12-30, when the last code change was `989c09d`. The rules to follow are in [GEMINI.md](GEMINI.md) and [CLAUDE.md](CLAUDE.md).

Where this file and the code differ, the code is right: fix this file. Statements marked **(unverified)** come from earlier conversations or can only be checked in Cloudflare. No secrets or personal details belong here.

1. [State](#1-state)
2. [How it works](#2-how-it-works)
3. [File map](#3-file-map)
4. [Routes](#4-routes)
5. [Configuration](#5-configuration)
6. [Shared files](#6-shared-files)
7. [Background photos](#7-background-photos)
8. [Local setup from a clean machine](#8-local-setup-from-a-clean-machine)
9. [Tests](#9-tests)
10. [Deploy and roll back](#10-deploy-and-roll-back)
11. [What only the owner can do](#11-what-only-the-owner-can-do)
12. [Decisions and reasons](#12-decisions-and-reasons)
13. [Gotchas](#13-gotchas)
14. [Open items](#14-open-items)
15. [History](#15-history)
16. [What was checked for this file](#16-what-was-checked-for-this-file)

## 1. State

- Everything below is on `main`, pushed, and built to deploy from there. There are no other branches.
- Three areas exist: the static site (home, profile and a few small pages), file sharing (`/content/` and `/private/`), and the background photos on the home and 404 pages.
- No work is half finished. Section 14 lists what was offered or left open.

## 2. How it works

One Cloudflare Worker, `projectgeniusnxt`, answers every request for `bfjia.net` and `www.bfjia.net`.

```
request -> worker/index.js
             redirects (www, /presentations, /about)
             /docs, /content, /private -> worker/content/      -> R2 bucket bfjia-content
             GET /api/background       -> worker/backgrounds/  -> R2 site/backgrounds.json, or seed.js
             anything else             -> ASSETS (files in this repo), then 404.html

cron, every 3 hours -> worker/index.js scheduled() -> Wikimedia Commons API -> R2 site/backgrounds.json
```

- Plain JavaScript modules. No framework, no build step, no `package.json`, no packages. Wrangler is the only tool.
- `run_worker_first = true` sends every request through the Worker, including those for static files.
- Shared files are only in R2, never in git. The website code is only in git.

## 3. File map

| Path | What it is |
|---|---|
| `worker/index.js` | Entry point: redirects, routing, 404 page, `scheduled()` |
| `worker/content/index.js` | Routes for shared files, page headers and CSP, caching, range requests |
| `worker/content/access.js` | Verifies the Cloudflare Access token (JWT, RS256) |
| `worker/content/api.js` | Every change to files. **The comment at the top is the API reference.** |
| `worker/content/store.js` | All R2 access, name rules and limits |
| `worker/content/pages.js` | HTML for the folder, Markdown and message pages |
| `worker/content/markdown.js` | In-house Markdown converter, with allowlists for raw HTML |
| `worker/content/types.js` | Content type, download or open, sandbox for HTML and SVG |
| `worker/backgrounds/index.js` | Photo subjects, filters, scheduled update, `/api/background` |
| `worker/backgrounds/seed.js` | 64 built-in photos, 8 for each subject. Generated: don't edit by hand. |
| `assets/js/content.js` | Browser code for the file pages: search, select, move, delete, upload, download |
| `assets/js/zip.js` | Builds zip files in the browser, without compression |
| `assets/js/background.js` | Loads the photo and its credit on the home and 404 pages |
| `assets/css/content.css` | Styles for the file pages only |
| `assets/css/main.css` | Styles for the home, 404 and profile pages. **Edit this, not the Sass** (section 13). |
| `index.html`, `404.html` | Home page, "page not found" page |
| `profile.html` | Profile page. Reads `files/project.tsv`, `files/presentation.tsv` and `files/about.txt`. |
| `files/`, `projects/`, `presentations/` | Data, project pictures and posters for the profile page |
| `m/`, `caho/`, `company/` | Small standalone pages. `caho/shiny.html` embeds an app from shinyapps.io. |
| `orig/` | The original HTML5 UP template, for reference. Not served. |
| `dev/` | Local preview and tests. Not served. |
| `wrangler.toml`, `.assetsignore` | Live configuration, and what is kept off the site |

On disk but git-ignored: `content/` (section 14), `.wrangler/` and `dev/.wrangler/` (local state), `node_modules/` (empty).

## 4. Routes

| Address | Answer |
|---|---|
| `www.bfjia.net/*` | 301 to `bfjia.net` |
| `/presentations` | 301 to `https://bfjia.net/profile#presentations`. Leaves the local preview, because the host is fixed in the code. |
| `/about` | 301 to `/profile` |
| `/docs/*` | 301 to `/content/docs/*` |
| `/content/…` | Files in `public/`, for everyone. Read-only. |
| `/private/…` | Files in `private/`, signed in only |
| `/private/@public/…` | Files in `public/`, uncached and with buttons to change them |
| `/private/@api/…` | Changes to files (`worker/content/api.js`) |
| `/api/background` | One random photo as JSON, not cached |
| Everything else | Static file, or `404.html` with status 404. `/profile.html` redirects to `/profile`. |

On the file pages:

- `?raw` sends a Markdown file as text. `/content/?index` and `/private/?index` list all files as JSON, for search and downloads.
- `/content/note` redirects to `note.md` if that exists. A folder's `README.md` is shown under its file list.

## 5. Configuration

All of it is in `wrangler.toml`. There are no secrets in the Worker.

| Setting | Value or purpose |
|---|---|
| `routes` | `bfjia.net/*` and `www.bfjia.net/*` |
| `ASSETS` | Static files. The directory is the repo root, minus `.assetsignore`. |
| `CONTENT` | R2 bucket `bfjia-content` |
| `crons` | `0 */3 * * *`. Must match `REFRESH_HOURS` in `worker/backgrounds/index.js`. |
| `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` | From the Access application. Not secret. If either is empty, `/private` answers 503. |
| `WIKIMEDIA_CONTACT` | Empty on purpose (section 12) |

**`.assetsignore` is a blocklist: any new file in the repo is public unless it is listed there.** Add new notes, tests and source folders to it. `GEMINI.md`, `CLAUDE.md`, `HANDOVER.md` and `GUIDE.md` are listed. `README.md` isn't, so it can be read at `/README.md`, which is fine with the owner.

Folders in the bucket:

| Prefix | Purpose |
|---|---|
| `public/` | Shown at `/content/` |
| `private/` | Shown at `/private/` |
| `site/backgrounds.json` | Photo list, written by the schedule. No page shows it. |

## 6. Shared files

**Sign-in is checked twice.** Cloudflare Access stops visitors at `bfjia.net/private`. The Worker then checks the signature, issuer, audience and expiry of the `Cf-Access-Jwt-Assertion` token. This keeps `/private` closed even if Access is switched off or bypassed. Everyone who gets in has full rights to both sections.

**Changes are protected against other sites.** The API refuses a request whose `Origin` isn't the site's own. HTML and SVG files are sent with a CSP sandbox, so a shared page can't act as the signed-in owner.

| Limit | Value | Where |
|---|---|---|
| Files per upload | 10, no folders. Checked in the page only, not the API. | `store.js`, `content.js` |
| File size | 2 GB. Also checked in the page only. | `store.js`, `content.js` |
| One request | 100 MB, a Cloudflare limit. The page sends files over 50 MB in 50 MB parts. | `store.js`, `content.js` |
| Zip download | 1,000 files, 500 MB | `zip.js` |
| Move | 1,000 selected items. Runs in batches of 25 files or 200 MB. | `api.js`, `store.js` |
| Folder delete | Batches of 1,000 files | `store.js` |
| Markdown shown as a page | 2 MB. Larger files are sent as text. | `content/index.js` |

Behavior worth keeping when you change this code:

- **R2 has no folders.** "New folder" stores an empty object whose key ends in `/` (a marker). Markers are never shown as files, and visitors don't see empty folders.
- **R2 has no rename.** A move copies, checks the copy, then deletes the original. It never replaces a file. A move that stopped halfway can be run again.
- **Deletes and moves are count first, act second.** The first request returns `before`, the newest upload time. The next ones skip anything newer, so files added meanwhile are kept.
- **Making private files public** through a multi-item move needs `public: true`, and the page asks first. The single-file Move link does not ask (section 14).
- **The public list is cached for 60 seconds.** Signed-in pages always read fresh. Deleting from the cache only affects one Cloudflare location.
- **Markdown output is cached by content for a week.** Raise `RENDER_VERSION` in `markdown.js` when its output changes.
- **The page's CSP allows only `content.js` and `zip.js`.** A new script has to be added to it in `content/index.js`. Inline scripts don't run.

Uploading from a program (GUIDE.md section 7) is by `PUT` with an Access service token, or straight to R2 with an S3 tool. **Neither was tested with a real key.** The API itself was tested locally.

## 7. Background photos

1. Every 3 hours, `refresh()` updates one of 8 subjects, chosen from the time. All are renewed once a day.
2. It asks Commons for the newest 50 featured pictures in that subject and keeps those that fit: JPEG, at least 1920 px wide, 1.3 to 2.4 times as wide as high, with an accepted license, a short author name, and no buildings, people or vehicles.
3. It replaces that subject in `site/backgrounds.json`. If Commons fails, the old photos stay. A subject with nothing stored uses `seed.js`.
4. `/api/background` picks a subject, then a photo in it, so large subjects don't crowd out small ones. Each Worker instance keeps the list for 10 minutes.
5. The visitor's browser loads the image from Wikimedia. After three failed tries the page keeps its plain dark background.

To change the subjects, edit `CATEGORIES` in `worker/backgrounds/index.js`. Each needs a `Category:Featured pictures of <name>` on Commons. Then run `node dev/update-seed.mjs`, which contacts Wikimedia. If the number of subjects changes, a full round takes that number × 3 hours.

## 8. Local setup from a clean machine

This computer is already set up: Ubuntu 20.04 in WSL, nvm, Node 24.16.0, Wrangler 4.176.2. The steps below are for a new one. They were not run again for this file.

1. **Owner:** in PowerShell, run `wsl --install -d Ubuntu`, restart, and create the Linux user.
2. Install [nvm](https://github.com/nvm-sh/nvm) in WSL, then:

   ```bash
   nvm install 24.16.0
   npm install -g wrangler
   ```

   `dev/start.sh` has this Node version in a path. With another version, load nvm first or change the script.
3. **Owner:** give WSL an SSH key that GitHub accepts for `bfjia/ProjectGeniusNXT`.
4. Get the code. The owner's rules name `D:\OneDrive\ProjectGeniusNXT` as the only folder:

   ```bash
   git clone git@github.com:bfjia/ProjectGeniusNXT.git /mnt/d/OneDrive/ProjectGeniusNXT
   ```

There is no `npm install` for the project, and no Cloudflare login is needed to work locally.

### Run it

```bash
bash dev/start.sh        # http://localhost:8788
bash dev/start.sh 8791   # another port
```

What differs from the live site (`dev/worker.js`):

- `/private` shows a pretend sign-in. Its button sets the cookie `dev_access=1`. The real token check still runs, with a throwaway key. `/dev/sign-out` signs out.
- R2 is simulated in `dev/.wrangler/`. The live bucket is never touched. Delete that folder to start empty.
- Requests to other sites are blocked, except to Wikimedia for the photos. Google Fonts are blocked too, so text looks slightly different.
- The schedule doesn't run by itself. Open http://localhost:8788/cdn-cgi/handler/scheduled to run it once. This contacts Wikimedia.

For scripts, send the cookie:

```bash
curl -T file.txt -H 'Cookie: dev_access=1' http://localhost:8788/private/@api/files/public/file.txt
```

Avoid plain `npx wrangler dev` in the repo root: it doesn't block other sites, and `/private` stays closed.

## 9. Tests

```bash
node --test dev/content.test.mjs dev/backgrounds.test.mjs
```

58 tests, about a second. They use Node's own test runner, an in-memory bucket, and no network.

- `content.test.mjs`: the API and pages through `dev/worker.js` with the real token check, plus zip and upload code from the browser files.
- `backgrounds.test.mjs`: photo filters, schedule, fallbacks and the built-in list.

Not covered: `markdown.js` has no tests of its own, and nothing tests layout. Look at pages in the preview, also at phone size.

## 10. Deploy and roll back

**A push to `main` deploys to bfjia.net**, usually within minutes. Cloudflare builds from GitHub. That connection is set in the Cloudflare dashboard, not in this repo, and its build settings are **(unverified)**.

Before you push:

1. Run the tests, and look at the change in the preview.
2. Get the owner's OK on the localhost version, unless only documentation changed.
3. Check what will go out:

   ```bash
   git fetch origin main
   git status -sb
   git diff --stat origin/main
   ```

   If `main` has diverged, or holds unpushed work you don't know, stop and ask.
4. `git push origin main`, then ask the owner to check the live site.

**To roll back,** the owner uses **Workers & Pages > projectgeniusnxt > Deployments > Rollback** (GUIDE.md section 8). Also run `git revert` on the commit and push, or the next push brings the problem back. A rollback doesn't restore files in R2.

`npx wrangler deploy` also deploys, but needs a Cloudflare login. It isn't the normal way.

## 11. What only the owner can do

GUIDE.md section 5 has the steps for the first three, which were done in December 2026. The GitHub connection is older. No service token or R2 key is known to exist **(unverified)**.

| Task | Needed for |
|---|---|
| Create the R2 bucket `bfjia-content`, with public access off | The Worker, before it can deploy |
| Create the Access policy and the application for `bfjia.net/private` | `/private` |
| Copy the team domain and AUD tag into `wrangler.toml` | `/private`. A new application has a new AUD tag. |
| Connect the GitHub repo to the Worker | Deploys on push |
| Create service tokens or R2 keys (GUIDE.md section 7) | Uploads from a program |
| Look at the live site after a deploy | Claude can't pass the bot check |

That public access to the bucket is off is **(unverified)**. It matters: with it on, private files could be read without signing in.

## 12. Decisions and reasons

The owner made or accepted these. Don't undo them without asking. Some reasons are inferred from the docs and earlier notes.

| Decision | Reason |
|---|---|
| Files in Cloudflare R2, not a GitHub repo | Keep it within Cloudflare. File history wasn't needed. |
| A public and a private section, with uploads behind Access | Share with anyone, but only the owner changes files |
| Address `/content/`, not `/files/` | The site already uses `/files/` for the profile page |
| In-house Markdown converter | The owner didn't want `markdown-it` installed |
| At most 10 files per upload, no folder upload | Large uploads ran into Cloudflare's rate limits |
| Zips made in the browser | Keeps the Worker's work small |
| "/" as the top of the public pages, no "Justin Jia" button there | The owner's design. The other pages keep theirs. |
| Wikimedia Commons, not Reddit | Reddit blocked the requests |
| Horizontal photos, in subjects from the profile page | They fill the screen, and suit the owner's work |
| No contact sent to Wikimedia | The owner's choice. Wikimedia's rules ask for one, so it may block the updates. |
| Credit is only "title by photographer" | Shorter. The license is on the linked page and in the tooltip. |
| Photos with older licenses (CC 2.0 and 3.0) stay | The tooltip has the license's address, which those ask for |
| Images load straight from Wikimedia | Simple, and Wikimedia allows it |
| Home page fits one screen, footer icons in one row on phones | The owner's design |

## 13. Gotchas

- **The Sass is out of date.** `assets/css/main.css` was edited by hand: the styles for `.logo-panel`, `.intro-logo` and `.home-page` exist only there. Compiling `assets/sass/` over it would lose them.
- **`npm` and `npx` in WSL can be the Windows ones.** In a shell that hasn't loaded nvm, `node` is missing and `npx` comes from `/mnt/c`. Set `PATH` as in CLAUDE.md.
- **`dev/start.sh` isn't marked executable in git.** It runs as `dev/start.sh` on the Windows drive, but `bash dev/start.sh` works everywhere.
- **PowerShell mangles quotes passed to `wsl`.** For more than a simple command, write a script file and run that. PowerShell has no `git` on its path here.
- **Git warns about a missing SSH key.** `.git/config` names `~/.ssh/git_id_ed25519`, which doesn't exist. Fetching still works, so ignore the warning.
- **bfjia.net shows bots a check.** `curl` and automated browsers get a challenge page, not the site. This may also block upload scripts.
- **`robots.txt` isn't served**, because `.assetsignore` lists it. The file asks search engines to stay away, but has no effect.
- **The bot check, Access and R2 are not in the local preview.** Problems with them only show on the live site.

## 14. Open items

Waiting on the owner:

- **`content/`** is a clone of the empty repo `ProjectGeniusNXT_Content`, left from the GitHub storage plan. It has no commits. Removing both was offered.
- **Live checks:** the owner saw the photos live on 2026-12-24. Whether the scheduled update works on the live site is **(unverified)**. GUIDE.md section 9 says how to check.

Offered, not answered, and not in the code as of 2026-12-30:

- A link to the home page on the file pages.
- A confirmation when the single-file **Move** makes a private file public.
- An upload key for programs that only reaches `public/`. Today it reaches everything.

Settled on 2026-12-30:

- **The old `docs/` folder** (506 files) is online in the public section, as the owner confirmed. The local copy was deleted with the owner's OK, after checking that it matched git history exactly. To get it back: `git archive 53a8ec1^ docs | tar -x`. Git still ignores `docs/`.
- **`README.md` stays readable on the live site.** The owner doesn't want it hidden.

Known limits:

- R2 keeps no backups and no old versions. Deleting and replacing are final.
- There is no view-only access to the private section.

## 15. History

`git log` has the details. Commits before 2026-12-22 predate the work described here: the home page (Dec 2025), the move to a Worker (Jan 2026, to fix CORS errors with Reddit photos), and the profile, `/m/`, company and presentation parts (Mar to Aug 2026).

| Date | Commits | Change |
|---|---|---|
| 2026-12-22 | `06bf821` | Ignore the `content/` clone |
| | `53a8ec1` | File sharing from R2, local preview, `docs/` out of git |
| | `e848f37`, `dcdf22f` | Access settings. `/private` opens. |
| | `1db2c9a` | 10-file limit, no folder upload, clearer upload errors |
| | `2bf3e9b`, `524bf4e`, `39f5864` | Delete folders, make folders, move several items |
| | `fa2f50b` | Select and download as a zip |
| | `61a1c46`, `8d73cc1` | "/" as the top folder, button removed from the file pages |
| | `dc8362a` | GUIDE.md |
| | `b5a5b0e`, `10153e0` | Photos from Wikimedia Commons, no contact |
| 2026-12-24 | `5b87b77` | Shorter credit, footer icons in one row on phones |
| | `989c09d` | Home page fits one screen |

## 16. What was checked for this file

On 2026-12-30, in WSL:

- **Tests:** all 58 passed.
- **Preview:** started with `dev/start.sh` on port 8791. Checked the routes in section 4 except `www`, which files are kept off the site, a signed-in upload, its public link and its deletion, and one photo update from Wikimedia (36 photos for coasts).
- **Code:** read in full for the Worker, except `markdown.js` and `seed.js`, which were skimmed.

Not checked: the live site, anything in the Cloudflare dashboard, the setup steps for a clean machine, `dev/update-seed.mjs`, uploads with a real key, and `wrangler deploy`.
