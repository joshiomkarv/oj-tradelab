# OJ TradeLab — V2 (Supabase cloud sync)
Personal paper trading PWA for iPhone and desktop. Portfolios are stored in your own free Supabase project and sync between devices where you sign in. Hosted for free on GitHub Pages. No Apple developer account, TestFlight, brokerage, market-data subscription or npm dependencies required.

## What you get
- India account starting with ₹3,00,000 and USA account with $1,000; change either under More > Starting capital.
- Separate balances, positions, prices, trade history, watchlists and journals. No currency conversions.
- Long-only cash orders; shares sized automatically from risk % (default 1%, adjustable per trade and in settings); manual mark updates; stop/target alerts; editable levels; partial and total exits.
- Realized/unrealized P&L, equity history, event-based drawdown, win rate, profit factor, average R per exit, strategy results.
- Full NIFTY 500 (India) and S&P 500 (USA) stock lists built in, with search by symbol, company or sector and a watchlist; import a CSV to add other symbols.
- Google sign-in (the only sign-in option) with name, email and profile picture shown; a server-side allow-list restricts the database to your account; cloud persistence in Supabase PostgreSQL, revision-based conflict protection, sync status, manual refresh, one-time upload of pre-cloud local data.
- Live prices for open positions and the trade form (Yahoo Finance for India/NSE and USA), updated every 30 s, through your own Supabase Edge Function (section 6).
- Offline-installable app shell, five CSV export types, full JSON export. Responsive dark UI.

This is a paper-trading simulator, not a market-data terminal or brokerage. Live quotes can be delayed and are for practice only. It does not automatically execute stops, targets or intraday exits; it has no short sales, leverage, fees, taxes, slippage or exchange calendar. A fill changes the manual mark for the symbol in that portfolio. R-multiple is realized P&L divided by the original risk allocated to the sold shares. Partial sells count as independent exits. The risk limit applies to each new lot; it is not a portfolio-level risk cap. Never treat results as predictions or guaranteed returns.

## 1. How it works (and what is safe to commit)
- The browser talks directly to Supabase's Auth and Data REST APIs (`cloud.js`, no SDK or build step). This works on GitHub Pages because Supabase allows cross-origin requests.
- `supabase-config.js` holds the **project URL and publishable key**. Both are designed to be public and are safe to commit: the key only allows what Row Level Security (RLS) permits. Anonymous requests to `trading_state` are refused.
- **Never** put the `service_role` / `sb_secret_…` key, the database password, or market-data API keys in any frontend file. The app refuses to start if it detects a secret key in `supabase-config.js`.
- Your whole account (both portfolios, journal, watchlists, imported stock lists, equity history) is one JSON document in `public.trading_state.payload`, one row per user.
- Sessions are kept in the browser's localStorage and refresh automatically. You stay signed in until you sign out.

## 2. Supabase setup (one time)
Your project already has the table and policies. For reference, this is the expected schema (do **not** re-run it on a table that already holds data):
```sql
create table public.trading_state (
  user_id uuid primary key references auth.users(id) on delete cascade,
  payload jsonb not null,
  revision integer default 0,
  updated_at timestamptz default now()
);
alter table public.trading_state enable row level security;
create policy "own select" on public.trading_state for select to authenticated using ((select auth.uid()) = user_id);
create policy "own insert" on public.trading_state for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "own update" on public.trading_state for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
```
No DELETE policy is needed: the app never deletes cloud data.

### 2a. Turn off public sign-up (important)
Because the publishable key is public, anyone could otherwise register an account in your project (RLS would still keep them out of your data, but they would use your free quota).
Supabase dashboard > **Authentication > Sign In / Providers** > turn **off** "Allow new users to sign up" > Save. Keep the **Email** provider enabled.

### 2b. Email/password account (optional, not offered by the app)
The app's sign-in screen offers only **Continue with Google** (2b-G). An email/password user is used only by `npm.cmd run check:cloud` for its signed-in checks. To block password sign-in completely, turn off Authentication > Sign In / Providers > **Email** (Google sign-in keeps working).

Skip this if you use Google sign-in (2b-G).
1. Supabase dashboard > **Authentication > Users** > **Add user** > **Create new user**.
2. Enter your email and a strong password. Tick **Auto Confirm User**. Create.
3. If you created the user without Auto Confirm, open the user and confirm the email, or sign-in will fail with "email address is not confirmed".
To change the password later, open your user under Authentication > Users and send a password recovery email or set a new password there. Do not delete the user: its `trading_state` row would be deleted with it.

