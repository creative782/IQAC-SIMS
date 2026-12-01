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
3. In Vercel **Settings → Environment Variables**, add `IQAC_ADMIN_SETUP_CODE` and `IQAC_FACULTY_INVITE_CODE` in Production. Use two different random secrets of at least 16 characters. Redeploy after saving the variables.
4. Open the production URL and choose **Admin → New here? Create an account**. Enter your email, a password of at least 12 characters, and the admin setup code. Browser signup can create the first admin only.
5. Share the faculty invite code with authorized staff. They can choose **Faculty → New here? Create an account**. Remove or rotate the faculty invite code and redeploy when you want to close signup or issue a new code.

Each signup option is disabled until its code is configured. The terminal `add-user` command remains available for additional admin accounts. To use it against the hosted database, install the PostgreSQL driver with `python -m pip install "psycopg[binary]>=3.2,<4"`, then set `DATABASE_URL` in your terminal to the same database connection string.

When `DATABASE_URL` is set, all records and sessions use PostgreSQL. Local operation without that variable continues to use SQLite. You can use the legacy JSON import command with `DATABASE_URL` set to import v0.2 data into a new empty hosted register.
