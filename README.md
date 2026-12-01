# IQAC SIMS

A white-theme programme file register for IQAC staff. Admins manage programme records, hard and soft copy checklists, physical labels, requests, loans, reports, and activity. Faculty find programme files and track their own requests. The server enforces account roles and keeps the shared register in SQLite locally or PostgreSQL on Vercel.

## Run locally

Python 3.11 or newer is required. From this folder:

```sh
python app.py add-user admin admin@example.com
python app.py add-user faculty faculty@example.com
python app.py
```

Enter a distinct password when prompted for each account. Open http://127.0.0.1:8000 and select the matching sign-in type. Repeat the faculty command for each faculty member. There are no pre-created accounts.

## Existing records

In the original v0.2 page and browser profile, use the browser developer console to download the old records:

```js
const file = new Blob([localStorage.getItem("iqac-desk-programs") || "[]"], {type:"application/json"});
const link = document.createElement("a");
link.href = URL.createObjectURL(file);
link.download = "records.json";
link.click();
```

Then run `python app.py import-legacy records.json` once against an empty register. The import retains programme details and checklist marks and assigns a permanent file ID to each record. Assign physical locations in the Files view. Keep the source JSON private.

## Shared deployment

Use a Python WSGI host with HTTPS and a persistent disk. Run the WSGI entry point `app:application` with a production WSGI server such as Gunicorn. Set `IQAC_DB` to an absolute path on the persistent disk, and set `IQAC_SECURE_COOKIE=1` for HTTPS. Create users with the same database path. Back up the database and use host-side sign-in throttling. The included development server binds to localhost. GitHub stores the source, while a Python host runs sign-in and the shared database.

The app registers files and tracks their status and shelf location. Actual document attachments are managed separately.

## Deploy on Vercel

1. Import `creative782/IQAC-SIMS` from GitHub in Vercel. Use the Flask preset and the repository root. The project config selects `index:app`.
2. Connect a PostgreSQL database such as Neon from Vercel Marketplace. Make sure its connection string is available to the project as the secret environment variable `DATABASE_URL` for Production, then deploy or redeploy. Use a separate database for Preview if you enable that environment.
3. On your own computer, clone the repo and install the database driver with `python -m pip install "psycopg[binary]>=3.2,<4"`. Set `DATABASE_URL` in that terminal to the same PostgreSQL connection string. Treat it like a password. Run the account commands from **Run locally** against that database. The CLI prompts for passwords and the deployed app uses those same accounts.
4. Open the production deployment URL from the Vercel dashboard and sign in.

When `DATABASE_URL` is set, all records and sessions use PostgreSQL. Local operation without that variable continues to use SQLite. You can use the legacy JSON import command with `DATABASE_URL` set to import v0.2 data into a new empty hosted register.