### 2b-G. Google sign-in (recommended)
The app's only sign-in option is **Continue with Google**. It uses Supabase's OAuth with PKCE: Google returns a one-time code to the app, which exchanges it for a session, so tokens never appear in the address bar. The Google client secret stays in Supabase; nothing secret is in this repository.
1. **Google Cloud** (already done): OAuth client of type *Web application* with Authorized redirect URI `https://vvtwssbakklegyyqtzxu.supabase.co/auth/v1/callback`.
2. **Supabase > Authentication > Sign In / Providers > Google**: enabled with that client ID and secret (already done).
3. **Supabase > Authentication > URL Configuration**:
   - Site URL: your GitHub Pages URL once deployed (e.g. `https://YOUR-USERNAME.github.io/oj-tradelab/`), or `http://localhost:8080` for now.
   - Redirect URLs: add **both** `http://localhost:8080/**` and `https://YOUR-USERNAME.github.io/oj-tradelab/**`.
   If the address you return to is not listed, Supabase silently sends you to the Site URL instead.
4. **Authorize your account on the server** (this is what restricts the database to you):
   1. Sign in once with Google in the app (with "Allow new users to sign up" still on, if your Google account is not a user yet). You will see the setup screen; you can stop there.
   2. Supabase > **SQL Editor**: paste and run `supabase/migrations/20261223000000_allowlist.sql`. It only adds an `allowed_users` table, an `is_allowed()` function and a *restrictive* policy on `trading_state`; RLS and existing data are untouched.
   3. Copy your **Supabase user ID (UID)** from the app: it is shown on the setup screen, and on the "Account not authorized" screen (Copy button). It is the same value as Authentication > Users > your user > User UID. In the SQL Editor (do not commit this), run:
      ```sql
      insert into public.allowed_users (user_id, note)
      values ('PASTE-YOUR-UID-HERE', 'owner')
      on conflict (user_id) do nothing;
      ```
      (Equivalent by email: `select id, 'owner' from auth.users where email = 'YOUR-EMAIL@gmail.com'` in place of `values (...)`.)
   4. Turn **off** "Allow new users to sign up" (2a).
   From now on the database returns no trading data to any account that is not on the list, even if someone obtains a valid session. The app shows "Account not authorized" for such accounts.
   Run the SQL file before the insert (step 2 then 3). If you ever lock yourself out, rerun the insert; data is never deleted.
5. If you already created an email/password user with the same Gmail address, Supabase links the Google identity to it automatically, and the existing portfolio is kept.

### 2c. Optional hardening trigger
The app already sends conditional updates (`revision = expected`). To have the database itself enforce revision increments and server timestamps, run this once in **SQL Editor** (it only adds a trigger; no data is changed):
```sql
create or replace function public.trading_state_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and new.revision is distinct from coalesce(old.revision, 0) + 1 then
    raise exception 'stale revision' using errcode = '40001';
  end if;
  new.updated_at := now();
  return new;
end $$;
create trigger trading_state_guard before insert or update on public.trading_state
for each row execute function public.trading_state_guard();
```

### 2d. Check your project from the terminal
```powershell
npm.cmd run check:cloud
```
Runs anonymous security checks (sign-up disabled, anonymous read/update denied). To also check sign-in, loading, stale-revision rejection and RLS isolation with your account (read-only, no data is changed):
```powershell
$env:OJ_EMAIL="you@example.com"; $env:OJ_PASSWORD="your-password"; npm.cmd run check:cloud; Remove-Item Env:OJ_PASSWORD
```

## 3. Local development (Windows)
Requires Node.js 24+. No `npm install` is needed.
```powershell
npm.cmd test           # trading engine, cloud client and market-data unit tests (uses a local Supabase mock)
npm.cmd run test:e2e   # drives the real UI in headless Edge/Chrome against the mock (optional)
npm.cmd start          # serves the app at http://localhost:8080
npm.cmd run build      # only after editing src/engine.ts or src/csv.ts
```
Open http://localhost:8080 in Edge or Chrome (not `file://`). Stop the server with Ctrl+C.
After changing any runtime file (HTML, CSS, JS, `supabase-config.js`), increment `CACHE` in `sw.js` so installed apps pick up the new version.

## 4. First sign-in and migrating existing local data
1. Start the app and sign in with the account from 2b.
2. If the account has no cloud portfolio yet, a setup screen appears:
   - **Create new cloud portfolio**: India ₹3,00,000 + US $1,000.
   - **Upload local data to cloud (one time)**: shown only when this browser has data from the pre-cloud version. It lists what will be uploaded.
