"""Interactive installer for the packaged Linux x64 team edition."""
import base64
import fcntl
import hashlib
import ipaddress
import json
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
import tempfile
import time
from urllib.request import urlopen
import sys

ROOT = Path(sys.executable if getattr(sys, "frozen", False) else __file__).resolve().parent
SYNC = ROOT / "sync"
TEAM = ["docker", "compose", "-p", "marginteam"]
NETWORK = ["docker", "compose", "-p", "marginsync", "-f", "docker-compose.yml", "-f", "private.yml"]


def save(path, data, mode=0o600):
    path = path.resolve()
    temp = path.with_suffix(".tmp")
    temp.write_text(data)
    temp.chmod(mode)
    temp.replace(path)


def settings():
    path = ROOT / ".env"
    if not path.exists():
        path = DATA / ".env"
    if not path.exists():
        return {}
    values = {}
    for line in path.read_text().splitlines():
        key, sep, value = line.strip().partition("=")
        if sep and not key.startswith("#"):
            values[key.strip()] = value.strip().strip("'\"")
    return values


def configure_docker():
    # Pin CLI, Compose, backups and the offline runner to the same local daemon.
    config = settings()
    endpoint = os.getenv("DOCKER_HOST") or config.get("DOCKER_HOST")
    socket = os.getenv("MARGIN_DOCKER_SOCKET") or config.get("MARGIN_DOCKER_SOCKET")
    if not endpoint and not socket:
        endpoint = subprocess.check_output(
            ["docker", "context", "inspect", "--format", "{{.Endpoints.docker.Host}}"], text=True
        ).strip()
    if not endpoint and not socket:
        raise ValueError("Укажите DOCKER_HOST или MARGIN_DOCKER_SOCKET")
    if endpoint:
        if not endpoint.startswith("unix://"):
            raise ValueError("Margin требует локальный DOCKER_HOST=unix:///путь/docker.sock")
        path = endpoint.removeprefix("unix://")
        if socket and path != socket:
            raise ValueError("DOCKER_HOST и MARGIN_DOCKER_SOCKET указывают на разные сокеты")
        socket = path
    if not Path(socket).is_absolute() or not Path(socket).is_socket() or ":" in socket:
        raise ValueError("Проверьте путь к Docker Socket")
    os.environ.pop("DOCKER_CONTEXT", None)
    os.environ.update(DOCKER_HOST="unix://" + socket, MARGIN_DOCKER_SOCKET=socket,
                      MARGIN_DOCKER=shutil.which("docker"), MARGIN_ROOT=str(ROOT))
    info = json.loads(subprocess.check_output(["docker", "info", "--format", "{{json .}}"]))
    rootless = "name=rootless" in info["SecurityOptions"]
    required = os.environ.get("MARGIN_REQUIRE_ROOTLESS", config.get("MARGIN_REQUIRE_ROOTLESS", "0"))
    if required not in ("0", "1"):
        raise ValueError("MARGIN_REQUIRE_ROOTLESS должен быть 0 или 1")
    if (required == "1" or config.get("MARGIN_REQUIRE_ROOTLESS") == "1") and (not rootless or os.geteuid() == 0):
        raise ValueError("Требуется Rootless Docker. Проверьте DOCKER_HOST")
    if rootless and (info.get("CgroupVersion") != "2" or info.get("CgroupDriver") != "systemd"):
        print("Для лимитов Rootless Docker нужны cgroup v2 и systemd", file=sys.stderr)


