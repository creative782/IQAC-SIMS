# IQAC SIMS

A white-theme programme file register for IQAC staff. Admins manage programme records, hard and soft copy checklists, physical labels, requests, loans, reports, and activity. Faculty find programme files and track their own requests. The server enforces account roles and keeps the shared register in SQLite locally or PostgreSQL on Vercel.

## Run locally

Python 3.11 or newer is required. From this folder:

```sh
python app.py add-user admin admin@example.com
python app.py add-user faculty faculty@example.com
python app.py
```

Enter a distinct password when prompted for each account. For local admin testing, set `IQAC_PASSKEY_ORIGIN=http://localhost:8000`, then open http://localhost:8000 and select Admin. Use the one-time setup code printed by the admin creation command. Repeat the faculty command for each faculty member. There are no pre-created accounts.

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
3. Keep `IQAC_FACULTY_INVITE_CODE` in Production to allow faculty signup. Use a random secret of at least 16 characters.
4. Sign in with your existing admin email and password. On the first sign-in, enter the existing `IQAC_ADMIN_SETUP_CODE` and register a passkey on your device. The default passkey origin is `https://iqac-sims.vercel.app`. If you use a different production domain, set `IQAC_PASSKEY_ORIGIN` to its exact HTTPS origin before enrolling.
5. In **Faculty Accounts**, add a backup passkey on another device. Grant admin access to named faculty accounts and share each one-time enrollment code privately. New browser signups are faculty only.
6. Faculty can request password resets on the sign-in page. In **Faculty Accounts**, an admin can issue a one-time link valid for 30 minutes and share it privately. A completed reset ends the faculty member's existing sessions.

For a new database, create the first admin with the terminal `add-user admin` command. Install the database driver with `python -m pip install "psycopg[binary]>=3.2,<4"`, then set `DATABASE_URL` in your terminal to the database connection string. The command prints the one-time admin passkey setup code. Keep this value private. Existing production admins who have not enrolled can use the environment setup code until the first admin passkey is registered.


When `DATABASE_URL` is set, all records and sessions use PostgreSQL. Local operation without that variable continues to use SQLite. You can use the legacy JSON import command with `DATABASE_URL` set to import v0.2 data into a new empty hosted register.

## Return reminder emails

The production Vercel cron is scheduled daily for 9:00 AM India time. It emails borrowers once when an active physical checkout is due the following day. Returned files and reservations are excluded.

Add these Vercel **Production** environment variables and redeploy:

- `CRON_SECRET`: a random secret to authenticate the scheduled request.
- `RESEND_API_KEY`: a sending key from your Resend account.
- `IQAC_REMINDER_FROM`: a sender address on your verified Resend domain, for example `IQAC SIMS <iqac@example.edu>`.

Check the production cron logs after the first scheduled run. A 503 means sending configuration is missing. A 502 indicates one or more provider errors. If needed, rerun the job on the same day. The delivery log and per-loan idempotency key protect successful reminders from repeats.

## Physical files and programmes

Use **Racks → Register file** to assign a physical file label and rack. In **Programmes → Add programme**, choose that file or leave the programme unlinked. A physical file can contain multiple programmes. Loans, printed labels, and return reminders use the physical file ID. Documentation checklists, Drive links, and reports use the programme ID.

On upgrade, each existing active programme receives a separate physical file with its old rack assignment. Existing loans and reservations are carried over to those files. Previously deleted programmes retain their request history and can be linked to a file if restored. Existing active programmes can be relinked to a shared physical file without transferring any old loans or requests.

## Programme reports

Open a programme and select **Manage report**. The admin can create from the supplied A4 Word template or upload an existing DOCX/PDF, save a private draft, prepare a PDF preview, and explicitly approve the preview before publishing. Faculty can view and download the published PDF. An uploaded PDF can be paired with a matching Word file. Published reports stay visible during revisions.

- Create a **private** Vercel Blob store and connect it to the IQAC SIMS project in Production. Keep Vercel’s default OIDC connection (`BLOB_STORE_ID` and Vercel’s runtime-issued token). Existing connections using `BLOB_READ_WRITE_TOKEN` continue to work. Redeploy after connecting. Report binaries use that store. The database holds report references and publication records.
- Reports created from the college template render directly as A4 PDFs with the template letterhead. Automatic conversion for uploaded Word files uses a temporary Vercel Sandbox authenticated with project OIDC. The converter installs LibreOffice, disables outbound networking, and converts the draft before destroying the sandbox. It can take a few minutes and counts towards Vercel Sandbox usage. For an optional college-approved Gotenberg override, set `IQAC_REPORT_CONVERTER_URL` to its HTTPS base URL and `IQAC_REPORT_CONVERTER_AUTH` to its complete Authorization header. PDF uploads can be reviewed and published without invoking conversion.
- Redeploy after setting the Production variables. Uploads are limited to 4 MB per attachment and eight geo-tagged photos. Images can be JPG or PNG. Finished reports use the template's page setup.
- For local testing, set `IQAC_REPORT_LOCAL_DIR` to a writable directory outside the source tree and install LibreOffice so `soffice` is on the PATH. Production always uses private Blob storage.

If the converter is unavailable, use **Prepare Word draft → Download Word draft**. In Word, save the reviewed copy as a PDF, then attach it under **Matching PDF report** in the same IQAC SIMS draft. Use **Prepare PDF preview → Approve & publish**. If you edit the Word file offline, use **Upload existing report** to attach the edited Word file and its matching PDF.

### Google Drive copies

Paste the Google Drive folder's share link into the programme's **Google Drive link** field. Once connected, publishing a report copies the approved PDF and any Word file to that folder. The site's published report remains available if Drive upload fails. In **Manage report**, admins can upload previously published reports or retry failed uploads. Faculty use the programme's existing folder link, and Google Drive controls access to the copies. Each published revision has its own filenames. Deleting a report in IQAC SIMS leaves its Drive copies in place.

1. In [Google Cloud Console](https://console.cloud.google.com/), enable **Google Drive API** and create an OAuth **Web application** client. Add `https://developers.google.com/oauthplayground` as an authorized redirect URI. If available, set the consent audience to **Internal** for the college's Workspace organization. External apps in **Testing** receive Drive refresh tokens that expire after seven days.
2. In [OAuth 2.0 Playground](https://developers.google.com/oauthplayground/), open the gear menu, enable **Use your own OAuth credentials**, and enter the client ID and secret. Authorize `https://www.googleapis.com/auth/drive` using the college account that can add files to the linked folders. Exchange the authorization code for tokens and copy the **refresh token**.
3. In Vercel, add the three Production environment variables below and redeploy. Use a college-managed account with access to the programme folders.

   | Vercel variable | Value |
   | --- | --- |
   | `IQAC_DRIVE_CLIENT_ID` | Google OAuth client ID |
   | `IQAC_DRIVE_CLIENT_SECRET` | Google OAuth client secret |
   | `IQAC_DRIVE_REFRESH_TOKEN` | Refresh token from OAuth Playground |