3. The upload is an insert-only operation: if a cloud portfolio already exists, it is refused and the cloud copy is loaded instead. Your local IndexedDB copy is never modified or deleted.
4. Local data belongs to one browser and address. To upload what you entered at `http://localhost:8080`, sign in **there** first, before using the GitHub Pages URL or your iPhone.
5. The old local copy stays in that browser's storage; updates and sign-out never delete it.

## 5. Synchronization behaviour
- Every buy, sell, price update, level edit, journal note, watchlist change, CSV import and settings change is written to Supabase **before** it is shown as saved. If the write fails, the screen keeps the previous state and shows "Not saved: …".
- Each save is conditional on the `revision` this device last loaded and increments it. If another device or tab saved first, the write is rejected, the latest cloud data is loaded and you are asked to repeat the action. A stale device can never overwrite newer data.
- The bar under the market buttons shows sync status and the last successful sync time. **↻ Refresh** loads the latest cloud copy. The app also refreshes automatically when it returns to the foreground or reconnects.
- Writes are online-only. When offline, the status shows "Offline: cloud sync unavailable" and changes are refused (nothing is queued). The app shell still opens offline, but your portfolio needs a connection to load.
- If a request times out after it reached the server, the message says so: tap Refresh to see whether the change was applied before repeating it.

## 6. Live prices
Home shows a **Live prices** panel above your open positions. It updates every 30 s while the app is open on Home (switch off *Auto-update* to update only when you tap **↻ Update**). The trade form also shows the live price as you type a symbol, with **Use as entry**.
- **Equity, market value and open P&L** use the live price. Each position shows *Live · time · source*, the day change and any stop/target hit (stops and targets are alerts, not orders).
- Live prices are **not** written to your cloud data automatically. Tap **Record prices** to save them as marks (one history event). **Update price** still sets a manual price.
- Sources: Yahoo Finance for both markets: India uses NSE prices (`SYMBOL.NS`; enter `SYMBOL.BO` for BSE), USA uses the ticker. No API key is needed. Quotes can be delayed by a few minutes and are for paper trading only.

The prices come from a small Supabase Edge Function, `supabase/functions/quotes/index.ts`. It runs on Supabase's free tier and accepts only signed-in accounts on your allow-list. No key is stored in the frontend.

**Deploy it once**, from this folder in PowerShell:
```
npx supabase login
npx supabase functions deploy quotes --project-ref vvtwssbakklegyyqtzxu --no-verify-jwt
```
`--no-verify-jwt` is safe here because the function checks the session and the allow-list on every request. The built-in gateway check can reject valid sign-ins on projects that use the newer JWT signing keys.
Alternative without the CLI: Dashboard > Edge Functions > Deploy a new function > Via editor. Name it `quotes`, paste `index.ts`, deploy. Then under the function's Details, turn **off** "Verify JWT with legacy secret" and save.

Optional setting (Dashboard > Edge Functions > Secrets, or `npx supabase secrets set NAME=value --project-ref vvtwssbakklegyyqtzxu`):
- `ALLOWED_ORIGINS`: comma-separated web addresses allowed to call the function. The default is `https://joshiomkarv.github.io,http://localhost:8080,http://127.0.0.1:8080`.

Until the function is deployed, the panel says "Live prices are not set up yet" and the app works as before with manual prices.

## 7. Publish to GitHub Pages for $0
The repository is public; your trading data lives in Supabase, not in the repository. The workflow `.github/workflows/pages.yml` runs on every push to `main`: it checks that `engine.js`/`csv.js` match `src/`, scans for secrets, runs the unit tests, assembles `_site/` from the app-shell list in `sw.js` (`npm.cmd run build:site`) and publishes only those files. Tests, sources, SQL and docs stay in the repository but are not served.

**What may be committed:** `supabase-config.js` with the project URL and the `sb_publishable_…` key (both public by design). **Never:** `service_role`/`sb_secret_…` keys, the database password, Google client secret, access tokens, `.env` files, CSV/JSON exports. `.gitignore` excludes these, and `npm.cmd run check:secrets` (also run in CI) fails if any appear.

