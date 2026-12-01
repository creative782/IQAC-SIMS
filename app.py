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
from datetime import date
from getpass import getpass
from http.cookies import SimpleCookie
from pathlib import Path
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
    def __init__(self, status, message):
        self.status = status
        self.message = message


def require(condition, message, status=400):
    if not condition:
        raise Problem(status, message)


def field(data, key, maximum=150, required=True):
    value = data.get(key, "")
    require(isinstance(value, str), f"Enter a valid {key}.")
    value = value.strip()
    require(len(value) <= maximum and (value or not required), f"Enter a valid {key}.")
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
    return json.loads(row[0]) if row else {"files": [], "requests": [], "activity": [], "next": 1}


def write_state(db, state):
    db.execute("INSERT INTO register VALUES(1,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",
               (json.dumps(state),))


def find(records, ident):
    item = next((entry for entry in records if entry["id"] == ident), None)
    require(item is not None, "Record not found.", 404)
    return item


def public_state(state, email, role):
    requests = state["requests"]
    files = []
    for item in state["files"]:
        loan = next((r for r in requests if r["file"] == item["id"] and
                     r["status"] in {"approved", "checked out"}), None)
        files.append({**item, "availability": {"approved": "Reserved", "checked out": "Checked out"}[loan["status"]]
                      if loan else "Available"})
    return {"files": files, "user": {"email": email, "role": role},
            "activity": state["activity"] if role == "admin" else [],
            "requests": requests if role == "admin" else [r for r in requests if r["by"] == email]}


def apply(state, action, data, email, role):
    files, requests = state["files"], state["requests"]
    require(role == ("faculty" if action == "request" else "admin"), "Your role cannot perform this action.", 403)
    now = int(time.time())
    if action in {"register", "update"}:
        props = {"name": field(data, "name"), "date": calendar_date(data, "date"), "batch": field(data, "batch"),
                 "rack": field(data, "rack", 40, False), "row": field(data, "row", 40, False)}
        require(bool(props["rack"]) == bool(props["row"]), "Enter both rack and row, or leave both empty.")
        if action == "register":
            ident = f"IQAC-{state['next']:03}"
            state["next"] += 1
            files.append({"id": ident, **props, "version": 1,
                          "docs": [document(name, True) for name in CORE] + [document(name) for name in OPTIONAL]})
            label = "Registered programme"
        else:
            item = find(files, data.get("id"))
            require(data.get("version") == item["version"], "This file has changed. Reopen it and try again.", 409)
            docs = data.get("docs")
            require(isinstance(docs, list) and len(CORE) <= len(docs) <= 60, "Invalid checklist.")
            item.update(props, version=item["version"] + 1,
                        docs=[submitted_doc(doc, CORE[i] if i < len(CORE) else None) for i, doc in enumerate(docs)])
            ident, label = item["id"], "Updated programme"
    elif action == "request":
        ident = find(files, data.get("file"))["id"]
        kind = data.get("kind")
        require(kind in ("update", "physical"), "Choose a request type.")
        request = {"id": secrets.token_hex(12), "file": ident, "kind": kind, "by": email,
                   "note": field(data, "note", 1000), "status": "pending", "created": now, "reply": ""}
        if kind == "physical":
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
            require(not any(r["file"] == request["file"] and r["status"] in {"approved", "checked out"}
                            for r in requests), "This file already has an active reservation or loan.", 409)
        reply = field(data, "reply", 1000, False)
        request.update(status=target, reply=reply or request["reply"], updated=now)
        ident, label = request["file"], f"Request {target}"
    else:
        raise Problem(404, "Action not found.")
    state["activity"].append({"file": ident, "by": email, "action": label, "time": now})


def session_cookie(token="", secure=False):
    age = SESSION_AGE if token else 0
    return f"iqac_session={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age={age}" + ("; Secure" if secure else "")


def start_session(db, email, previous, now, secure):
    raw = secrets.token_urlsafe(32)
    db.execute("DELETE FROM sessions WHERE expires<=? OR token=?", (now, previous))
    db.execute("INSERT INTO sessions VALUES(?,?,?)", (token_digest(raw), email, now + SESSION_AGE))
    return {"ok": True}, session_cookie(raw, secure)


