"""Interactive installer for the packaged Linux x64 team edition."""
import base64
import fcntl
from getpass import getpass
from html import escape
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import parse_qs
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import sys

ROOT = Path(sys.executable if getattr(sys, "frozen", False) else __file__).resolve().parent
SYNC = ROOT / "sync"
TEAM = ["docker", "compose", "-p", "marginteam"]
NETWORK = ["docker", "compose", "-p", "marginsync", "-f", "docker-compose.yml", "-f", "private.yml"]


def save(path, data, mode=0o600):
    temp = path.with_suffix(".tmp")
    temp.write_text(data)
    temp.chmod(mode)
    temp.replace(path)


def initialize(domain, admin, password, confirm):
    for project in ("marginteam", "marginsync"):
        label = f"label=com.docker.compose.project={project}"
        if subprocess.check_output(["docker", "volume", "ls", "-q", "--filter", label]).strip():
            raise ValueError("На сервере уже есть тома Margin. Используйте исходный каталог установки")
    domain = domain.strip().lower().removeprefix("https://").rstrip("/")
    if len(domain) > 253 or "." not in domain or not all(
        re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label)
        for label in domain.split(".")
    ):
        raise ValueError("Введите домен без https:// и пути")
    admin = admin.strip()
    if not re.fullmatch(r"[a-z][a-z0-9-]{0,55}", admin) or admin.endswith("-"):
        raise ValueError("Начните логин с буквы, дефис допустим только внутри логина")
    if len(password) < 12 or confirm != password:
        raise ValueError("Проверьте длину и совпадение паролей")
    digest = subprocess.check_output(
        ["docker", "run", "--rm", "-i", "caddy:2.11.9-alpine", "caddy",
         "hash-password", "--algorithm", "argon2id"], input=password, text=True,
    ).strip()
    # Only the portal mounts this directory. The installation root is owner-only.
    config = ROOT / "config"
    config.mkdir(exist_ok=True)
    config.chmod(0o755)
    save(config / "key", base64.urlsafe_b64encode(secrets.token_bytes(32)).decode(), 0o444)
    save(config / "owner", digest, 0o444)
    save(ROOT / ".env", f"""MARGIN_WEB_SITE={domain}
MARGIN_WEB_ORIGIN=https://{domain}
MARGIN_DESK_TEAM_ADMIN={admin}
MARGIN_ROOT='{ROOT}'
MARGIN_DOCKER='{shutil.which("docker")}'
""")


def run(*args, cwd=ROOT):
    subprocess.run(args, cwd=cwd, check=True)


def stop():
    run(*TEAM, "stop")
    workers = subprocess.check_output(
        ["docker", "ps", "-q", "--filter", "label=org.margin.team.worker"], text=True
    ).splitlines()
    if workers:
        run("docker", "stop", *workers)
    run(*NETWORK, "stop", cwd=SYNC)


def inventory():
    for relative in (".env", "config/key", "config/owner", "sync/.env", "sync/etc/client.yml", "sync/storage"):
        if not (ROOT / relative).exists():
            raise ValueError(f"В каталоге установки отсутствует {relative}")
    volumes = set(subprocess.check_output(["docker", "volume", "ls", "-q"], text=True).splitlines())
    prefix = TEAM[-1] + "_"
    accounts = prefix + "accounts"
    required = {accounts, prefix + "desk-data", prefix + "tls"}
    if not required.issubset(volumes):
        raise ValueError("Отсутствуют тома команды: " + ", ".join(sorted(required - volumes)))
    # Only read storage identifiers. Login names, vault keys and session data stay in SQLite.
    query = (
        "import sqlite3; db = sqlite3.connect('file:/data/team.db?mode=ro', uri=True); "
        "print(*[row[0] for row in db.execute('SELECT slot FROM users')], sep=chr(10))"
    )
    slots = subprocess.check_output([
        "docker", "run", "--rm", "--network", "none", "--read-only",
        "--mount", f"type=volume,source={accounts},target=/data,readonly",
        "margin-team-portal:0.2", "python", "-c", query,
    ], text=True).splitlines()
    if not slots or any(not re.fullmatch("[a-f0-9]{32}", slot) for slot in slots):
        raise ValueError("Не удалось проверить хранилища аккаунтов")
    required.update("margin-vault-" + slot for slot in slots)
    if not required.issubset(volumes):
        raise ValueError("Отсутствуют хранилища аккаунтов: " + ", ".join(sorted(required - volumes)))
    print(f"Каталог установки целиком: {ROOT}")
    print(f"Проверено хранилищ аккаунтов: {len(slots)}")
    print("Тома Docker для копирования:")
    print(*sorted(required), sep="\n")


