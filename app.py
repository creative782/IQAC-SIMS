import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
import sys
import time
from contextlib import closing
from datetime import date, datetime, timedelta, timezone
from getpass import getpass
from http.cookies import SimpleCookie
from pathlib import Path
from urllib.error import URLError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen
from wsgiref.simple_server import make_server

ROOT = Path(__file__).resolve().parent
DB = Path(os.getenv("IQAC_DB", ROOT / "data/iqac.sqlite3"))
CORE = ["Programme Report", "Feedback Form", "Attendance Sheet", "Geotagged Photos", "Programme Poster"]
OPTIONAL = ["Permission / Approval Letter", "Cancellation Letter", "Student Report", "Resource Person Profile", "Invitation Letter"]
TRANSITIONS = {
    "update": {"pending": {"completed", "declined"}},
    "physical": {"pending": {"approved", "declined"}, "approved": {"checked out", "declined"}, "checked out": {"returned"}}
}
SESSION_AGE = 12 * 60 * 60
REMEMBER_AGE = 30 * 24 * 60 * 60
PASSKEY_WINDOW = 300
INDIA_TIME = timezone(timedelta(hours=5, minutes=30))


class PostgresConnection:
    def __init__(self, connection):
        self.connection = connection

    def execute(self, sql, args=()):
        return self.connection.execute(sql.replace("?", "%s"), args)

    def __enter__(self):
        self.connection.__enter__()
        return self

    def __exit__(self, *exc):
        return self.connection.__exit__(*exc)

    def commit(self):
        self.connection.commit()

    def close(self):
        self.connection.close()


def connect():
    url = os.getenv("DATABASE_URL")
    if url:
        import psycopg

        connection = psycopg.connect(url, connect_timeout=10)
        try:
            # Serialize schema initialization across concurrent function instances.
            connection.execute("SELECT pg_advisory_xact_lock(1430876484)")
            setup_tables(connection, "BYTEA")
            connection.commit()
        except BaseException:
            connection.close()
            raise
        return PostgresConnection(connection)

    DB.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(DB, timeout=10)
    setup_tables(db, "BLOB")
    return db


def setup_tables(db, binary_type):
    db.execute(f"CREATE TABLE IF NOT EXISTS users (email TEXT PRIMARY KEY, role TEXT, "
               f"salt {binary_type}, password {binary_type})")
    db.execute("CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, email TEXT, expires BIGINT)")
    db.execute("CREATE TABLE IF NOT EXISTS register (id INTEGER PRIMARY KEY CHECK(id=1), payload TEXT NOT NULL)")

    db.execute("CREATE TABLE IF NOT EXISTS account_profile (email TEXT PRIMARY KEY, "
               "disabled INTEGER NOT NULL DEFAULT 0, last_signin BIGINT, enrollment TEXT)")
    db.execute("CREATE TABLE IF NOT EXISTS admin_sessions (token TEXT PRIMARY KEY, verified BIGINT NOT NULL)")
    db.execute(f"CREATE TABLE IF NOT EXISTS passkeys (id TEXT PRIMARY KEY, email TEXT NOT NULL, "
               f"public_key {binary_type} NOT NULL, sign_count BIGINT NOT NULL)")
    db.execute("CREATE TABLE IF NOT EXISTS passkey_challenges (token TEXT PRIMARY KEY, email TEXT NOT NULL, "
               "challenge TEXT NOT NULL, purpose TEXT NOT NULL, session_token TEXT NOT NULL, expires BIGINT NOT NULL)")
    db.execute("CREATE TABLE IF NOT EXISTS password_resets (email TEXT PRIMARY KEY, requested BIGINT NOT NULL, "
               "token TEXT UNIQUE, expires BIGINT)")
    db.execute("CREATE TABLE IF NOT EXISTS auth_limits (bucket TEXT PRIMARY KEY, attempts INTEGER NOT NULL, "
               "expires BIGINT NOT NULL)")
    db.execute("CREATE TABLE IF NOT EXISTS account_events (email TEXT NOT NULL, actor TEXT NOT NULL, "
               "event TEXT NOT NULL, occurred BIGINT NOT NULL)")

    db.execute("CREATE TABLE IF NOT EXISTS sent_loan_reminders (loan_id TEXT NOT NULL, due TEXT NOT NULL, "
               "sent_at BIGINT NOT NULL, PRIMARY KEY(loan_id,due))")


def lock_register(db):
    if isinstance(db, PostgresConnection):
        db.execute("SELECT pg_advisory_xact_lock(1430876485)")
    else:
        db.execute("BEGIN IMMEDIATE")


def password_digest(password, salt):
    return hashlib.scrypt(password.encode(), salt=salt, n=2**15, r=8, p=1, maxmem=64*1024*1024)


def token_digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


class Problem(Exception):
    def __init__(self, status, message, code=None):
        self.status = status
        self.message = message
        self.code = code


def require(condition, message, status=400):
    if not condition:
        raise Problem(status, message)


