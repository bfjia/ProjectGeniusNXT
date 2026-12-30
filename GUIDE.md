# How file sharing works on bfjia.net

This guide explains how to share files on bfjia.net, and how it was all set up. You don't need to know how to code. Only the section on uploading from a program is technical, and you can skip it.

**Never write passwords, keys or tokens in this file.** Keep them in a password manager.

## Contents

1. [The short version](#1-the-short-version)
2. [Share a file](#2-share-a-file)
3. [Organize your files](#3-organize-your-files)
4. [How it fits together](#4-how-it-fits-together)
5. [How it was set up in Cloudflare](#5-how-it-was-set-up-in-cloudflare)
6. [Let someone else in, or remove them](#6-let-someone-else-in-or-remove-them)
7. [Upload from a program](#7-upload-from-a-program)
8. [Change the website itself](#8-change-the-website-itself)
9. [Background photos](#9-background-photos)
10. [When something goes wrong](#10-when-something-goes-wrong)
11. [Costs and backups](#11-costs-and-backups)
12. [What the words mean](#12-what-the-words-mean)

## 1. The short version

There are two places for files:

| Place | Address | Who can see it |
|---|---|---|
| **Public** | https://bfjia.net/content/ | Anyone on the internet |
| **Private** | https://bfjia.net/private/ | Only people you let in, after they sign in |

You add and change files in both places from the private page. Visitors to the public page can only look and download.

## 2. Share a file

1. Open https://bfjia.net/private/ and sign in. Cloudflare asks for your email address and sends you a code to type in.
2. Scroll down to **Upload files**.
3. Under **Section**, choose who can see the file: **Private: only you** or **Public: everyone**.
4. Under **Folder**, type a folder name, or leave it empty for the top level. A folder that doesn't exist yet is created for you.
5. Choose your files, or drag them onto the box. The upload starts right away.
6. When a file says "was added", its name becomes a link. Open it, then copy the address from your browser to share it.

Good to know:

- You can upload up to **10 files at once**, each up to **2 GB**. Whole folders can't be uploaded.
- If a file with that name is already there, the page asks before replacing it. A replaced file can't be brought back.
- A new public file can take about a minute to show up in the public list. Its own link works sooner.
- Anyone with the link to a public file can open it, so don't put anything sensitive in the public section.

### What people see when they open a file

| Kind of file | What happens |
|---|---|
| Markdown (`.md`) | Shown as a formatted page |
| Pictures, PDFs, video, audio, plain text | Opens in the browser |
| Web pages (`.html`) and `.svg` pictures | Opens in the browser, kept separate from the rest of the site for safety |
| Anything else, such as Word or Excel | Downloads |

If a folder has a file called `README.md`, its text is shown under the list of files. That's a handy way to add an introduction.

## 3. Organize your files

All of this is on the private page. The **Private** and **Public** buttons at the top switch between the two places.

| To do this | Do this |
|---|---|
| Make a folder | Select **New folder** and type a name. Visitors don't see a folder until it has a file in it. |
| Rename a file | Select **Move** next to it and change the name at the end. |
| Move one file | Select **Move** next to it and change the folder part. |
| Move several files or folders | Tick their boxes, then select **Move** in the bar above the list. |
| Make a private file public | Move it to a folder under Public. Tick its box and use the bar above the list, because that way asks you to confirm first. |
| Make a public file private | Move it to a folder under Private. People who already downloaded it keep their copy. |
| Delete a file | Select **Delete** next to it. |
| Delete a folder | Select **Delete folder**. The page tells you how many files will go. |
| Download | Tick one or more boxes, then select **Download**. More than one file arrives as a zip, with up to 1,000 files and 500 MB. |
| Find a file | Type part of its name in the search box. It looks at names, not at what's inside the files. |

**Deleting can't be undone.** There is no recycle bin.

To sign out on a shared computer, open https://bfjia.net/cdn-cgi/access/logout.

## 4. How it fits together

Four things work together:

| Part | What it does | Where to find it |
|---|---|---|
| **The website code** | Decides what each page looks like and does | GitHub: `bfjia/ProjectGeniusNXT` |
| **Cloudflare Worker** | Runs the website code and answers every visitor | Cloudflare: Workers & Pages > `projectgeniusnxt` |
| **Cloudflare R2** | Stores the files, like an online drive | Cloudflare: R2 > `bfjia-content` |
| **Cloudflare Access** | Checks who you are before showing the private page | Cloudflare: Zero Trust > Access controls |

When someone opens a public file, the Worker gets it from R2 and sends it to them. When someone opens the private page, Access asks them to sign in first. The Worker then checks that sign-in again before it shows anything.

Inside R2 there are two main folders, `public` and `private`. They match the two places on the website. A third one, `site`, holds the list of background photos. The website makes it by itself.

Your files are **not** on GitHub. GitHub only has the website code.

## 5. How it was set up in Cloudflare

This is already done. You only need it to check a setting or to set it up again. Cloudflare sometimes renames its menus, so the words may differ a little.

### Step 1: Storage (R2)

1. Sign in at https://dash.cloudflare.com.
2. Open **R2** and turn it on. Cloudflare may ask for a payment card, even for free use.
3. Select **Create bucket**. A bucket is one storage space.
4. Name it exactly `bfjia-content`. The website looks for that name.
5. Open the bucket's **Settings** and check that the **Public Development URL** is off and no custom domain is connected.

**Keep that public access off.** It would let people open files straight from storage, private ones included, without signing in. The public page doesn't need it.

### Step 2: Sign-in (Access)

First, make the rule for who can get in:

1. In Cloudflare, open **Zero Trust**, then **Access controls > Policies**.
2. Select **Add a policy**. Name it `Only me` and set **Action** to **Allow**.
3. Add an **Include** rule, choose **Emails**, and type your email address. Don't choose **Everyone** or **Emails ending in**, because those let in other people.
4. Save it.

Then protect the private page with it:

1. Go to **Access controls > Applications** and create a new application of the **self-hosted** kind.
2. Add a public hostname: choose `bfjia.net`, and set the path to `private`.
3. Add the `Only me` policy.
4. Turn on **One-time PIN**, so Cloudflare can email you a sign-in code.
5. Create it.

### Step 3: Connect the website to Access

The website needs two values so it can check sign-ins. They aren't secret.

| Value | Where to find it | Name in the website's settings |
|---|---|---|
| Team domain, like `https://yourname.cloudflareaccess.com` | Zero Trust settings | `ACCESS_TEAM_DOMAIN` |
| AUD tag, a long code | The application's **Additional settings** | `ACCESS_AUD` |

Both are in the file `wrangler.toml` in the website code. If you ever delete the Access application and make a new one, its AUD tag will be different. The private page stays closed until the new one is put in that file.

### Check that it works

1. Open https://bfjia.net/content/. You should see the public files.
2. Open https://bfjia.net/private/ in a private or incognito window. It should ask you to sign in. **If you see files without signing in, something is wrong.** Check step 2 right away.
3. Sign in and upload a small test file, then delete it.

## 6. Let someone else in, or remove them

**To let someone in:** in Zero Trust, open **Access controls > Policies**, edit `Only me`, and add their email address.

They can then do everything you can: see all private files, and upload, move and delete in both sections. There is no "view only" option. To share a single file, it's safer to put it in the public section or send it another way.

**To remove someone:** take their email address out of the same policy. They may stay signed in until their current sign-in runs out. To end it right away, first take them out of the policy, then go to **Team & Resources > Users** in Zero Trust, select their name, and choose **Action > Revoke**. If they knew a key from section 7, delete that key too.

## 7. Upload from a program

*This part is for whoever writes the program.*

There are two ways. Both use a key that can **read, replace and delete everything in both sections**, so treat it like a password. If a key leaks, delete it in Cloudflare and make a new one.

### Way 1: Through the website

**Make a key:**

1. In Zero Trust, go to **Access controls > Service credentials > Service Tokens** and create a token.
2. Save the Client ID and Client Secret in a password manager. The secret is shown only once.
3. Open the application for `bfjia.net/private` and add a second policy. Set its action to **Service Auth**, and include the token you made. Keep the `Only me` policy.

**Send a file:**

```
curl -T report.json \
  -H "CF-Access-Client-Id: <CLIENT_ID>" \
  -H "CF-Access-Client-Secret: <CLIENT_SECRET>" \
  "https://bfjia.net/private/@api/files/public/reports/report.json"
```

- The part after `/files/` says where the file goes. It starts with `public/` or `private/`.
- The body is the file itself, not a form, and the request needs a `Content-Length` header.
- `201` means a new file, and `200` means an old one was replaced. To refuse to replace, add the header `If-None-Match: *`, and you get `412` instead.
- One request can hold up to 100 MB. The top of `worker/content/api.js` describes how to send bigger files in parts, and the other things a program can do.

Cloudflare's protection against bots may block programs. **Security > Events** in Cloudflare shows what blocked a request:

- **Super Bot Fight Mode:** add a custom rule with the **Skip** action for addresses that start with `/private/@api/`.
- **Bot Fight Mode:** it can't be turned off for one address only. Use way 2 instead.

### Way 2: Straight to storage

This doesn't go through the website, so the bot protection doesn't get in the way. It's also the better choice for whole folders.

1. In Cloudflare, open **R2** and find the API tokens page.
2. Create a token with **Object Read & Write**, for the bucket `bfjia-content` only.
3. Save the Access Key ID and Secret Access Key in a password manager.
4. Use any tool that works with S3, such as the AWS command line:

```
aws s3 cp report.json s3://bfjia-content/public/reports/report.json \
  --endpoint-url https://<ACCOUNT_ID>.r2.cloudflarestorage.com
```

Always start the path with `public/` or `private/`. The website doesn't show files stored anywhere else in the bucket.

## 8. Change the website itself

You don't need this to add or change files. It's only for changing how the site looks or works.

- The code is in the folder `D:\OneDrive\ProjectGeniusNXT`, and on GitHub.
- To have Claude or a developer continue the work, point them to that folder. `HANDOVER.md` in it has the technical details, past decisions and open items.
- **Anything pushed to the `main` branch on GitHub goes live by itself**, usually within a few minutes. Look at changes on your own computer first.

### Look at it on your computer

Open PowerShell and run:

```powershell
wsl -e bash /mnt/d/OneDrive/ProjectGeniusNXT/dev/start.sh
```

Then open http://localhost:8788/ for the home page, http://localhost:8788/content/ or http://localhost:8788/private/. Press Ctrl+C in PowerShell to stop it.

This is a practice copy. It has its own files and a pretend sign-in, so nothing you do there changes the real site. It needs WSL and Wrangler, which are already installed on this computer.

### Undo a bad change

1. In Cloudflare, go to **Workers & Pages > projectgeniusnxt > Deployments**.
2. Find the last version that worked, open the menu with three dots next to it, and select **Rollback**.

This brings back the old website code. It doesn't bring back deleted files. The code on GitHub still has the bad change, so fix it there too, or it will go live again with the next push.

## 9. Background photos

The home page and the "page not found" page show a different photo on each visit. The photos come from **Wikimedia Commons**, the free picture library behind Wikipedia. Only its "featured pictures" are used, which its community voted the best.

The subjects were picked to suit the profile page:

| Subject | Why |
|---|---|
| Whales and dolphins, seals and sea lions | The beluga research |
| Jellyfish and corals | Life in the water |
| Lakes, rivers and streams, coasts | The water monitoring projects |
| British Columbia | Home |

Good to know:

- **It runs by itself.** Every 3 hours the website updates one subject, so all of them are renewed once a day. New featured pictures show up without any work from you.
- Only wide (horizontal) photos are used, because they fill the screen better.
- **Keep the credit line,** with the photo's title and the photographer's name. The title links to the photo's page on Wikimedia Commons, which shows its license. On a computer, pointing at the title also shows the license. The licenses ask for this.
- The photos load from Wikimedia, so Wikimedia can see that a visitor opened the page, as Reddit could before.

**No contact is given to Wikimedia.** Wikimedia asks automated visitors for a way to reach their owner, and the site's owner chose not to give one. The photos work without it, but Wikimedia may limit or block the updates without warning. If that happens, the site keeps showing the photos it already has. To give a contact later, put a web page or email address in `WIKIMEDIA_CONTACT` in the file `wrangler.toml`. Anyone who can see the code can see it there.

**To change the subjects,** edit the list at the top of `worker/backgrounds/index.js`. The README has the details.

**To check that it runs,** open **Workers & Pages > projectgeniusnxt** in Cloudflare and look for the cron trigger (the schedule) in its settings. The logs show a line like "Background photos: 30 for lakes" after each run.

## 10. When something goes wrong

| What you see | What to do |
|---|---|
| No sign-in code arrives | Check your spam folder. Then check that you typed the exact address that's in the `Only me` policy. Cloudflare doesn't send a code to other addresses. |
| "Reload the page and sign in again" | Your sign-in ran out. Reload the page. |
| "The private section isn't set up yet" | `ACCESS_TEAM_DOMAIN` or `ACCESS_AUD` is missing. See section 5, step 3. |
| "You need to sign in to see this", even after signing in | The AUD tag or team domain is probably wrong. See section 5, step 3. |
| "Content isn't set up yet" | The website isn't connected to its storage. Check that the bucket `bfjia-content` exists. |
| A new public file isn't in the list | Wait a minute, then reload the page. |
| "Too many requests in a short time" | Wait as long as the message says, then try again. |
| "Performing security verification" | This is Cloudflare checking for bots. It should pass by itself in a normal browser. |
| A change to the site didn't go live | In Cloudflare, open **Workers & Pages > projectgeniusnxt > Deployments** and look at the build history for a failed build. |
| The page looks old after a change | Press Ctrl+F5. |
| The home page has a plain dark background | The photo couldn't load. Reload the page. If it keeps happening, Wikimedia may be down or blocked on your network. |

## 11. Costs and backups

**Costs:** each month, R2 includes 10 GB of storage, 1 million changes and 10 million reads for free. Downloads are always free. Above that, storage is about 1.5 US cents per GB each month. Cloudflare Access is free for up to 50 people. Prices can change, so check [R2 pricing](https://developers.cloudflare.com/r2/pricing/).

**Backups:** nothing is backed up automatically, and there are no old versions of files. Keep your own copy of anything important. To save a copy by hand, tick everything on the private page and download it, then do the same under **Public**. For more than 500 MB, do it one folder at a time.

## 12. What the words mean

| Word | Meaning |
|---|---|
| **Access** | The Cloudflare service that asks people to sign in |
| **API** | A way for a program, rather than a person, to use the site |
| **AUD tag** | A code that says which Access application a sign-in is for |
| **Bucket** | One storage space in R2 |
| **Deploy** | Put a new version of the website live |
| **Markdown** | Plain text with simple marks for headings, lists and bold |
| **Policy** | A rule in Access for who can get in |
| **Push** | Send changes in the code to GitHub |
| **R2** | Cloudflare's file storage |
| **Service token** | A sign-in for a program |
| **Worker** | The program at Cloudflare that runs the website |
| **WSL** | Linux running inside Windows, used for the practice copy |
