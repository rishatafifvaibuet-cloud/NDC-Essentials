# NDC Essentials – Netlify setup

Real admin login + full on-site editing (text, photos, folders, materials) and a bulk-import popup.
No outside services needed (uses Netlify Functions + Netlify Blobs).

## Deploy (Git method – required, drag-and-drop does NOT run functions)
1. Create a new GitHub repository and upload these 5 files (Add file > Upload files). No folders needed:
   `index.html`, `api.mjs`, `package.json`, `netlify.toml`, `README.md`
2. Netlify → Add new site → Import an existing project → pick the repo. Settings are read from netlify.toml. Deploy.
3. Site configuration → Environment variables → add:
   - ADMIN_USERS = ali:StrongPass1,sara:AnotherPass2   (user:password, separated by commas; passwords must not contain commas)
   - TOKEN_SECRET = a long random string (e.g. run: openssl rand -hex 32)
4. Deploys → Trigger deploy → Deploy site (so the variables take effect).
5. Open your site, scroll to the footer, tap "Admin login".

Updating from the old version: just replace `index.html`, `api.mjs` and `README.md` in your repo. `package.json` and `netlify.toml` are unchanged. All your existing materials are kept.

## Logging in
- Tick **Keep me logged in** to stay signed in for 30 days on that device (it renews itself every time you open the site). Leave it unticked to be signed out after 12 hours / when the tab closes.
- You get a welcome message after signing in. Edit mode turns on automatically.

## Editing (admin only)
A floating button in the bottom-right corner:
- **Edit / Done** – switches edit mode on and off (turn it off to preview the site as a student sees it).
- **Bulk import** – opens the import popup.
- **Logout**

In edit mode:
- **Any text** (title, subtitles, stats, buttons, footer…) – tap it, change it, Save. "Reset to original" is in the popup.
- **Photos** (logo in the top bar and on the home page) – tap the photo, choose a new one.
- **Sections and folders** (Quiz Questions, batches, years, rounds, subjects, papers…) – every card has ✎ (rename) and 🗑 (remove) in its corner. "＋ Add folder / Add section" tiles let you add new ones (type several names, one per line).
  - Removing a built-in folder only hides it. Bring it back from the "Removed" row.
  - Removing a folder you added yourself deletes it and its materials for good (you are asked first).
  - Renaming never loses materials.
- **Smart Habits** – edit, remove or add habit cards.
- **Materials** – ✎ / 🗑 in the corner of each item. In the edit popup you can change the title, text, links, replace the file, or tick "Remove this file". Big photos are shrunk automatically to fit the 5 MB limit.

## Bulk import
Open it from the corner button. Two ways in:
1. **Google Drive folder** – paste a public folder link, pick where it should go, tap *Read folder*.
2. **Paste a list** – `Path | Title | link link` per line (or just `Title | link` and use the destination picker).

Then review: items are grouped by destination, you can fix titles, untick or remove rows, and see what is ready / already there (duplicates skipped) / needs attention. Folders that don't exist yet can be created automatically (marked NEW). Nothing is saved until you tap Import.

## Notes
- Passwords live only in Netlify environment variables, never in the page.
- Change ADMIN_USERS and redeploy to remove an admin.
- Local test: npm i -g netlify-cli, then run: netlify dev