def field(data, key, maximum=150, required=True):
    value = data.get(key, "")
    require(isinstance(value, str), f"Enter a valid {key}.")
    value = value.strip()
    require(len(value) <= maximum and (value or not required), f"Enter a valid {key}.")
    return value


def drive_url(data):
    value = field(data, "drive_url", 2048, False)
    if not value:
        return ""
    message = "Enter an HTTPS link from Google Drive or Google Docs."
    require(not re.search(r"[\s\x00-\x1f\x7f\\]", value), message)
    try:
        url = urlsplit(value)
    except ValueError:
        raise Problem(400, message) from None
    require(url.scheme == "https" and url.netloc.lower() in {"drive.google.com", "docs.google.com"}, message)
    return value


def calendar_date(data, key):
    value = field(data, key, 10)
    try:
        require(date.fromisoformat(value).isoformat() == value, f"Enter a valid {key}.")
    except ValueError:
        raise Problem(400, f"Enter a valid {key}.") from None
    return value


def document(name, required=False):
    return {"name": name, "mandatory": required, "hard": False, "soft": False}


def submitted_doc(data, name=None):
    require(isinstance(data, dict), "Invalid document.")
    for key in ("mandatory", "hard", "soft"):
        require(type(data.get(key)) is bool, "Invalid document status.")
    return {"name": name if name is not None else field(data, "name"),
            "mandatory": name is not None or data["mandatory"], "hard": data["hard"], "soft": data["soft"]}


def read_state(db):
    row = db.execute("SELECT payload FROM register WHERE id=1").fetchone()
    state = json.loads(row[0]) if row else {"files": [], "requests": [], "activity": [], "next": 1}
    migrate_physical_files(state)
    return state


def migrate_physical_files(state):
    if "physical_files" in state:
        return
    physical_files = []
    links = {}
    for programme in state["files"]:
        if programme.get("deleted_at"):
            continue
        ident = f"FILE-{len(physical_files) + 1:03}"
        physical_files.append({"id": ident, "name": programme["name"], "rack": programme.get("rack", ""), "version": 1})
        programme["physical_file"] = ident
        links[programme["id"]] = ident
    for request in state["requests"]:
        if request["kind"] == "physical" and request["file"] in links:
            request["physical_file"] = links[request["file"]]
    state["physical_files"] = physical_files
    state["next_physical"] = len(physical_files) + 1


def write_state(db, state):
    db.execute("INSERT INTO register VALUES(1,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",
               (json.dumps(state),))


def find(records, ident):
    item = next((entry for entry in records if entry["id"] == ident), None)
    require(item is not None, "Record not found.", 404)
    return item


def public_state(state, email, role):
    requests = state["requests"]
    active = {r["physical_file"]: r["status"] for r in requests
              if r.get("physical_file") and r["status"] in {"approved", "checked out"}}
    availabilities = {"approved": "Reserved", "checked out": "Checked out"}
    physical_files = {file["id"]: {**file, "availability": availabilities.get(active.get(file["id"]), "Available")}
                      for file in state["physical_files"]}
    programmes = {item["id"]: item for item in state["files"]}
    visible = []
    for item in programmes.values():
        if item.get("deleted_at") and role != "admin":
            continue
        linked = physical_files.get(item.get("physical_file"))
        visible.append({**item, "rack": linked["rack"] if linked else "",
                        "availability": linked["availability"] if linked else "Unlinked"})
    request_views = []
    for request in requests:
        if role != "admin" and request["by"] != email:
            continue
        linked = physical_files.get(request.get("physical_file"))
        programme = programmes.get(request["file"])
        name = linked["name"] if linked else programme["name"] if programme else ""
        request_views.append({**request, "fileName": name})
    return {"files": visible, "physical_files": list(physical_files.values()),
            "user": {"email": email, "role": role}, "requests": request_views,
            "activity": state["activity"] if role == "admin" else []}


def programme_key(programme):
    return tuple(" ".join(programme[key].split()).casefold() for key in ("name", "date", "batch"))


def check_duplicate(files, props, current, confirmed):
    key = programme_key(props)
    if confirmed is True or (current and programme_key(current) == key):
        return
    match = next((item for item in files if item is not current and not item.get("deleted_at")
                  and programme_key(item) == key), None)
    if match:
        raise Problem(409, f"A programme with this name, date, and batch already exists ({match['id']}).",
                      "duplicate_programme")


