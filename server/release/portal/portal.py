"""Server login and team administration. Only the isolated runner manages workers."""
from contextlib import closing, contextmanager
import hashlib
import os
from pathlib import Path
import re
import secrets
import sqlite3
import time

from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError
from cryptography.fernet import Fernet
from flask import Flask, abort, g, jsonify, make_response, redirect, render_template, request

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 8192
ORIGIN = os.environ["MARGIN_WEB_ORIGIN"]
CAPACITY = max(1, int(os.getenv("MARGIN_TEAM_CAPACITY", "256")))
OWNER = os.environ["MARGIN_DESK_TEAM_ADMIN"]
COOKIE = "__Host-margin" if ORIGIN.startswith("https://") else "margin-local"
PASSWORDS = PasswordHasher(parallelism=2)
ROOT = Path(os.environ.get("MARGIN_PORTAL_ROOT", "/"))
KEY = Fernet(Path(ROOT, "config/key").read_bytes())
LIFETIME = 86400 * 14


@contextmanager
def database():
    with closing(sqlite3.connect(ROOT / "data/team.db", timeout=10)) as db:
        db.row_factory = sqlite3.Row
        with db:
            yield db


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


with database() as db:
    db.executescript("""
        CREATE TABLE IF NOT EXISTS installation (id INTEGER PRIMARY KEY, key_id TEXT NOT NULL, owner TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS users (
            login TEXT PRIMARY KEY, password TEXT NOT NULL, enabled INTEGER DEFAULT 1,
            slot TEXT UNIQUE NOT NULL, profile TEXT UNIQUE, vault BLOB, created INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, login TEXT, expires INTEGER);
        CREATE TABLE IF NOT EXISTS policy (id INTEGER PRIMARY KEY, mode TEXT, invite TEXT);
        CREATE TABLE IF NOT EXISTS recovery (
            login TEXT PRIMARY KEY, code TEXT UNIQUE NOT NULL, expires INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS attempts (ip TEXT PRIMARY KEY, count INTEGER, expires INTEGER);
    """)
    db.execute("BEGIN IMMEDIATE")
    if "last_seen" not in {row["name"] for row in db.execute("PRAGMA table_info(users)")}:
        db.execute("ALTER TABLE users ADD COLUMN last_seen INTEGER NOT NULL DEFAULT 0")
    fingerprint = hashlib.sha256(Path(ROOT, "config/key").read_bytes()).hexdigest()
    binding = db.execute("SELECT key_id,owner FROM installation WHERE id=1").fetchone()
    if binding:
        if tuple(binding) != (fingerprint, OWNER):
            raise RuntimeError("Проверьте ключ и владельца установки Margin")
    else:
        # Validate the existing profile keys before binding a pre-0.2.3 installation.
        if db.execute("SELECT 1 FROM users").fetchone() and not db.execute(
            "SELECT 1 FROM users WHERE login=?", (OWNER,)
        ).fetchone():
            raise RuntimeError("Владелец отсутствует в базе Margin")
        for row in db.execute("SELECT vault FROM users WHERE vault IS NOT NULL"):
            KEY.decrypt(row["vault"])
        db.execute("INSERT INTO installation VALUES(1,?,?)", (fingerprint, OWNER))
    # Preserve access for accounts created before the per-user setting existed.
    if "desk" not in {row["name"] for row in db.execute("PRAGMA table_info(users)")}:
        db.execute("ALTER TABLE users ADD COLUMN desk INTEGER NOT NULL DEFAULT 1")
    if "new_desk" not in {row["name"] for row in db.execute("PRAGMA table_info(policy)")}:
        db.execute("ALTER TABLE policy ADD COLUMN new_desk INTEGER NOT NULL DEFAULT 0")
    db.execute("INSERT OR IGNORE INTO users(login,password,slot,created) VALUES(?,?,?,?)",
               (OWNER, Path(ROOT, "config/owner").read_text().strip(), secrets.token_hex(16), int(time.time())))
    db.execute("INSERT OR IGNORE INTO policy(id,mode,invite) VALUES(1, 'invite', ?)", (secrets.token_urlsafe(32),))


def policy(db):
    return db.execute("SELECT * FROM policy WHERE id=1").fetchone()


def registration_link(rule):
    link = ORIGIN + "/team/join"
    return link + "?invite=" + rule["invite"] if rule["mode"] == "invite" else link


def set_registration(db, mode, new_desk):
    db.execute("UPDATE policy SET mode=?, invite=? WHERE mode<>?", (mode, secrets.token_urlsafe(32), mode))
    db.execute("UPDATE policy SET new_desk=?", (new_desk,))


