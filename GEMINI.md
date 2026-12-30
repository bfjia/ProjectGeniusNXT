# bfjia.net — Project Instructions

Personal website, served by one Cloudflare Worker. **Before changing anything, read [HANDOVER.md](HANDOVER.md)**: how it works, how to run and deploy it, past decisions and open items. [README.md](README.md) is the short technical reference, and [GUIDE.md](GUIDE.md) is the owner's plain-language guide.

## Rules from the owner

- Work only in `D:\OneDrive\ProjectGeniusNXT` (WSL: `/mnt/d/OneDrive/ProjectGeniusNXT`). Don't step outside it without written permission, even if a script here links elsewhere.
- Keep everything local. Never work in the cloud container.
  - Do all work through Remote Control on `BFJIA-DESKTOP`, in `D:\OneDrive\ProjectGeniusNXT` (WSL: `/mnt/d/OneDrive/ProjectGeniusNXT`). This is a development copy of the site.
  - Keep all files in `D:\OneDrive\ProjectGeniusNXT`. It syncs to OneDrive, which is okay.
  - Never put anything in cloud folders.
  - If `BFJIA-DESKTOP` can't be reached, say so and wait. Do not fall back to the cloud container.
- Run commands in WSL (`/mnt/d/OneDrive/ProjectGeniusNXT`), unless the owner allows otherwise. The tools are installed there.
- Commit and push as you go. **But a push to `main` deploys the live site**, so anything that changes the site needs the owner's review on localhost first. Documentation can go straight out.
- Document everything, especially setup that needs the owner to do something.
- Add no packages without asking. The site has none.

## Commands (in WSL)

```bash
export PATH="$HOME/.nvm/versions/node/v24.16.0/bin:$PATH"  # otherwise npm and npx are the Windows ones
bash dev/start.sh                                          # preview at http://localhost:8788
node --test dev/content.test.mjs dev/backgrounds.test.mjs  # about a second, no server needed
```

## Never

- Run `wrangler deploy`, or change anything in Cloudflare, without the owner asking.
- Put secrets, or the owner's personal details, in the repo or in requests to other sites. `WIKIMEDIA_CONTACT` stays empty.
- Delete `content/` without the owner's OK. See the open items in `HANDOVER.md`.
- Solve the Cloudflare bot check on `bfjia.net`. Ask the owner to look at the live site.

When you change how something works, update `HANDOVER.md`, `README.md`, and `GUIDE.md` in the same commit. Remember that `.assetsignore` is a blocklist—add any new non-public files there.