def configure_services():
    config = settings()

    def option(key, default):
        return os.environ.get(key) or config.get(key) or default

    external = option("MARGIN_EXTERNAL_PROXY", "0")
    if external not in ("0", "1"):
        raise ValueError("MARGIN_EXTERNAL_PROXY должен быть 0 или 1")
    if external == "1":
        origin = config["MARGIN_WEB_ORIGIN"]
        if not re.fullmatch(r"https://[a-z0-9.-]+(:[0-9]+)?", origin):
            raise ValueError("Для внешнего прокси нужен MARGIN_WEB_ORIGIN=https://домен")
        os.environ["MARGIN_WEB_SITE"] = "http://" + origin[8:].split(":")[0]
        os.environ["MARGIN_HTTP_BIND"] = option("MARGIN_HTTP_BIND", "127.0.0.1:18080")
        TEAM[:] = ["docker", "compose", "-f", "compose.yml", "-f", "proxy.yml", "-p", "marginteam"]
    for key in (["MARGIN_HTTP_BIND"] if external == "1" else ["MARGIN_HTTP_BIND", "MARGIN_HTTPS_BIND"]):
        bind = option(key, "")
        if bind:
            address, _, port = bind.rpartition(":")
            ipaddress.ip_address(address.strip("[]"))
            if not port.isdecimal() or not 1 <= int(port) <= 65535:
                raise ValueError("Проверьте IP и порт " + key)

    memory = option("MARGIN_USER_MEMORY_MB", "1024")
    cpu = option("MARGIN_USER_CPUS", "1")
    idle = option("MARGIN_IDLE_SECONDS", "0")
    if not memory.isdecimal() or not 128 <= int(memory) <= 1048576:
        raise ValueError("MARGIN_USER_MEMORY_MB должен быть целым числом от 128 до 1048576")
    if not re.fullmatch(r"[0-9]+(?:[.][0-9]{1,2})?", cpu) or not 0.01 <= float(cpu) <= 1024:
        raise ValueError("MARGIN_USER_CPUS должен быть числом от 0.01 до 1024")
    if not idle.isdecimal() or (int(idle) and int(idle) < 30):
        raise ValueError("MARGIN_IDLE_SECONDS должен быть 0 или не менее 30 секунд")
    os.environ.update(MARGIN_USER_MEMORY_MB=memory, MARGIN_USER_CPUS=cpu, MARGIN_IDLE_SECONDS=idle)


def verify_limits():
    memory, cpu = os.environ["MARGIN_USER_MEMORY_MB"], os.environ["MARGIN_USER_CPUS"]
    try:
        run("docker", "run", "--rm", "--network", "none", "--read-only", "--cap-drop", "ALL",
            "--memory", memory + "m", "--cpus", cpu, "--pids-limit", "192",
            PORTAL, "python", "limits.py", memory, cpu)
    except subprocess.CalledProcessError as exc:
        raise ValueError("Не подтверждены лимиты RAM и CPU. Для Rootless Docker нужны cgroup v2, "
                         "systemd и Delegate=cpu memory pids для user@UID.service") from exc