def signup(db, data):
    role = field(data, "role", 10)
    require(role in {"admin", "faculty"}, "Choose Admin or Faculty.")
    setting = "IQAC_ADMIN_SETUP_CODE" if role == "admin" else "IQAC_FACULTY_INVITE_CODE"
    expected = os.getenv(setting, "")
    require(len(expected) >= 16, "Signup for this role is disabled. Contact your IQAC administrator.", 403)
    code = field(data, "code", 256)
    require(hmac.compare_digest(code.encode(), expected.encode()), "The signup code is incorrect.", 403)
    email = field(data, "email", 254).lower()
    require(re.fullmatch(r"[^@\s]+@[^@\s]+", email), "Enter a valid email address.")
    password = field(data, "password", 256)
    require(len(password) >= 12, "Use a password with at least 12 characters.")
    salt = secrets.token_bytes(16)
    password_hash = password_digest(password, salt)
    lock_register(db)
    if role == "admin":
        require(not db.execute("SELECT 1 FROM users WHERE role=?", (role,)).fetchone(),
                "An admin account already exists. Use Admin sign in.", 409)
    inserted = db.execute("INSERT INTO users VALUES(?,?,?,?) ON CONFLICT(email) DO NOTHING",
                          (email, role, salt, password_hash))
    require(inserted.rowcount == 1, "An account with this email already exists. Sign in instead.", 409)
    return email


def api(env, path, method):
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
        if path == "/api/signup" and method == "POST":
            email = signup(db, data)
            return start_session(db, email, digest, now, secure)
        if path == "/api/login" and method == "POST":
            email = field(data, "email", 254).lower()
            password = field(data, "password", 256)
            role = field(data, "role", 10)
            user = db.execute("SELECT role,salt,password FROM users WHERE email=?", (email,)).fetchone()
            candidate = password_digest(password, user[1] if user else bytes(16))
            require(user and hmac.compare_digest(candidate, user[2]) and user[0] == role,
                    "Check your email, password and sign-in type.", 401)
            return start_session(db, email, digest, now, secure)
        user = db.execute("SELECT u.email,u.role FROM sessions s JOIN users u ON u.email=s.email "
                          "WHERE s.token=? AND s.expires>?", (digest, now)).fetchone()
        require(user, "Sign in to continue.", 401)
        email, role = user
        if path == "/api/logout" and method == "POST":
            db.execute("DELETE FROM sessions WHERE token=?", (digest,))
            return {"ok": True}, session_cookie(secure=secure)
        if path == "/api/state" and method == "GET":
            return public_state(read_state(db), email, role), None
        if path == "/api/action" and method == "POST":
            lock_register(db)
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
                      "/style.css": ("style.css", "text/css")}
            require(path in assets and method == "GET", "Page not found.", 404)
            filename, mime = assets[path]
            body = (ROOT / "static" / filename).read_bytes()
            kind = mime + "; charset=utf-8"
    except Problem as error:
        status, body = error.status, json.dumps({"error": error.message}).encode()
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
        password = getpass("Password (12–256 characters): ").strip()
        if not 12 <= len(password) <= 256 or "@" not in email:
            sys.exit("Enter an email and a password of 12–256 characters.")
        salt = secrets.token_bytes(16)
        with closing(connect()) as db, db:
            db.execute("INSERT INTO users VALUES(?,?,?,?)", (email, args[1], salt, password_digest(password, salt)))
        print(f"Added {args[1]} account for {email}.")
    elif len(args) == 2 and args[0] == "import-legacy":
        import_legacy(args[1])
    elif not args:
        with make_server("127.0.0.1", int(os.getenv("PORT", "8000")), application) as server:
            print(f"IQAC SIMS running at http://127.0.0.1:{server.server_port}", flush=True)
            server.serve_forever()
    else:
        sys.exit("Usage: python app.py [add-user admin|faculty email | import-legacy records.json]")