def apply(state, action, data, email, role):
    migrate_physical_files(state)
    files, requests, physical_files = state["files"], state["requests"], state["physical_files"]
    require(role == ("faculty" if action == "request" else "admin"), "Your role cannot perform this action.", 403)
    now = int(time.time())
    if action in {"register_file", "update_file"}:
        props = {"name": field(data, "name"), "rack": field(data, "rack", 40)}
        if action == "register_file":
            ident = f"FILE-{state['next_physical']:03}"
            state["next_physical"] += 1
            physical_files.append({"id": ident, **props, "version": 1})
            label = "Registered physical file"
        else:
            item = find(physical_files, data.get("id"))
            require(data.get("version") == item["version"], "This file has changed. Reopen it and try again.", 409)
            item.update(props, version=item["version"] + 1)
            ident, label = item["id"], "Updated physical file"
    elif action in {"register", "update"}:
        props = {"name": field(data, "name"), "date": calendar_date(data, "date"), "batch": field(data, "batch")}
        if "physical_file" in data:
            link = field(data, "physical_file", 50, False)
            if link:
                find(physical_files, link)
            props["physical_file"] = link or None
        if "drive_url" in data:
            props["drive_url"] = drive_url(data)
        if action == "register":
            check_duplicate(files, props, None, data.get("allow_duplicate"))
            ident = f"IQAC-{state['next']:03}"
            state["next"] += 1
            files.append({"id": ident, **props, "version": 1,
                          "docs": [document(name, True) for name in CORE] + [document(name) for name in OPTIONAL]})
            label = "Registered programme"
        else:
            item = find(files, data.get("id"))
            require(not item.get("deleted_at"), "Restore this file before updating it.", 409)
            require(data.get("version") == item["version"], "This file has changed. Reopen it and try again.", 409)
            check_duplicate(files, props, item, data.get("allow_duplicate"))
            docs = data.get("docs")
            require(isinstance(docs, list) and len(CORE) <= len(docs) <= 60, "Invalid checklist.")
            item.update(props, version=item["version"] + 1,
                        docs=[submitted_doc(doc, CORE[i] if i < len(CORE) else None) for i, doc in enumerate(docs)])
            ident, label = item["id"], "Updated programme"
    elif action in {"delete", "restore"}:
        item = find(files, data.get("id"))
        ident = item["id"]
        require(data.get("version") == item["version"], "This file has changed. Reopen it and try again.", 409)
        if action == "delete":
            require(not item.get("deleted_at"), "This file is already deleted.", 409)
            require(not any(r["file"] == ident and r["status"] in {"pending", "approved", "checked out"}
                            for r in requests), "Resolve pending requests, reservations, and loans before deleting this file.", 409)
            item["deleted_at"] = now
            label = "Deleted programme"
        else:
            require(item.get("deleted_at"), "This file is already in the register.", 409)
            del item["deleted_at"]
            label = "Restored programme"
        item["version"] += 1
    elif action == "request":
        kind = data.get("kind")
        require(kind in ("update", "physical"), "Choose a request type.")
        programme_id = field(data, "file", 50, kind == "update")
        programme = find(files, programme_id) if programme_id else None
        require(not programme or not programme.get("deleted_at"), "This programme is no longer available.", 404)
        request = {"id": secrets.token_hex(12), "file": programme_id or None, "kind": kind, "by": email,
                   "note": field(data, "note", 1000), "status": "pending", "created": now, "reply": ""}
        ident = programme_id
        if kind == "physical":
            physical_id = field(data, "physical_file", 50, False)
            if programme:
                current = programme.get("physical_file")
                require(current and (not physical_id or physical_id == current),
                        "This programme’s linked file has changed. Reopen it to request the current file.", 409)
                physical_id = current
            ident = find(physical_files, physical_id)["id"]
            request["physical_file"] = ident
            request["pickup"] = calendar_date(data, "pickup")
            request["due"] = calendar_date(data, "due")
            require(request["due"] >= request["pickup"], "Return date must be on or after pickup.")
        requests.append(request)
        label = "Submitted request"
    elif action == "transition":
        request = find(requests, data.get("id"))
        target = field(data, "status", 30)
        require(target in TRANSITIONS[request["kind"]].get(request["status"], set()), "This request has changed.", 409)
        if target == "approved":
            require(not any(r.get("physical_file") == request.get("physical_file") and r["status"] in {"approved", "checked out"}
                            for r in requests), "This file already has an active reservation or loan.", 409)
        reply = field(data, "reply", 1000, False)
        request.update(status=target, reply=reply or request["reply"], updated=now)
        ident, label = request.get("physical_file") or request["file"], f"Request {target}"
    else:
        raise Problem(404, "Action not found.")
    state["activity"].append({"file": ident, "by": email, "action": label, "time": now})


def session_cookie(token="", secure=False, age=0):
    lifetime = "; Max-Age=0" if not token else f"; Max-Age={age}" if age else ""
    return f"iqac_session={token}; Path=/; HttpOnly; SameSite=Strict" + lifetime + ("; Secure" if secure else "")


def start_session(db, email, previous, now, secure, remember=False, administrator=False):
    raw = secrets.token_urlsafe(32)
    digest = token_digest(raw)
    lifetime = REMEMBER_AGE if remember and not administrator else SESSION_AGE
    db.execute("DELETE FROM admin_sessions WHERE token NOT IN (SELECT token FROM sessions WHERE expires>?) OR token=?",
               (now, previous))
    db.execute("DELETE FROM sessions WHERE expires<=? OR token=?", (now, previous))
    db.execute("INSERT INTO sessions VALUES(?,?,?)", (digest, email, now + lifetime))
    if administrator:
        db.execute("INSERT INTO admin_sessions VALUES(?,?)", (digest, now))
    db.execute("INSERT INTO account_profile(email,last_signin) VALUES(?,?) ON CONFLICT(email) "
               "DO UPDATE SET last_signin=excluded.last_signin", (email, now))
    return {"ok": True}, session_cookie(raw, secure, lifetime if remember and not administrator else 0)


