"""Run Docker Compose with a private Heart service for each Caddy login."""
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parent
COMPOSE = ["docker", "compose", "-f", "compose.yml", "-f", "compose.desk.yml"]


def roster(contents):
    names = set()
    for number, line in enumerate(contents.splitlines(), 1):
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        fields = line.split()
        if len(fields) != 2 or not fields[1].startswith("$argon2id$"):
            raise ValueError(f"Expected login and Argon2id hash on line {number}")
        login = fields[0]
        if not re.fullmatch(r"[a-z][a-z0-9-]*", login) or login.endswith("-") or len("worker-" + login) > 63:
            raise ValueError(f"Invalid login on line {number}")
        if login in names:
            raise ValueError(f"Duplicate login on line {number}")
        names.add(login)
    return sorted(names)


def overlay(contents, admin):
    names = roster(contents)
    if admin not in names:
        raise ValueError("MARGIN_DESK_TEAM_ADMIN must be in the members file")
    # Changing a bind-mounted credential file alone does not reload Caddy.
    web = {"networks": [], "labels": {"margin.roster": hashlib.sha256(contents.encode()).hexdigest()}}
    services = {"web": web}
    config = {"services": services, "networks": {}, "volumes": {}}
    for login in names:
        # Keep existing memberN deployments attached to their original vaultN.
        legacy = re.fullmatch(r"member([1-9][0-9]*)", login)
        suffix = legacy[1] if legacy else "-" + login
        lane = "lane" + suffix
        vault = "vault" + suffix
        host = "worker-" + login
        service = login if legacy else host
        web["networks"].append(lane)
        config["networks"][lane] = {}
        config["volumes"][vault] = {}
        services[service] = {
            "extends": {"file": "compose.heart.yml", "service": "worker"},
            "networks": {lane: {"aliases": [host]}},
            "volumes": [vault + ":/vault"],
        }
    return config


def main(args):
    # Let Compose resolve the project's .env, overrides and relative paths.
    raw = subprocess.check_output(COMPOSE + ["config", "--format", "json"], cwd=ROOT)
    services = json.loads(raw)["services"]
    mounts = services["web"]["volumes"]
    path = next(m["source"] for m in mounts if m["target"] == "/etc/caddy/members")
    admin = services["service-desk"]["environment"]["MARGIN_DESK_TEAM_ADMIN"]
    config = overlay(Path(path).read_text(), admin)
    if args == ["build"]:
        # Every worker uses the same image.
        args += [next(name for name in config["services"] if name != "web"), "service-desk"]
    return subprocess.run(COMPOSE + ["-f", "-", *args], cwd=ROOT, text=True, input=json.dumps(config)).returncode


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        sys.exit(str(error))