def ready(user):
    # Only authenticated requests renew a lease. The application polls /team/profile
    # while a workspace is open, even when the user is reading without typing.
    now = int(time.time())
    marker = Path(ROOT, "status", user["slot"])
    if user["last_seen"] <= now - 5 or not marker.is_file():
        with database() as db:
            db.execute("UPDATE users SET last_seen=? WHERE slot=? AND enabled=1", (now, user["slot"]))
    return marker.is_file()


@app.before_request
def authenticate():
    if request.method != "GET" and request.method != "HEAD" and request.headers.get("Origin") != ORIGIN:
        abort(403)
    g.session = digest(request.cookies.get(COOKIE, ""))
    with database() as db:
        g.user = db.execute("""SELECT users.* FROM sessions JOIN users USING(login)
                              WHERE sessions.id=? AND expires>? AND enabled=1""",
                            (g.session, int(time.time()))).fetchone()


@app.after_request
def private(response):
    response.headers["Cache-Control"] = "no-store"
    response.headers["Referrer-Policy"] = "strict-origin"
    response.headers["X-Frame-Options"] = "DENY"
    return response


def allowed(rule, invite):
    return rule["mode"] == "open" or (rule["mode"] == "invite" and
                                      secrets.compare_digest(rule["invite"].encode(), invite.encode()))


@app.route("/team/<any(login,join):page>", methods=["GET", "POST"])
def login(page):
    join = page == "join"
    invite = request.values.get("invite", "")
    with database() as db:
        rule = policy(db)
    if g.user:
        return redirect("/team/account" if join else "/")
    if join and not allowed(rule, invite):
        return render_template("login.html", closed=True), 403

    def form(error="", status=200):
        return render_template("login.html", join=join, invite=invite, error=error,
                               mode=rule["mode"], login=request.form.get("login", "")), status

    if request.method == "GET":
        return form()
    login = request.form.get("login", "").strip().lower()
    password = request.form.get("password", "")
    if not re.fullmatch(r"[a-z][a-z0-9-]{0,55}", login) or login.endswith("-"):
        return form("Начните логин с латинской буквы. Допустимы цифры и дефис внутри логина.", 400)
    now = int(time.time())
    ip = request.headers.get("X-Margin-IP", request.remote_addr)
    with database() as db:
        db.execute("DELETE FROM attempts WHERE expires<=?", (now,))
        db.execute("DELETE FROM sessions WHERE expires<=?", (now,))
        db.execute("""INSERT INTO attempts VALUES(?,1,?) ON CONFLICT(ip)
                      DO UPDATE SET count=count+1""", (ip, now + 60))
        if db.execute("SELECT count FROM attempts WHERE ip=?", (ip,)).fetchone()[0] > 30:
            return form("Слишком много попыток. Повторите через минуту.", 429)
        user = db.execute("SELECT * FROM users WHERE login=?", (login,)).fetchone()
    if join:
        if len(password) < 12 or password != request.form.get("confirm"):
            return form("Нужно не менее 12 символов. Проверьте оба поля пароля.", 400)
        encoded = PASSWORDS.hash(password)
    else:
        try:
            PASSWORDS.verify(user["password"] if user else Path(ROOT, "config/owner").read_text().strip(), password)
        except VerifyMismatchError:
            return form("Проверьте логин и пароль или обратитесь к владельцу.", 401)
        if not user or not user["enabled"]:
            return form("Проверьте логин и пароль или обратитесь к владельцу.", 401)
    token = secrets.token_urlsafe(32)
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        if join:
            if not allowed(policy(db), invite):
                return form("Ссылка больше не действует.", 403)
            if db.execute("SELECT count(*) FROM users WHERE enabled").fetchone()[0] >= CAPACITY:
                return form("Достигнут лимит команды. Обратитесь к владельцу.", 409)
            try:
                db.execute("INSERT INTO users(login,password,slot,created,desk) VALUES(?,?,?,?,?)",
                           (login, encoded, secrets.token_hex(16), now, policy(db)["new_desk"]))
            except sqlite3.IntegrityError:
                return form("Этот логин занят. Выберите другой.", 409)
        elif not db.execute("SELECT 1 FROM users WHERE login=? AND enabled AND password=?",
                            (login, user["password"])).fetchone():
            abort(403)
        db.execute("INSERT INTO sessions VALUES(?,?,?)", (digest(token), login, now + LIFETIME))
    response = redirect("/team/start", 303)
    response.set_cookie(COOKIE, token, max_age=LIFETIME, httponly=True,
                        secure=ORIGIN.startswith("https://"), samesite="Lax")
    return response