def configured():
    return bool(settings().get("MARGIN_DESK_TEAM_ADMIN"))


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
    config = DATA / "config"
    config.mkdir(exist_ok=True)
    config.chmod(0o755)
    save(config / "key", base64.urlsafe_b64encode(secrets.token_bytes(32)).decode(), 0o444)
    save(config / "owner", digest, 0o444)
    # A shared-host deployment may already have a .env with transport settings.
    path = ROOT / ".env"
    options = path.read_text().rstrip() + "\n" if path.exists() else ""
    if os.getenv("MARGIN_REQUIRE_ROOTLESS") == "1" and "MARGIN_REQUIRE_ROOTLESS" not in settings():
        options += "MARGIN_REQUIRE_ROOTLESS=1\n"
    if "DOCKER_HOST" not in settings() and "MARGIN_DOCKER_SOCKET" not in settings():
        options += "DOCKER_HOST=" + os.environ["DOCKER_HOST"] + "\n"
    save(path, options + f"""MARGIN_WEB_SITE={domain}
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


def inventory(profiles_only=False):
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
    query = """
import json, sqlite3, hashlib
from pathlib import Path
from cryptography.fernet import Fernet
db = sqlite3.connect('file:/data/team.db?mode=ro', uri=True)
key = Path('/config/key').read_bytes()
if db.execute("SELECT 1 FROM sqlite_master WHERE name='installation'").fetchone():
    binding = db.execute("SELECT key_id FROM installation WHERE id=1").fetchone()
    if not binding or binding[0] != hashlib.sha256(key).hexdigest():
        raise ValueError("Ключ не соответствует базе Margin")
else:
    for vault, in db.execute("SELECT vault FROM users WHERE vault IS NOT NULL"):
        Fernet(key).decrypt(vault)
print(json.dumps(list(db.execute("SELECT slot,profile IS NOT NULL FROM users"))))
"""
    rows = json.loads(subprocess.check_output([
        "docker", "run", "--rm", "--network", "none", "--read-only",
        "--mount", f"type=volume,source={accounts},target=/data,readonly",
        "--mount", f"type=bind,source={DATA}/config,target=/config,readonly",
        PORTAL, "python", "-c", query,
    ], text=True))
    if not rows:
        raise ValueError("В базе Margin отсутствуют аккаунты")
    # A registration may complete before the first vault starts.
    slots = [slot for slot, ready in rows if ready or "margin-vault-" + slot in volumes]
    if any(not re.fullmatch("[a-f0-9]{32}", slot) for slot in slots):
        raise ValueError("Не удалось проверить хранилища аккаунтов")
    required.update("margin-vault-" + slot for slot in slots)
    if not required.issubset(volumes):
        raise ValueError("Отсутствуют хранилища аккаунтов: " + ", ".join(sorted(required - volumes)))
    if profiles_only:
        return
    print(f"Каталог установки: {ROOT}")
    print(f"Каталог данных: {DATA}")
    print(f"Проверено хранилищ аккаунтов: {len(slots)}")
    print("Тома Docker для копирования:")
    print(*sorted(required), sep="\n")
    return sorted(required)


PORTAL = "margin-team-portal:0.2"
STATE = [".env", "config", "sync/.env", "sync/etc", "sync/storage"]


VERSION = "0.2.7"
BOOTSTRAP = Path(sys.argv[0]).name == "margin-update"
DATA = ROOT.with_name(ROOT.name + "-data")


def attach_data():
    """Keep mutable files outside the distribution, including on upgrades from 0.2.2."""
    DATA.mkdir(mode=0o700, exist_ok=True)
    if DATA.is_symlink() or DATA.stat().st_uid != os.geteuid():
        raise ValueError("Проверьте владельца каталога данных")
    DATA.chmod(0o700)
    (DATA / "sync").mkdir(exist_ok=True)
    for name in STATE:
        link = ROOT / name
        target = DATA / name
        if link.is_symlink():
            if link.resolve() != target:
                raise ValueError(f"Неожиданная ссылка {link}")
            continue
        if link.exists():
            if target.exists():
                raise ValueError(f"Обнаружены два набора данных для {name}")
            # Docker creates these mount points as root on older installations.
            # Only change the mount point, never ownership inside the databases.
            if name in ("sync/etc", "sync/storage") and link.stat().st_uid != os.geteuid():
                run("docker", "run", "--rm", "--network", "none", "--read-only",
                    "--mount", f"type=bind,source={link},target=/state", PORTAL,
                    "chown", f"{os.geteuid()}:{os.getegid()}", "/state")
            link.rename(target)
        link.symlink_to(target)


def check_installation():
    volumes = set(subprocess.check_output(["docker", "volume", "ls", "-q"], text=True).splitlines())
    prefix = TEAM[-1] + "_"
    required = {prefix + kind for kind in ("accounts", "desk-data", "tls")}
    installed = DATA / ".installed"
    if installed.exists() or volumes.intersection(required):
        if not required.issubset(volumes):
            raise ValueError("Часть томов Margin отсутствует. Восстановите резервную копию")
        for name in (*STATE, "config/key", "config/owner", "sync/etc/client.yml"):
            if not (DATA / name).exists():
                raise ValueError(f"Нет {name} в каталоге данных. Восстановите резервную копию")
        if installed.exists() and installed.read_text() != checksum(DATA / "config/key"):
            raise ValueError("Ключ установки изменился. Проверьте каталог данных")
        inventory(profiles_only=True)
    if configured() and not (DATA / "config/key").exists():
        raise ValueError("Отсутствует ключ установки")


def latest_release():
    # The public release manifest also works on shared networks where the
    # unauthenticated GitHub API quota has already been exhausted.
    url = "https://github.com/svlktv/margin/releases/latest/download/SHA256SUMS"
    with urlopen(url, timeout=30) as response:
        manifest = response.read(65536).decode("ascii")
    matches = re.findall(
        r"^([0-9a-f]{64})  (Margin-Server-([0-9]+\.[0-9]+\.[0-9]+)-Linux-x64\.tar\.gz)$",
        manifest, re.M,
    )
    if len(matches) != 1:
        raise ValueError("В выпуске отсутствует уникальная контрольная сумма сервера")
    digest, filename, version = matches[0]
    installed_version = "0.2.2" if BOOTSTRAP and not (DATA / ".installed").exists() else VERSION
    if tuple(map(int, version.split("."))) <= tuple(map(int, installed_version.split("."))):
        print("Установлена актуальная версия Margin Server", installed_version)
        return None
    return version, filename, digest


def update(lock):
    release = latest_release()
    if not release:
        return
    version, filename, digest = release
    url = f"https://github.com/svlktv/margin/releases/download/v{version}/{filename}"
    with tempfile.TemporaryDirectory(dir=ROOT.parent) as work:
        package = Path(work) / filename
        with urlopen(url, timeout=120) as response, package.open("xb") as target:
            shutil.copyfileobj(response, target)
        if checksum(package) != digest:
            raise ValueError("Контрольная сумма выпуска не совпадает")
        stage = Path(work) / "server"
        stage.mkdir()
        run("tar", "--no-same-owner", "-xzf", str(package), "-C", str(stage))
        activate(stage, version, lock)


def activate(stage, version, lock):
    for name in ("margin-server", "images.tar", "dist-web/index.html", "bin/server", "compose.yml"):
        if not (stage / name).is_file():
            raise ValueError("Архив сервера неполон")
    stamp = time.strftime("%Y%m%d-%H%M%S")
    previous = ROOT.with_name(ROOT.name + "-previous-" + stamp)
    snapshot = ROOT.with_name(ROOT.name + "-backup-" + stamp)
    try:
        volumes = backup(snapshot, updating=True)
    except Exception:
        launch(False)
        raise
    print("Копия данных:", snapshot, flush=True)
    # Workers bind-mount bin/server. Recreate the containers, keeping all volumes.
    workers = [name for name in volumes if name.startswith("margin-vault-")]
    existing = subprocess.check_output(["docker", "ps", "-a", "--format", "{{.Names}}",
                                        "--filter", "label=org.margin.team.worker"], text=True).splitlines()
    workers = sorted(set(workers).intersection(existing))
    if workers:
        run("docker", "rm", *workers)
    # Preserve the installation directory inode and the administrator's shell cwd.
    previous.mkdir(mode=0o700)
    replaced = []
    added = []
    try:
        for item in stage.iterdir():
            dest = ROOT / item.name
            if dest.exists() or dest.is_symlink():
                dest.rename(previous / item.name)
                replaced.append(dest)
            item.rename(dest)
            added.append(dest)
    except OSError:
        for dest in reversed(added):
            dest.rename(stage / dest.name)
        for dest in replaced:
            (previous / dest.name).rename(dest)
        launch(False)
        raise
    try:
        # Pass the same locked file description through the new PyInstaller bootloader.
        env = dict(os.environ, PYINSTALLER_RESET_ENVIRONMENT="1", MARGIN_LOCK_FD=str(lock.fileno()))
        subprocess.run([str(ROOT / "margin-server"), "install"], cwd=ROOT, env=env,
                       pass_fds=(lock.fileno(),), check=True)
    except subprocess.CalledProcessError:
        print("Запуск не завершён. Предыдущая версия:", previous, file=sys.stderr)
        print("Повторите ./margin-server или восстановите копию", snapshot, file=sys.stderr)
        raise
    print("Margin Server обновлён до", version)


def checksum(path):
    result = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            result.update(chunk)
    return result.hexdigest()


def archive(path, source, restore=False):
    # Run tar inside Docker to preserve numeric ownership, including Mongo and worker files.
    command = ["docker", "run", "--rm", "--network", "none", "--read-only", "-i",
               "--mount", source + ",target=/state" + ("" if restore else ",readonly"),
               PORTAL, "tar", "--numeric-owner", "-C", "/state"]
    if restore:
        with path.open("rb") as stream:
            subprocess.run(command + ["-xpf", "-"], stdin=stream, check=True)
    else:
        with path.open("xb") as stream:
            members = STATE if source.startswith("type=bind") else ["."]
            subprocess.run(command + ["-cf", "-", *members], stdout=stream, check=True)


def backup(path, updating=False):
    if path.is_relative_to(ROOT) or path.is_relative_to(DATA) or path.exists():
        raise ValueError("Укажите новый каталог вне установки")
    stop()
    volumes = inventory()
    path.mkdir(mode=0o700)
    hashes = {}
    for name in ["installation", *volumes]:
        source = f"type=bind,source={DATA}" if name == "installation" else f"type=volume,source={name}"
        target = path / (name + ".tar")
        archive(target, source)
        hashes[name] = checksum(target)
    save(path / "manifest.json", json.dumps(hashes))
    if updating:
        return volumes
    print("Копия готова. Для запуска выполните ./margin-server start")


def restore(path):
    if (DATA / ".installed").exists() or any((ROOT / name).exists() for name in STATE):
        raise ValueError("Восстановление доступно только в чистом каталоге установки")
    hashes = json.loads((path / "manifest.json").read_text())
    prefix = TEAM[-1] + "_"
    required = {"installation", prefix + "accounts", prefix + "desk-data", prefix + "tls"}
    if not required.issubset(hashes) or any(
        not re.fullmatch("margin-vault-[a-f0-9]{32}", key) for key in hashes.keys() - required
    ):
        raise ValueError("Неверный состав копии")
    volumes = set(subprocess.check_output(["docker", "volume", "ls", "-q"], text=True).splitlines())
    if volumes.intersection(hashes):
        raise ValueError("На сервере уже есть тома установки")
    for name, expected in hashes.items():
        if checksum(path / (name + ".tar")) != expected:
            raise ValueError("Нарушена целостность копии " + name)
    run("docker", "load", "-i", "images.tar")
    created = []
    try:
        for name in hashes:
            if name != "installation":
                labels = []
                if name.startswith(prefix):
                    labels = ["--label", "com.docker.compose.project=" + TEAM[-1],
                              "--label", "com.docker.compose.volume=" + name[len(prefix):]]
                run("docker", "volume", "create", *labels, name)
                created.append(name)
                archive(path / (name + ".tar"), f"type=volume,source={name}", True)
        archive(path / "installation.tar", f"type=bind,source={DATA}", True)
        env = (ROOT / ".env").read_text()
        env = re.sub("^MARGIN_ROOT=.*$", lambda _: f"MARGIN_ROOT='{ROOT}'", env, flags=re.M)
        env = re.sub("^MARGIN_DOCKER=.*$", f"MARGIN_DOCKER='{shutil.which('docker')}'", env, flags=re.M)
        env = re.sub(r"^(?:DOCKER_HOST|MARGIN_DOCKER_SOCKET)=.*\n?", "", env, flags=re.M)
        save(ROOT / ".env", env.rstrip() + "\nDOCKER_HOST=" + os.environ["DOCKER_HOST"] + "\n")
        if set(inventory()) != set(created):
            raise ValueError("Состав хранилищ не совпадает с копией")
        # Restoring an old snapshot must not bring old sessions or reset codes back.
        run("docker", "run", "--rm", "--network", "none", "-v", prefix + "accounts:/data",
            PORTAL, "python", "-c", """import sqlite3
with sqlite3.connect('/data/team.db') as db:
    db.execute('DELETE FROM sessions')
    db.execute('DROP TABLE IF EXISTS recovery')""")
    except BaseException:
        # Preserve failed extraction for inspection without blocking a clean retry.
        if any((DATA / name).exists() for name in STATE):
            DATA.rename(DATA.with_name(DATA.name + "-failed-" + secrets.token_hex(5)))
        for name in created:
            subprocess.run(["docker", "volume", "rm", name], check=False)
        raise
    print("Данные восстановлены. Для запуска выполните ./margin-server start")


def reset_owner():
    password = getpass("Новый пароль владельца (от 12 символов): ")
    if len(password) < 12 or password != getpass("Повторите пароль: "):
        raise ValueError("Проверьте длину и совпадение паролей")
    subprocess.run([*TEAM, "exec", "-T", "portal", "python", "-c", """import sys
from portal import database, OWNER, PASSWORDS
password = PASSWORDS.hash(sys.stdin.read())
with database() as db:
    if not db.execute('UPDATE users SET password=? WHERE login=?', (password, OWNER)).rowcount:
        raise ValueError('Нет владельца')
    db.execute('DELETE FROM sessions WHERE login=?', (OWNER,))"""], input=password, text=True, check=True, cwd=ROOT)
    print("Пароль владельца изменён. Войдите заново.")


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
        while not configured():
            server.handle_request()
        if server.failed:
            raise ValueError("После устранения ошибки повторите ./margin-server")


def main():
    command = sys.argv[1:] or (["update"] if BOOTSTRAP else ["install"])
    location = None
    if len(command) == 2 and command[0] in ("backup", "restore"):
        location = Path(command.pop()).resolve()
    if not location and command not in (["update"], ["check-update"], ["reset-owner"], ["install"], ["stop"], ["start"], ["inventory"], ["console"]):
        raise ValueError("Используйте install, update, check-update, console, stop, start, inventory, reset-owner, backup КАТАЛОГ или restore КАТАЛОГ")
    if not (ROOT / "images.tar").exists() or not (ROOT / "dist-web/index.html").exists():
        raise ValueError("Распакуйте серверный архив целиком")
    if any(c in str(ROOT) for c in ",:'\n$"):
        raise ValueError("Используйте простой путь установки, например /srv/margin")
    os.umask(0o077)
    ROOT.chmod(0o700)
    if command == ["check-update"]:
        release = latest_release()
        if release:
            print("Доступен Margin Server", release[0], "— выполните ./margin-server update")
        return
    lock_path = ROOT.with_name("." + ROOT.name + ".lock")
    inherited = os.environ.pop("MARGIN_LOCK_FD", None)
    lock = os.fdopen(int(inherited), "a") if inherited else lock_path.open("a")
    if not os.path.samestat(os.fstat(lock.fileno()), lock_path.stat()):
        raise ValueError("Неверная блокировка установки")
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    configure_docker()
    attach_data()
    if command == ["restore"]:
        restore(location)
        save(DATA / ".installed", checksum(DATA / "config/key"))
        return
    if command not in (["stop"], ["inventory"]):
        check_installation()
    if not configured():
        if command == ["install"]:
            wizard()
            return
        if command != ["console"]:
            raise ValueError("Сначала запустите установку")
        initialize(input("Домен команды: "), input("Логин владельца: "),
                   getpass("Пароль владельца (минимум 12 символов): "), getpass("Повторите пароль: "))
        command = ["install"]
    if command == ["update"]:
        configure_services()
        # Earlier standalone bootstraps use an image without limits.py.
        if not BOOTSTRAP:
            verify_limits()
        update(lock)
        return
    if command == ["backup"]:
        backup(location)
        return
    if command == ["reset-owner"]:
        reset_owner()
        return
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
    configure_services()
    verify_limits()
    if not (SYNC / ".env").exists():
        if (SYNC / "storage").exists():
            raise ValueError("Восстановите sync/.env из резервной копии")
        config = (SYNC / ".env.example").read_text()
        for key, size in [("AWS_ACCESS_KEY_ID", 10), ("AWS_SECRET_ACCESS_KEY", 20), ("GARAGE_RPC_SECRET", 32)]:
            config = re.sub(f"^{key}=.*$", f"{key}={secrets.token_hex(size)}", config, flags=re.M)
        save(SYNC / ".env", config)
    for folder in ("etc", "storage"):
        (DATA / "sync" / folder).mkdir(exist_ok=True)
    run(*NETWORK, "up", "-d", "--no-build", "--wait", "--wait-timeout", "300", cwd=SYNC)
    if not (SYNC / "etc/client.yml").is_file():
        raise ValueError("Конфигурация синхронизации ещё не создана")
    run(*TEAM, "up", "-d", "--no-build", "--wait")
    save(DATA / ".installed", checksum(DATA / "config/key"))
    origin = next(line.split("=", 1)[1] for line in (ROOT / ".env").read_text().splitlines()
                  if line.startswith("MARGIN_WEB_ORIGIN="))
    print(f"Margin запущен. Адрес команды — {origin}")
    print("Данные установки:", DATA)
    return origin


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        sys.exit(str(error))