def valid_email(data):
    email = field(data, "email", 254).lower()
    require(re.fullmatch(r"[^@\s]+@[^@\s]+", email), "Enter a valid email address.")
    return email


def new_password(data):
    password = field(data, "password", 256)
    weak = {"123456", "12345678", "password", "password1", "qwerty", "abcdef", "123qwe", "111111", "000000"}
    require(len(password) >= 6, "Use a password with at least six characters.")
    require(password.lower() not in weak and len(set(password.lower())) > 1, "Choose a less common password.")
    salt = secrets.token_bytes(16)
    return salt, password_digest(password, salt)


def throttle(db, env, route, identity, now):
    # PostgreSQL-backed limits are shared by all Vercel instances.
    lock_register(db)
    address = env.get("HTTP_X_VERCEL_FORWARDED_FOR", "") if os.getenv("VERCEL") else env.get("REMOTE_ADDR", "")
    address = address.split(",")[0].strip() or "unknown"
    period = now // 900
    limits = [(f"{route}:address:{address}", 60)]
    if identity:
        limits.append((f"{route}:identity:{identity}", 8))
    blocked = False
    db.execute("DELETE FROM auth_limits WHERE expires<=?", (now,))
    for key, limit in limits:
        bucket = token_digest(f"{period}:{key}")
        count = db.execute("INSERT INTO auth_limits VALUES(?,1,?) ON CONFLICT(bucket) "
                           "DO UPDATE SET attempts=auth_limits.attempts+1 RETURNING attempts",
                           (bucket, (period + 1) * 900)).fetchone()[0]
        blocked = blocked or count > limit
    db.commit()
    require(not blocked, "Too many attempts. Try again in a few minutes.", 429)


def signup(db, data):
    require(data.get("role") == "faculty", "New accounts are created as Faculty.", 403)
    expected = os.getenv("IQAC_FACULTY_INVITE_CODE", "")
    require(len(expected) >= 16, "Faculty signup is disabled. Contact your IQAC administrator.", 403)
    code = field(data, "code", 256)
    require(hmac.compare_digest(code.encode(), expected.encode()), "The signup code is incorrect.", 403)
    email = valid_email(data)
    salt, digest = new_password(data)
    inserted = db.execute("INSERT INTO users VALUES(?,?,?,?) ON CONFLICT(email) DO NOTHING",
                          (email, "faculty", salt, digest))
    require(inserted.rowcount == 1, "An account with this email already exists. Sign in instead.", 409)
    return email


def account(db, email):
    return db.execute("SELECT u.role,u.salt,u.password,COALESCE(p.disabled,0),p.enrollment "
                      "FROM users u LEFT JOIN account_profile p ON u.email=p.email WHERE u.email=?", (email,)).fetchone()


def audit(db, email, actor, event, now):
    db.execute("INSERT INTO account_events VALUES(?,?,?,?)", (email, actor, event, now))


def revoke_sessions(db, email):
    db.execute("DELETE FROM passkey_challenges WHERE email=?", (email,))
    db.execute("DELETE FROM admin_sessions WHERE token IN (SELECT token FROM sessions WHERE email=?)", (email,))
    db.execute("DELETE FROM sessions WHERE email=?", (email,))


def passkey_origin():
    origin = os.getenv("IQAC_PASSKEY_ORIGIN", "https://iqac-sims.vercel.app")
    return origin, urlsplit(origin).hostname


def passkey_options(db, email, purpose, session, now):
    import webauthn
    from webauthn.helpers.structs import AuthenticatorSelectionCriteria, PublicKeyCredentialDescriptor, UserVerificationRequirement

    _, rp_id = passkey_origin()
    keys = [PublicKeyCredentialDescriptor(id=webauthn.base64url_to_bytes(row[0]))
            for row in db.execute("SELECT id FROM passkeys WHERE email=?", (email,)).fetchall()]
    if purpose in {"enroll", "backup"}:
        options = webauthn.generate_registration_options(
            rp_id=rp_id, rp_name="IQAC SIMS", user_name=email,
            user_id=hashlib.sha256(email.encode()).digest(), exclude_credentials=keys,
            authenticator_selection=AuthenticatorSelectionCriteria(user_verification=UserVerificationRequirement.REQUIRED))
    else:
        options = webauthn.generate_authentication_options(
            rp_id=rp_id, allow_credentials=keys, user_verification=UserVerificationRequirement.REQUIRED)
    data = json.loads(webauthn.options_to_json(options))
    token = secrets.token_urlsafe(32)
    db.execute("DELETE FROM passkey_challenges WHERE expires<=? OR (email=? AND purpose=? AND session_token=?)",
               (now, email, purpose, session))
    db.execute("INSERT INTO passkey_challenges VALUES(?,?,?,?,?,?)",
               (token_digest(token), email, data["challenge"], purpose, session, now + PASSKEY_WINDOW))
    return {"passkey": purpose, "challengeToken": token, "options": data}