def wizard():
    host = "127.0.0.1:17642"
    path = "/" + secrets.token_urlsafe(32)
    template = (ROOT / "setup.html").read_text()
    logo = (ROOT / "dist-web/img/logo/margin.png").read_bytes()
    template = template.replace("@logo@", base64.b64encode(logo).decode())

    header, form, ready, failure, footer = re.split(r"<!-- (?:form|ready|failure|footer) -->", template)

    def page(content, title, status="", **values):
        html = header + content + footer
        fields = {key: escape(value) for key, value in values.items()}
        fields.update(title=title, status=status)
        return re.sub(r"@([a-z]+)@", lambda match: fields.get(match[1], ""), html)

    class Setup(BaseHTTPRequestHandler):
        timeout = 15

        def log_message(self, *args):
            pass  # The one-time URL is private to the installer terminal.

        def respond(self, html, status=200):
            self.send_response(status)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Referrer-Policy", "strict-origin")
            self.send_header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'; form-action 'self'")
            self.end_headers()
            self.wfile.write(html.encode())

        def send_error(self, code, message=None, explain=None):
            self.respond(page('<p class="summary">Откройте актуальную ссылку из терминала сервера.</p>',
                              "Мастер недоступен"), code)

        def valid(self):
            return self.headers.get("Host") == host and self.path == path

        def do_GET(self):
            if not self.valid():
                return self.send_error(404)
            self.respond(page(form, "Настройка команды"))

        def do_POST(self):
            if not self.valid() or self.headers.get("Origin") != "http://" + host:
                return self.send_error(403)
            length = self.headers.get("Content-Length", "")
            if not length.isdecimal() or len(length) > 5 or int(length) > 8192:
                return self.send_error(400)
            fields = parse_qs(self.rfile.read(int(length)).decode(errors="replace"))
            domain = fields.get("domain", [""])[0]
            admin = fields.get("admin", [""])[0]
            try:
                initialize(domain, admin, fields.get("password", [""])[0], fields.get("confirm", [""])[0])
            except ValueError as error:
                self.respond(page(form, "Настройка команды", error=str(error), domain=domain, admin=admin), 400)
                return
            except (OSError, subprocess.CalledProcessError):
                self.respond(page(form, "Настройка команды", error="Проверьте запуск Docker и доступ к сети.",
                                  domain=domain, admin=admin), 503)
                return
            try:
                origin = launch(True)
            except (ValueError, OSError, subprocess.CalledProcessError) as error:
                print(error, file=sys.stderr)
                self.server.failed = True
                self.respond(page(failure, "Сервер не запустился", '<span class="failure">Ошибка</span>'), 503)
                return
            self.respond(page(ready, "Первый вход в Margin", "<span>Запущен</span>",
                              origin=origin, admin=admin.strip()))

    with HTTPServer(("127.0.0.1", 17642), Setup) as server:
        server.failed = False
        print("На удалённом сервере используйте перенаправление SSH -L 17642:127.0.0.1:17642")
        print(f"Откройте мастер в браузере — http://{host}{path}", flush=True)
        while not (ROOT / ".env").exists():
            server.handle_request()
        if server.failed:
            raise ValueError("После устранения ошибки повторите ./margin-server")


def main():
    command = sys.argv[1:] or ["install"]
    if command not in (["install"], ["stop"], ["start"], ["inventory"], ["console"]):
        raise ValueError("Используйте install, console, stop, start или inventory")
    if not (ROOT / "images.tar").exists() or not (ROOT / "dist-web/index.html").exists():
        raise ValueError("Распакуйте серверный архив целиком")
    if any(c in str(ROOT) for c in ",:'\n$"):
        raise ValueError("Используйте простой путь установки, например /srv/margin")
    os.umask(0o077)
    ROOT.chmod(0o700)
    lock = (ROOT / ".lock").open("a")
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    if not (ROOT / ".env").exists():
        if command == ["install"]:
            wizard()
            return
        if command != ["console"]:
            raise ValueError("Сначала запустите установку")
        initialize(input("Домен команды: "), input("Логин владельца: "),
                   getpass("Пароль владельца (минимум 12 символов): "), getpass("Повторите пароль: "))
        command = ["install"]
    if command == ["inventory"]:
        inventory()
        return
    if command == ["stop"]:
        stop()
        return
    launch(command == ["install"])


def launch(load_images):
    # A restrictive umask during extraction can strip execute permission for the
    # unprivileged account inside each document worker. The parent stays private.
    (ROOT / "bin/server").chmod(0o755)
    if load_images:
        run("docker", "load", "-i", "images.tar")
    if not (SYNC / ".env").exists():
        if (SYNC / "storage").exists():
            raise ValueError("Восстановите sync/.env из резервной копии")
        config = (SYNC / ".env.example").read_text()
        for key, size in [("AWS_ACCESS_KEY_ID", 10), ("AWS_SECRET_ACCESS_KEY", 20), ("GARAGE_RPC_SECRET", 32)]:
            config = re.sub(f"^{key}=.*$", f"{key}={secrets.token_hex(size)}", config, flags=re.M)
        save(SYNC / ".env", config)
    run(*NETWORK, "up", "-d", "--no-build", "--wait", "--wait-timeout", "300", cwd=SYNC)
    if not (SYNC / "etc/client.yml").is_file():
        raise ValueError("Конфигурация синхронизации ещё не создана")
    run(*TEAM, "up", "-d", "--no-build", "--wait")
    origin = next(line.split("=", 1)[1] for line in (ROOT / ".env").read_text().splitlines()
                  if line.startswith("MARGIN_WEB_ORIGIN="))
    print(f"Margin запущен. Адрес команды — {origin}")
    print("После выпуска сертификата войдите первым. Приглашения доступны в настройках команды.")
    return origin


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        sys.exit(str(error))
