"""Interactive installer for the packaged Linux x64 team edition."""
import base64
import fcntl
from getpass import getpass
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parent
SYNC = ROOT / "sync"
TEAM = ["docker", "compose", "-p", "marginteam"]
NETWORK = ["docker", "compose", "-p", "marginsync", "-f", "docker-compose.yml", "-f", "private.yml"]


def save(path, data, mode=0o600):
    temp = path.with_suffix(".tmp")
    temp.write_text(data)
    temp.chmod(mode)
    temp.replace(path)


def initialize():
    for project in ("marginteam", "marginsync"):
        label = f"label=com.docker.compose.project={project}"
        if subprocess.check_output(["docker", "volume", "ls", "-q", "--filter", label]).strip():
            raise ValueError("На сервере уже есть тома Margin. Используйте исходный каталог установки")
    domain = input("Домен команды, например margin.example.org: ").strip().lower()
    if len(domain) > 253 or "." not in domain or not all(
        re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label)
        for label in domain.split(".")
    ):
        raise ValueError("Введите домен без https:// и пути")
    admin = input("Логин владельца (строчные латинские буквы, цифры, дефис): ").strip()
    if not re.fullmatch(r"[a-z][a-z0-9-]{0,55}", admin) or admin.endswith("-"):
        raise ValueError("Начните логин с буквы, дефис допустим только внутри логина")
    password = getpass("Пароль владельца (минимум 12 символов): ")
    if len(password) < 12 or getpass("Повторите пароль: ") != password:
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


def main():
    command = sys.argv[1:] or ["install"]
    if command not in (["install"], ["stop"], ["start"], ["inventory"]):
        raise ValueError("Используйте install, stop, start или inventory")
    if not (ROOT / "images.tar").exists() or not (ROOT / "dist-web/index.html").exists():
        raise ValueError("Распакуйте серверный архив целиком")
    if any(c in str(ROOT) for c in ",:'\n$"):
        raise ValueError("Используйте простой путь установки, например /srv/margin")
    os.umask(0o077)
    ROOT.chmod(0o700)
    lock = (ROOT / ".lock").open("a")
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    if not (ROOT / ".env").exists():
        if command != ["install"]:
            raise ValueError("Сначала запустите установку")
        initialize()
    if command == ["inventory"]:
        inventory()
        return
    if command == ["stop"]:
        stop()
        return
    if command == ["install"]:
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


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        sys.exit(str(error))