def finish_passkey(db, data, digest, now, secure):
    import webauthn
    from webauthn.helpers import bytes_to_base64url
    from webauthn.helpers.exceptions import WebAuthnException

    lock_register(db)
    challenge_id = token_digest(field(data, "challengeToken", 128))
    row = db.execute("DELETE FROM passkey_challenges WHERE token=? AND expires>? RETURNING "
                     "email,challenge,purpose,session_token", (challenge_id, now)).fetchone()
    require(row, "That verification expired. Try again.", 400)
    email, challenge, purpose, session = row
    user = account(db, email)
    require(user and user[0] == "admin" and not user[3], "Admin access is unavailable.", 403)
    if purpose in {"backup", "confirm"}:
        require(session == digest and db.execute(
            "SELECT 1 FROM sessions WHERE token=? AND email=? AND expires>?", (digest, email, now)).fetchone(),
            "Sign in again.", 401)
    credential = data.get("credential")
    require(isinstance(credential, dict), "Invalid passkey response.")
    origin, rp_id = passkey_origin()
    config = dict(expected_challenge=webauthn.base64url_to_bytes(challenge),
                  expected_rp_id=rp_id, expected_origin=origin, require_user_verification=True)
    try:
        if purpose in {"enroll", "backup"}:
            if purpose == "enroll":
                code = field(data, "setupCode", 256, False)
                expected = os.getenv("IQAC_ADMIN_SETUP_CODE", "")
                has_key = db.execute("SELECT 1 FROM passkeys WHERE email=?", (email,)).fetchone()
                require(not has_key, "A passkey is already registered. Sign in again.", 409)
                other_admin_key = db.execute("SELECT 1 FROM passkeys k JOIN users u ON u.email=k.email "
                                             "WHERE u.role='admin'").fetchone()
                allowed = (hmac.compare_digest(token_digest(code), user[4]) if user[4]
                           else bool(not other_admin_key and len(expected) >= 16
                                     and hmac.compare_digest(code.encode(), expected.encode())))
                require(allowed, "The admin setup code is incorrect or unavailable.", 403)
            verified = webauthn.verify_registration_response(credential=credential, **config)
            credential_id = bytes_to_base64url(verified.credential_id)
            saved = db.execute("INSERT INTO passkeys VALUES(?,?,?,?) ON CONFLICT(id) DO NOTHING",
                               (credential_id, email, verified.credential_public_key, verified.sign_count))
            require(saved.rowcount == 1, "This passkey is already registered.", 409)
            db.execute("UPDATE account_profile SET enrollment=NULL WHERE email=?", (email,))
            audit(db, email, email, "Registered passkey", now)
        else:
            credential_id = field(credential, "id", 1024)
            key = db.execute("SELECT public_key,sign_count FROM passkeys WHERE id=? AND email=?",
                             (credential_id, email)).fetchone()
            require(key, "Use a passkey registered for this account.", 403)
            verified = webauthn.verify_authentication_response(
                credential=credential, credential_public_key=bytes(key[0]), credential_current_sign_count=key[1], **config)
            db.execute("UPDATE passkeys SET sign_count=? WHERE id=?", (verified.new_sign_count, credential_id))
    except (WebAuthnException, ValueError, TypeError, KeyError):
        raise Problem(403, "Passkey verification failed. Start again.") from None
    if purpose == "recover":
        salt, password_hash = new_password(data)
        db.execute("UPDATE users SET salt=?,password=? WHERE email=?", (salt, password_hash, email))
        revoke_sessions(db, email)
        audit(db, email, email, "Recovered admin password using passkey", now)
        return {"ok": True}, session_cookie(secure=secure)
    if purpose in {"backup", "confirm"}:
        db.execute("UPDATE admin_sessions SET verified=? WHERE token=?", (now, digest))
        return {"ok": True}, None
    return start_session(db, email, digest, now, secure, administrator=True)


def account_listing(db):
    rows = db.execute("SELECT u.email,u.role,COALESCE(p.disabled,0),p.last_signin,r.requested,r.expires "
                      "FROM users u LEFT JOIN account_profile p ON u.email=p.email "
                      "LEFT JOIN password_resets r ON u.email=r.email ORDER BY u.email").fetchall()
    events = db.execute("SELECT email,actor,event,occurred FROM account_events ORDER BY occurred DESC LIMIT 100").fetchall()
    return {"accounts": [dict(zip(("email","role","disabled","lastSignIn","requested","resetExpires"), row)) for row in rows],
            "events": [dict(zip(("email","actor","event","time"), row)) for row in events]}