@app.get("/team/start")
def start():
    if not g.user:
        return redirect("/team/login")
    if ready(g.user):
        return redirect("/")
    attempt = max(0, request.args.get("attempt", 0, type=int))
    return render_template("login.html", pending=attempt < 20, stalled=attempt >= 20, attempt=attempt + 1)


@app.get("/team/retry")
def retry():
    if not g.user:
        return redirect("/team/login")
    return render_template("login.html", retry=True)


@app.get("/internal/check")
def check():
    if not g.user:
        return redirect("/team/login") if request.headers.get("Sec-Fetch-Mode") == "navigate" else ("", 401)
    if not ready(g.user):
        return redirect("/team/start")
    return "", 200, {"X-Margin-Login": g.user["login"], "X-Margin-Slot": g.user["slot"],
                     "X-Margin-Desk": "yes" if g.user["desk"] else "no"}


@app.route("/team/profile", methods=["GET", "POST"])
def profile():
    if not g.user or request.headers.get("X-Margin-Client") != "web":
        abort(403)
    ready(g.user)
    if request.method == "GET":
        return jsonify(login=g.user["login"], desk=bool(g.user["desk"]), owner=g.user["login"] == OWNER, profile=g.user["profile"])
    body = request.get_json()
    if not isinstance(body, dict):
        abort(400)
    account = body.get("id")
    if not isinstance(account, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{8,256}", account):
        abort(400)
    phrase = body.get("phrase")
    if phrase is None:
        if g.user["profile"] != account or not g.user["vault"]:
            abort(404)
        return jsonify(phrase=KEY.decrypt(g.user["vault"]).decode())
    if not isinstance(phrase, str) or not 12 <= len(phrase.split()) <= 32:
        abort(400)
    with database() as db:
        try:
            changed = db.execute("""UPDATE users SET profile=?,vault=? WHERE login=?
                                    AND enabled AND profile IS NULL""",
                                 (account, KEY.encrypt(phrase.encode()), g.user["login"])).rowcount
        except sqlite3.IntegrityError:
            abort(409)
    if not changed and g.user["profile"] != account:
        abort(409)
    return "", 204


@app.get("/team/account")
def account():
    if not g.user:
        return redirect("/team/login")
    with database() as db:
        owner = g.user["login"] == OWNER
        rule = policy(db)
        people = db.execute("SELECT login,enabled,profile,desk FROM users ORDER BY created").fetchall() if owner else []
    return render_template("account.html", user=g.user, people=people, owner=owner, rule=rule,
                           link=registration_link(rule), capacity=CAPACITY)


@app.route("/team/invitations", methods=["GET", "POST"])
def invitations():
    if not g.user or g.user["login"] != OWNER:
        abort(403)
    with database() as db:
        if request.method == "POST":
            db.execute("BEGIN IMMEDIATE")
        active = db.execute("SELECT count(*) FROM users WHERE enabled=1").fetchone()[0]
        rule = policy(db)
        status = 200
        if request.method == "POST":
            change = request.get_json()
            if not isinstance(change, dict):
                abort(400)
            match change.get("action"):
                case "enable":
                    if rule["mode"] == "closed":
                        if active >= CAPACITY:
                            status = 409
                        else:
                            set_registration(db, "invite", bool(rule["new_desk"]))
                case "close":
                    set_registration(db, "closed", bool(rule["new_desk"]))
                case "rotate":
                    if rule["mode"] == "invite":
                        db.execute("UPDATE policy SET invite=?", (secrets.token_urlsafe(32),))
                    else:
                        status = 409
                case "desk" if isinstance(change.get("enabled"), bool):
                    db.execute("UPDATE policy SET new_desk=?", (change["enabled"],))
                case _:
                    abort(400)
            rule = policy(db)
        return jsonify(mode=rule["mode"], serviceDesk=bool(rule["new_desk"]), active=active, capacity=CAPACITY,
                       link=registration_link(rule) if rule["mode"] != "closed" else None), status


@app.post("/team/manage")
def manage():
    if not g.user or g.user["login"] != OWNER:
        abort(403)
    action = request.form.get("action")
    with database() as db:
        if action == "registration":
            mode = request.form.get("mode")
            if mode not in ("closed", "invite", "open"):
                abort(400)
            set_registration(db, mode, request.form.get("new_desk") == "yes")
        elif action == "recover":
            login = request.form.get("login")
            db.execute("BEGIN IMMEDIATE")
            if login == OWNER or not db.execute("SELECT 1 FROM users WHERE login=? AND enabled", (login,)).fetchone():
                abort(400)
            if not db.execute("SELECT 1 FROM sessions WHERE id=? AND login=?", (g.session, OWNER)).fetchone():
                abort(403)
            code = secrets.token_urlsafe(24)
            db.execute("INSERT OR REPLACE INTO recovery VALUES(?,?,?)", (login, digest(code), int(time.time()) + 900))
            return render_template("recovery.html", login=login, code=code)
        elif action == "rotate":
            db.execute("UPDATE policy SET invite=?", (secrets.token_urlsafe(32),))
        elif action in ("enable-desk", "disable-desk"):
            login = request.form.get("login")
            if not login or login == OWNER:
                abort(403)
            db.execute("UPDATE users SET desk=? WHERE login=?", (action == "enable-desk", login))
        elif action in ("block", "allow"):
            login = request.form.get("login")
            if login == OWNER:
                abort(403)
            db.execute("BEGIN IMMEDIATE")
            if action == "allow" and db.execute("SELECT count(*) FROM users WHERE enabled").fetchone()[0] >= CAPACITY:
                return redirect("/team/account?full=1", 303)
            db.execute("UPDATE users SET enabled=? WHERE login=?", (action == "allow", login))
            db.execute("DELETE FROM sessions WHERE login=?", (login,))
            db.execute("DELETE FROM recovery WHERE login=?", (login,))
        else:
            abort(400)
    return redirect("/team/account", 303)


@app.post("/team/logout")
def logout():
    with database() as db:
        db.execute("DELETE FROM sessions WHERE id=?", (g.session,))
    response = make_response(redirect("/team/login", 303))
    response.delete_cookie(COOKIE, secure=ORIGIN.startswith("https://"))
    response.headers["Clear-Site-Data"] = '"cache", "storage"'
    return response


@app.get("/team/admin.js")
def admin_js():
    return app.send_static_file("admin.js")


@app.post("/team/password")
def change_password():
    if not g.user:
        return redirect("/team/login")
    password = request.form.get("password", "")
    if len(password) < 12 or password != request.form.get("confirm"):
        return redirect("/team/account?password=mismatch#password", 303)
    try:
        PASSWORDS.verify(g.user["password"], request.form.get("current", ""))
    except VerifyMismatchError:
        return redirect("/team/account?password=invalid#password", 303)
    encoded = PASSWORDS.hash(password)
    with database() as db:
        updated = db.execute("""UPDATE users SET password=? WHERE login=? AND password=?
                                AND enabled AND EXISTS(SELECT 1 FROM sessions WHERE id=?)""",
                             (encoded, g.user["login"], g.user["password"], g.session))
        if not updated.rowcount:
            abort(403)
        db.execute("DELETE FROM sessions WHERE login=? AND id<>?", (g.user["login"], g.session))
        db.execute("DELETE FROM recovery WHERE login=?", (g.user["login"],))
    return redirect("/team/account?password=changed#password", 303)


@app.route("/team/recover", methods=["GET", "POST"])
def recover():
    if g.user:
        return redirect("/team/account#password")
    if request.method == "GET":
        return render_template("login.html", recover=True)

    def invalid(message):
        return render_template("login.html", recover=True, error=message), 400

    password = request.form.get("password", "")
    if len(password) < 12 or password != request.form.get("confirm"):
        return invalid("Нужно не менее 12 символов. Проверьте оба поля пароля.")
    code = digest(request.form.get("code", "").strip())
    expired = "Код недействителен или истёк. Попросите у владельца новый код."
    with database() as db:
        row = db.execute("SELECT login FROM recovery WHERE code=? AND expires>? AND login<>?",
                         (code, int(time.time()), OWNER)).fetchone()
    if not row:
        return invalid(expired)
    encoded = PASSWORDS.hash(password)
    with database() as db:
        if not db.execute("DELETE FROM recovery WHERE code=? AND expires>?", (code, int(time.time()))).rowcount:
            return invalid(expired)
        login = row["login"]
        if not db.execute("UPDATE users SET password=? WHERE login=? AND enabled", (encoded, login)).rowcount:
            abort(403)
        db.execute("DELETE FROM sessions WHERE login=?", (login,))
    return redirect("/team/login?changed=1", 303)


@app.get("/team/theme.js")
def theme_js():
    return app.send_static_file("theme.js")