1. Install Git for Windows: `winget install --id Git.Git -e` (or https://git-scm.com/download/win), then reopen VS Code.
2. Create a free account at https://github.com and a NEW **public** repository named `oj-tradelab` with no README, .gitignore or license (empty).
3. In the VS Code terminal, in the project folder:
   ```powershell
   git init -b main
   git config user.name "Your Name"
   git config user.email "YOUR-GITHUB-NOREPLY-EMAIL"   # GitHub > Settings > Emails > "Keep my email private"
   npm.cmd run check:secrets
   npm.cmd test
   git add .
   git status            # review: no .env, exports or keys other than supabase-config.js
   git commit -m "OJ TradeLab PWA with Supabase cloud sync and Google sign-in"
   git remote add origin https://github.com/YOUR-USERNAME/oj-tradelab.git
   git push -u origin main
   ```
   Git opens a browser window to sign in to GitHub on the first push.
4. Repository > **Settings > Pages > Build and deployment > Source: GitHub Actions**. (Not "Deploy from a branch".)
5. Repository > **Actions** > "Deploy to GitHub Pages": if the first run started before step 4, click **Re-run all jobs**. When it is green, the URL is shown on the run and under Settings > Pages: `https://YOUR-USERNAME.github.io/oj-tradelab/`.
6. **Supabase > Authentication > URL Configuration**:
   - Site URL: `https://YOUR-USERNAME.github.io/oj-tradelab/`
   - Redirect URLs (keep both): `https://YOUR-USERNAME.github.io/oj-tradelab/**` and `http://localhost:8080/**`
   No change is needed in Google Cloud: its redirect URI stays `https://vvtwssbakklegyyqtzxu.supabase.co/auth/v1/callback`. The app always asks Supabase to return to its own folder (`…/oj-tradelab/` or `http://localhost:8080/`).
7. Open the Pages URL, sign in with Google, check More > **App version** matches `sw.js`, and run `npm.cmd run check:cloud` to confirm the database refuses anonymous access.
8. Updates: follow **7a. Releasing an update** below.

Local development is unchanged: `npm.cmd start` serves http://localhost:8080/. To inspect exactly what will be deployed, run `npm.cmd run build:site` and look in `_site/` (ignored by Git).
Official guide: https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages

### 7a. Releasing an update
The release version lives in three places that must agree: `package.json`, `APP_VERSION` in `app.js` and `CACHE` in `sw.js`. One command sets all three:
```powershell
npm.cmd run release -- patch      # 2.6.0 -> 2.6.1  (or: minor, major, or an exact version such as 2.7.0)
npm.cmd test
npm.cmd run test:e2e
git add .
git commit -m "Release 2.6.1: <what changed>"
git push
```
- **Which bump:** `patch` for fixes, `minor` for new features, `major` for big changes.
- **Cache versioning is automatic:** the Pages build adds a hash of all deployed files to the cache name (`oj-tradelab-2.6.1-1a2b3c4d`) and shows it as the build in Settings. Any deploy that changes a file therefore reaches installed apps as an update, even if you forget to bump the version. CI fails if the three versions disagree (`npm.cmd run check:version`).
- **What users see:** the app checks for a new version when it opens, when it comes back to the foreground (iPhone), when it reconnects, every 30 minutes while open, and on **More > App version > Check for updates**. The new version downloads in the background. A **New version available** banner then offers **Update now** or **Later**. Nothing reloads by itself.
- **Update now** waits for any cloud save to finish (and asks you to close an open window first). It keeps unsaved form entries for that tab, switches to the new version, reloads and puts the entries back. The Supabase sign-in (localStorage), IndexedDB and your cloud portfolio are never cleared. Only old `oj-tradelab-*` app caches are deleted.
- **Later**, or closing the app, is fine too: the waiting version is used the next time the app starts with no other tab open.
- **Timing:** GitHub Pages may serve the previous files for up to 10 minutes after a deploy. New files are always fetched past the browser cache, so a check after that shows the update.
- **Upgrading from 2.5 or earlier:** those versions have no banner. The new version takes over in the background and appears the next time the app is opened.
- **Check after a release:** open the site, then More > App version shows the new version and build. On iPhone, open the Home Screen app, tap **Update now** when the banner appears, and check the version.

## 8. Install on your iPhone
1. In Safari, open your GitHub Pages HTTPS URL (not localhost, which points to the iPhone itself).
2. Share > **Add to Home Screen**. If shown, enable Open as Web App. Tap Add.
3. Open TradeLab from the Home Screen and sign in. The installed app keeps its own session, so you may need to sign in once even if you already did in Safari.
   With **Continue with Google**, iOS shows Google's page inside the app and returns to it when done. If iOS instead finishes in Safari and the app says "could not be completed in this window", tap Continue with Google again from the Home Screen app, or use email and password there.
4. Make a small practice trade on the iPhone, then tap ↻ Refresh on the laptop: the trade appears there too.
Apple guide: https://support.apple.com/guide/iphone/open-as-web-app-iphea86e5236/ios

## 9. Sample trade walkthrough
Hypothetical numbers, not quotes or recommendations.
- India > Trade. Enter TCS, entry ₹1,500, stop ₹1,470, target ₹1,560.
- At 1% of ₹3,00,000 the risk budget is ₹3,000, so Shares fills in as 100 (₹1,50,000 cost). Change Risk per trade (%) to resize. Choose strategy and reason, then Execute simulated buy. The message shows cash now ₹1,50,000 and equity ₹3,00,000.
- Home > Update price → ₹1,560: target alert, unrealized P&L ₹6,000. Sell 40 at ₹1,560: cash ₹2,12,400, realized P&L ₹2,400, equity ₹3,06,000.
- US: entry $50 / stop $49 sizes to 10 shares under the 1% rule.
- Journal > note what went well. More > Analytics reports outcomes; CSV exports open in Excel.

## 10. Stock lists and watchlist
The Stocks tab lists every NIFTY 500 stock (India) and S&P 500 stock (USA), with company name and sector. Search by symbol, company or sector. Tap ☆ to add a stock to your watchlist, then **Watchlist only** to see just those, or **Buy** to open the trade form with the symbol filled in.

The lists are app files (`data/nifty500.json` from NSE, `data/sp500.json` from the open S&P 500 constituents dataset). They are cached for offline use and are not copied into your cloud portfolio; only your watchlist and any CSV imports are saved there.

**Refresh the lists** (indices are rebalanced a few times a year):
```powershell
npm.cmd run update:stocks          # downloads both lists, checks them (about 500 valid symbols each) and rewrites data/*.json
git diff --stat data/              # see what changed
npm.cmd run release -- patch
```
Then test and push as in 7a. If NSE blocks the download, save its CSV in a browser and pass the files: `node scripts/update-index-lists.mjs nifty500.csv sp500.csv`.

### Import other symbols
Save constituent data as comma-delimited UTF-8 CSV:
```csv
Symbol,Company Name
RELIANCE,Reliance Industries
TCS,Tata Consultancy Services
```
```csv
Symbol,Security
AAPL,Apple
BRK.B,Berkshire Hathaway
```
Choose the market, Stocks > Import CSV, select the file. Accepted headers include Symbol/Ticker and Name/Company Name/Security. Import merges by uppercase symbol (last duplicate wins); it does not delete previous symbols. 5 MB max. Imported symbols are shown alongside the built-in list and saved to the cloud with the portfolio.

## 11. Protect your data
- Supabase Free projects are paused after a period of inactivity; your data is kept and you can restore the project from the dashboard. Free projects do not include downloadable backups, so export regularly: More > Full JSON backup, plus CSVs. Keep exports private.
- The app never deletes cloud data and has no restore screen yet; keep the JSON file as your record.
- Do not disable RLS or add broad policies on `trading_state`.

## 12. Project files
- `index.html`, `style.css`, `app.js`: screens, styles, interaction, sign-in and sync UI.
- `cloud.js`: Supabase Auth + REST client (Google OAuth PKCE, email sign-in, sessions, allow-list check, load/create/conditional save).
- `supabase/migrations/20261223000000_allowlist.sql`: server-side allow-list (run once in SQL Editor).
- `supabase-config.js`: public project URL and publishable key.
- `data/nifty500.json`, `data/sp500.json`, `scripts/update-index-lists.mjs`: built-in index lists and the script that refreshes them.
- `market-data.js`: price-provider interface and the client for the live-quotes function.
- `supabase/functions/quotes/index.ts`: Edge Function serving live quotes (Yahoo Finance) to allow-listed accounts.
- `src/engine.ts`, `src/csv.ts` → `engine.js`, `csv.js`: trading calculations and import/export (`npm.cmd run build`).
- `db.js`: read access to pre-cloud IndexedDB data for migration/backups.
- `manifest.webmanifest`, `assets/`, `sw.js`: installation and app-shell cache (Supabase responses are never cached).
- `pwa-update.js`: update detection, the New version banner and Update now (keeps sign-in, data and unsaved entries).
- `scripts/release.mjs`: sets the release version in package.json, app.js and sw.js (`npm.cmd run release -- patch`).
- `server.mjs`: local development server.
- `scripts/build-site.mjs`, `scripts/check-secrets.mjs`, `.github/workflows/pages.yml`: GitHub Pages build, secret scan and deployment.
- `tests/`: unit tests, GitHub Pages subfolder test (`site.test.mjs`), Supabase mock (`mock-supabase.mjs`), browser E2E (`e2e.mjs`), live project checks (`live-check.mjs`).

## 13. Troubleshooting
- **Google: returned to the wrong page / stays on the sign-in screen**: add the exact app address to Authentication > URL Configuration > Redirect URLs (2b-G step 3), e.g. `http://localhost:8080/**`.
- **Google: "redirect_uri_mismatch" on Google's page**: the Google Cloud client must list `https://vvtwssbakklegyyqtzxu.supabase.co/auth/v1/callback` exactly.
- **Google: "not registered … sign-ups are disabled"**: the Google account is not yet a Supabase user. Temporarily allow sign-ups, sign in once, add it to the allow-list, then disable sign-ups again.
- **"Account not authorized"**: the signed-in account is not in `public.allowed_users`; run the insert from 2b-G step 4.
- **Google: "could not be completed in this window"**: sign-in was started in one browser/app and finished in another (common with iPhone Home Screen apps). Start it again from the same window.
- **"Incorrect email or password"**: check the user exists under Authentication > Users. Reset the password there if needed.
- **"email address is not confirmed"**: open the user in Authentication > Users and confirm it, or recreate it with Auto Confirm.
- **"Too many attempts"**: Supabase rate limit; wait a minute.
- **"Database permission denied"**: the authenticated role lacks access or a policy is missing. Check section 2's policies. If needed, run `grant select, insert, update on public.trading_state to authenticated;` in SQL Editor.
- **"Cannot reach the cloud" / Offline**: check the connection; if Supabase shows the project as paused, restore it in the dashboard.
- **"changed on another device or tab"**: expected when two sessions edit at once; the latest data is loaded, repeat the action.
- **Setup screen appears although you had data**: you are signed in with a different account, or the old data lives in another browser/address (see section 4).
- **No update banner after a release**: wait about 10 minutes (Pages cache), then tap More > App version > **Check for updates**. If that shows "Up to date" but the build is old, check that the Actions run succeeded. As a last resort, close the app on every device and reopen it while online. Never clear website data to update: it signs you out and removes pre-cloud local data.
- **Blank screen**: use http://localhost:8080 or the HTTPS URL, not `file://`; check the browser console; make sure `supabase-config.js` was uploaded.
- **Buy rejected**: whole-number quantity, prices with at most two decimals, stop < entry < target, and both cash and the risk % must allow the size.
- **"Live prices are not set up yet"**: deploy the `quotes` function (section 6). **"Invalid JWT"/401 right after deploying**: redeploy with `--no-verify-jwt` or turn off Verify JWT for the function. **"Origin not allowed"**: add your app address to `ALLOWED_ORIGINS`. **"Symbol not found"**: use the NSE symbol (e.g. `RELIANCE`, `M&M`) or US ticker (`BRK.B`).
- **Import fails**: comma-delimited CSV with the right headers; not `.xlsx`.

## Verification
`npm.cmd test` covers the trading engine (sizing, buy/sell, partials, P&L, rejections, alerts, capital/risk settings, CSV), the cloud client against a Supabase mock (Google OAuth PKCE exchange, code replay and verifier mismatch, cancelled consent, disabled sign-ups, server allow-list, sign-in errors, persistent sessions, token refresh and expiry, new-account initialization, insert-only creation, save/reload across sessions, revision conflicts, cross-user isolation, offline/timeouts, payload validation) app updates (one version in three files, content-hashed cache names, detect/wait/apply/reload decisions, expiry of saved entries), the market-data interface and the live-quotes function (auth, allow-list, origin and input checks, Yahoo parsing). `npm.cmd run test:e2e` signs in through the real UI in a mobile-sized headless browser and checks setup, trading, reload, conflicts, refresh, offline behaviour, live prices (trade-form quote, live P&L, stop alert, Record prices, setup message), an app update (banner, no automatic reload, Update now, unsaved entries restored, still signed in, localStorage/IndexedDB untouched, old cache removed, no cloud writes), sign-out, migration, cache rules and JavaScript errors. `npm.cmd run check:cloud` checks your real project without changing data.