def require_current_access(db, email, role, now, digest):
    session = db.execute("SELECT 1 FROM sessions s JOIN users u ON s.email=u.email "
                         "LEFT JOIN account_profile p ON u.email=p.email "
                         "LEFT JOIN admin_sessions a ON a.token=s.token "
                         "WHERE s.token=? AND s.email=? AND s.expires>? AND u.role=? "
                         "AND COALESCE(p.disabled,0)=0 AND (u.role='faculty' OR a.verified IS NOT NULL)",
                         (digest, email, now, role)).fetchone()
    require(session, "Sign in again to continue.", 401)


def manage_account(db, actor, data, now, digest):
    target = valid_email(data)
    action = field(data, "action", 24)
    lock_register(db)
    require_current_access(db, actor, "admin", now, digest)
    user = account(db, target)
    require(user, "Account not found.", 404)
    role, _, _, disabled, enrollment = user
    payload = {"ok": True}
    if action == "reset":
        require(role == "faculty" and not disabled, "Only active faculty accounts can be reset here.", 403)
        token = secrets.token_urlsafe(32)
        db.execute("INSERT INTO password_resets VALUES(?,?,?,?) ON CONFLICT(email) DO UPDATE SET "
                   "token=excluded.token,expires=excluded.expires", (target, now, token_digest(token), now + 1800))
        payload["resetToken"] = token
        audit(db, target, actor, "Issued faculty password reset", now)
        return payload

    changes = {"grant": ("admin", 0), "revoke": ("faculty", 0),
               "disable": (role, 1), "restore": (role, 0)}
    require(action in changes, "Choose an account action.")
    require(action != "grant" or (role == "faculty" and not disabled), "Select an active faculty account.", 409)
    require(action != "revoke" or role == "admin", "This account is already Faculty.", 409)
    require(action != "disable" or not disabled, "This account is already disabled.", 409)
    require(action != "restore" or disabled, "This account is already active.", 409)
    new_role, new_disabled = changes[action]
    if role == "admin" and not disabled and (new_role != "admin" or new_disabled):
        count = db.execute("SELECT COUNT(*) FROM users u JOIN account_profile p ON u.email=p.email "
                           "WHERE u.role='admin' AND p.disabled=0 AND u.email<>? "
                           "AND EXISTS(SELECT 1 FROM passkeys k WHERE k.email=u.email)", (target,)).fetchone()[0]
        require(count > 0, "Keep at least one other active admin with a registered passkey.", 409)
    if action == "grant":
        code = secrets.token_urlsafe(24)
        payload["setupCode"] = code
        enrollment = token_digest(code)
    if action == "revoke":
        enrollment = None
        db.execute("DELETE FROM passkeys WHERE email=?", (target,))
    db.execute("UPDATE users SET role=? WHERE email=?", (new_role, target))
    db.execute("INSERT INTO account_profile(email,disabled,enrollment) VALUES(?,?,?) ON CONFLICT(email) "
               "DO UPDATE SET disabled=excluded.disabled,enrollment=excluded.enrollment",
               (target, new_disabled, enrollment))
    db.execute("DELETE FROM password_resets WHERE email=?", (target,))
    revoke_sessions(db, target)
    audit(db, target, actor, {"grant":"Granted admin access","revoke":"Revoked admin access",
                           "disable":"Disabled account","restore":"Restored account"}[action], now)
    return payload


def send_loan_reminder(loan, physical_file, sender, api_key):
    due_date = date.fromisoformat(loan["due"])
    origin, _ = passkey_origin()
    content = {
        "from": sender,
        "to": [loan["by"]],
        "subject": f"IQAC SIMS return reminder • {physical_file['id']}",
        "text": (f"The physical file {physical_file['name']} ({physical_file['id']}) is due back "
                 f"on {due_date.strftime('%d %b %Y')}. Please return it to IQAC by that date.\n\n"
                 f"View your requests at {origin}.")
    }
    request = Request("https://api.resend.com/emails", data=json.dumps(content).encode(), headers={
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
        "User-Agent": "IQAC-SIMS/1.0",
        "Idempotency-Key": f"iqac-return/{loan['id']}/{loan['due']}"
    }, method="POST")
    with urlopen(request, timeout=8) as response:
        if not json.load(response).get("id"):
            raise ValueError("Email provider returned no message ID.")


def loan_reminders(env):
    secret = os.getenv("CRON_SECRET", "")
    authorization = env.get("HTTP_AUTHORIZATION", "")
    require(secret and hmac.compare_digest(authorization.encode(), f"Bearer {secret}".encode()),
            "Unauthorized.", 401)
    api_key, sender = os.getenv("RESEND_API_KEY"), os.getenv("IQAC_REMINDER_FROM")
    require(api_key and sender, "Reminder email is not configured.", 503)
    due = (datetime.now(INDIA_TIME).date() + timedelta(days=1)).isoformat()
    with closing(connect()) as db, db:
        state = read_state(db)
        physical_files = {file["id"]: file for file in state["physical_files"]}
        sent = {row[0] for row in db.execute("SELECT loan_id FROM sent_loan_reminders WHERE due=?", (due,)).fetchall()}
    candidates = [loan for loan in state["requests"] if loan["kind"] == "physical" and loan["status"] == "checked out"
                  and loan.get("due") == due and loan.get("physical_file") in physical_files and loan["id"] not in sent]
    success = failures = 0
    for loan in candidates:
        try:
            send_loan_reminder(loan, physical_files[loan["physical_file"]], sender, api_key)
        except (URLError, TimeoutError, ValueError):
            failures += 1
        else:
            with closing(connect()) as db, db:
                db.execute("INSERT INTO sent_loan_reminders VALUES(?,?,?) ON CONFLICT(loan_id,due) DO NOTHING",
                           (loan["id"], due, int(time.time())))
            success += 1
        if len(candidates) > 1:
            time.sleep(0.55)
    require(not failures, f"Reminder run sent {success} email(s); {failures} failed. "
                          "Retry the same day after checking the email provider.", 502)
    return {"sent": success, "due": due}


