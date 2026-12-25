# Deploying Mirro on shared hosting (Hostinger or similar)

Needs PHP 8.3, MySQL/MariaDB and an HTTPS (sub)domain. No SSH, Node or Composer is needed on the host.

1. **Get the package:** download `mirro-hostinger.zip` from the `hostinger-package` branch of this
   repository (or build it yourself with `./deploy/build-hostinger.sh`).
2. **PHP version:** in hPanel, set PHP to 8.3 for the website.
3. **Database:** in hPanel > Databases > MySQL, create a database and a user. Note the database
   name, user and password (Hostinger adds a prefix such as `u123456789_`).
4. **Upload:** open File Manager, go to the folder of the domain or subdomain you will use
   (for example `public_html`, or the subdomain's folder), upload the zip and **Extract** it there.
   The folder should now contain `.htaccess`, `app`, `public`, `vendor` and so on.
5. **Settings:** in that folder, copy `.env.example` to `.env` and edit it:
   - `APP_URL=https://your-domain`
   - `DB_HOST=localhost` (or what hPanel shows), `DB_DATABASE`, `DB_USERNAME`, `DB_PASSWORD`
   - `EVAL_HOOKS=true`
   - `LLM_API_KEY` (and `LLM_BASE_URL`, `LLM_MODEL` if not OpenAI)
   - `INSTALL_KEY=` a long random text, for example 30 letters and digits
6. **Install:** open `https://your-domain/api/install/<your INSTALL_KEY>` once. It creates the app
   key and the tables, and shows "Done".
7. **Lock it:** edit `.env` again and empty `INSTALL_KEY=`.
8. **Check:**
   ```bash
   curl -s -X POST https://your-domain/api/eval/session   # returns a board and four role tokens
   ```
   Then open the site in two browsers, create two accounts, share a board and edit together.

**Updating later:** upload the new zip and extract it over the old files, keeping your `.env`.
If a release adds tables, set `INSTALL_KEY` again and open the install link once more.
