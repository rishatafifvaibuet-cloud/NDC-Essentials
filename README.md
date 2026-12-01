# NDC Essentials – Netlify setup

Real admin login + add/edit/delete of questions, notes and sheets. No outside services needed (uses Netlify Functions + Netlify Blobs).

## Deploy (Git method – required, drag-and-drop does NOT run functions)
1. Create a new GitHub repository and upload these 5 files (Add file > Upload files). No folders needed.
2. Netlify → Add new site → Import an existing project → pick the repo. Settings are read from netlify.toml. Deploy.
3. Site configuration → Environment variables → add:
   - ADMIN_USERS = ali:StrongPass1,sara:AnotherPass2   (user:password, separated by commas; passwords must not contain commas)
   - TOKEN_SECRET = a long random string (e.g. run: openssl rand -hex 32)
4. Deploys → Trigger deploy → Deploy site (so the variables take effect).
5. Open your site, scroll to the footer, tap "Admin login".

## Using it
Open any final page (e.g. Quiz Questions > 27 Batch > 1st Year > Round 1), then "+ Add material": title, optional text, optional file (PDF, image, Word, text; max 5 MB).
Edit and Delete buttons appear on each item. Students see everything read-only.

## Notes
- Passwords live only in Netlify environment variables, never in the page.
- Login lasts 12 hours. Change ADMIN_USERS and redeploy to remove an admin.
- Local test: npm i -g netlify-cli, then run: netlify dev