def api(env, path, method):
    if path == "/api/cron/loan-reminders" and method == "GET":
        return loan_reminders(env), None
    secure = os.getenv("IQAC_SECURE_COOKIE") == "1" or env["wsgi.url_scheme"] == "https"
    token = SimpleCookie(env.get("HTTP_COOKIE", "")).get("iqac_session")
    digest = token_digest(token.value) if token else ""
    now = int(time.time())
    data = {}
    if method == "POST":
        require(env.get("CONTENT_TYPE", "").partition(";")[0] == "application/json", "Expected JSON.", 415)
        length = int(env.get("CONTENT_LENGTH") or 0)
        require(0 < length <= 512_000, "Invalid request size.", 413)
        try:
            data = json.loads(env["wsgi.input"].read(length))
        except (ValueError, UnicodeError):
            raise Problem(400, "Invalid JSON.") from None
        require(isinstance(data, dict), "Expected an object.")
    with closing(connect()) as db, db:
        if method == "POST" and path in {"/api/signup", "/api/login", "/api/forgot", "/api/reset", "/api/admin-recovery", "/api/passkey/finish"}:
            identity = data.get("email")
            throttle(db, env, path, identity.strip().lower()[:254] if isinstance(identity, str) else "", now)
        if path == "/api/signup" and method == "POST":
            email = signup(db, data)
            return start_session(db, email, digest, now, secure, data.get("remember") is True)
        if path == "/api/login" and method == "POST":
            email = valid_email(data)
            password = field(data, "password", 256)
            role = field(data, "role", 10)
            # Verify the password before issuing any admin passkey challenge.
            lock_register(db)
            user = account(db, email)
            candidate = password_digest(password, user[1] if user else bytes(16))
            require(user and hmac.compare_digest(candidate, user[2]) and user[0] == role and not user[3],
                    "Check your email, password and sign-in type.", 401)
            if role == "admin":
                key = db.execute("SELECT 1 FROM passkeys WHERE email=?", (email,)).fetchone()
                return passkey_options(db, email, "login" if key else "enroll", "", now), None
            return start_session(db, email, digest, now, secure, data.get("remember") is True)
        if path == "/api/passkey/finish" and method == "POST":
            return finish_passkey(db, data, digest, now, secure)
        if path == "/api/admin-recovery" and method == "POST":
            email = valid_email(data)
            lock_register(db)
            user = account(db, email)
            require(user and user[0] == "admin" and not user[3] and db.execute(
                "SELECT 1 FROM passkeys WHERE email=?", (email,)).fetchone(),
                "A registered admin passkey is required for recovery.", 403)
            return passkey_options(db, email, "recover", "", now), None
        if path == "/api/forgot" and method == "POST":
            email = valid_email(data)
            lock_register(db)
            user = account(db, email)
            if user and user[0] == "faculty" and not user[3]:
                db.execute("INSERT INTO password_resets(email,requested) VALUES(?,?) "
                           "ON CONFLICT(email) DO NOTHING", (email, now))
            return {"ok": True}, None
        if path == "/api/reset" and method == "POST":
            token = token_digest(field(data, "token", 128))
            lock_register(db)
            row = db.execute("DELETE FROM password_resets WHERE token=? AND expires>? RETURNING email",
                             (token, now)).fetchone()
            require(row, "This reset link expired or has already been used.", 400)
            email = row[0]
            user = account(db, email)
            require(user and user[0] == "faculty" and not user[3], "This reset link is unavailable.", 400)
            salt, password_hash = new_password(data)
            db.execute("UPDATE users SET salt=?,password=? WHERE email=?", (salt, password_hash, email))
            revoke_sessions(db, email)
            audit(db, email, email, "Completed password reset", now)
            return {"ok": True}, session_cookie(secure=secure)
        user = db.execute("SELECT u.email,u.role,a.verified FROM sessions s JOIN users u ON u.email=s.email "
                          "LEFT JOIN account_profile p ON u.email=p.email LEFT JOIN admin_sessions a ON a.token=s.token "
                          "WHERE s.token=? AND s.expires>? AND COALESCE(p.disabled,0)=0 "
                          "AND (u.role='faculty' OR (u.role='admin' AND a.verified IS NOT NULL))",
                          (digest, now)).fetchone()
        require(user, "Sign in to continue.", 401)
        email, role, verified = user
        if path == "/api/logout" and method == "POST":
            db.execute("DELETE FROM passkey_challenges WHERE session_token=?", (digest,))
            db.execute("DELETE FROM admin_sessions WHERE token=?", (digest,))
            db.execute("DELETE FROM sessions WHERE token=?", (digest,))
            return {"ok": True}, session_cookie(secure=secure)
        if path == "/api/state" and method == "GET":
            return public_state(read_state(db), email, role), None
        if path.startswith("/api/accounts") or path == "/api/passkey/start":
            require(role == "admin", "Admin access required.", 403)
            if path == "/api/accounts" and method == "GET":
                return account_listing(db), None
            if path == "/api/passkey/start" and method == "POST":
                purpose = field(data, "purpose", 16)
                require(purpose in {"confirm", "backup"}, "Invalid passkey action.")
                require(purpose != "backup" or now - verified < PASSKEY_WINDOW,
                        "Confirm with your current passkey first.", 428)
                lock_register(db)
                require_current_access(db, email, role, now, digest)
                return passkey_options(db, email, purpose, digest, now), None
            if path == "/api/accounts/action" and method == "POST":
                require(now - verified < PASSKEY_WINDOW, "Confirm with your admin passkey first.", 428)
                return manage_account(db, email, data, now, digest), None
        if path == "/api/action" and method == "POST":
            lock_register(db)
            require_current_access(db, email, role, now, digest)
            state = read_state(db)
            apply(state, data.get("action"), data, email, role)
            write_state(db, state)
            return public_state(state, email, role), None
        raise Problem(404, "Page not found.")


def application(env, start_response):
    path, method = env["PATH_INFO"], env["REQUEST_METHOD"]
    status, cookie = 200, None
    kind = "application/json; charset=utf-8"
    try:
        if path.startswith("/api/"):
            payload, cookie = api(env, path, method)
            body = json.dumps(payload).encode()
        else:
            assets = {"/": ("index.html", "text/html"), "/app.js": ("app.js", "text/javascript"),
                      "/style.css": ("style.css", "text/css"),
                      "/sims-logo.webp": ("sims-logo.webp", "image/webp")}
            require(path in assets and method == "GET", "Page not found.", 404)
            filename, mime = assets[path]
            body = (ROOT / "static" / filename).read_bytes()
            kind = mime if mime.startswith("image/") else mime + "; charset=utf-8"
    except Problem as error:
        status = error.status
        payload = {"error": error.message}
        if error.code:
            payload["code"] = error.code
        body = json.dumps(payload).encode()
    from http import HTTPStatus
    headers = [("Content-Type", kind), ("Content-Length", str(len(body))), ("Cache-Control", "no-store"),
               ("X-Content-Type-Options", "nosniff"), ("Referrer-Policy", "same-origin"),
               ("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")]
    if cookie:
        headers.append(("Set-Cookie", cookie))
    start_response(f"{status} {HTTPStatus(status).phrase}", headers)
    return [body]


def import_legacy(path):
    records = json.loads(Path(path).read_text())
    require(isinstance(records, list), "Expected a legacy programme list.")
    with closing(connect()) as db, db:
        lock_register(db)
        state = read_state(db)
        require(not state["files"], "Import requires an empty register.")
        for entry in records:
            apply(state, "register", entry, "Legacy import", "admin")
            item = state["files"][-1]
            require(len(entry["docs"]) >= len(CORE), "Invalid legacy checklist.")
            docs = [submitted_doc(d, CORE[i] if i < len(CORE) else None) for i, d in enumerate(entry["docs"])]
            require(len(docs) <= 60, "Legacy checklist is too large.")
            item["docs"] = docs
        write_state(db, state)
    print(f"Imported {len(records)} programmes.")


if __name__ == "__main__":
    args = sys.argv[1:]
    if len(args) == 3 and args[0] == "add-user" and args[1] in {"admin", "faculty"}:
        email = args[2].strip().lower()
        password = getpass("Password (6–256 characters): ").strip()
        try:
            valid_email({"email": email})
            salt, digest = new_password({"password": password})
        except Problem as error:
            sys.exit(error.message)
        with closing(connect()) as db, db:
            lock_register(db)
            db.execute("INSERT INTO users VALUES(?,?,?,?)", (email, args[1], salt, digest))
            if args[1] == "admin":
                code = secrets.token_urlsafe(24)
                db.execute("INSERT INTO account_profile(email,enrollment) VALUES(?,?)", (email, token_digest(code)))
                print(f"One-time admin passkey setup code: {code}")
        print(f"Added {args[1]} account for {email}.")
    elif len(args) == 2 and args[0] == "import-legacy":
        import_legacy(args[1])
    elif not args:
        with make_server("127.0.0.1", int(os.getenv("PORT", "8000")), application) as server:
            print(f"IQAC SIMS running at http://127.0.0.1:{server.server_port}", flush=True)
            server.serve_forever()
    else:
        sys.exit("Usage: python app.py [add-user admin|faculty email | import-legacy records.json]")
