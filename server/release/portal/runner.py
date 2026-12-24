"""Offline worker controller. No HTTP listener or network. Only opaque slot IDs enter Docker."""
from contextlib import closing
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import time

ROOT = os.environ["MARGIN_ROOT"]
STATUS = Path("/status")
LABEL = "org.margin.team.worker"


def docker(*args):
    return subprocess.check_output(["docker", *args], text=True, timeout=60).strip()


def accepting_requests(name):
    result = subprocess.run(
        ["docker", "exec", name, "/bin/bash", "-c", "true </dev/tcp/127.0.0.1/31008"],
        timeout=10, stderr=subprocess.DEVNULL,
    )
    return result.returncode == 0


def reconcile():
    with closing(sqlite3.connect("file:/data/team.db?mode=ro", uri=True)) as db:
        slots = {row[0] for row in db.execute("SELECT slot FROM users WHERE enabled=1")
                 if re.fullmatch("[0-9a-f]{32}", row[0])}
    existing = set(docker("ps", "-a", "--filter", "label=" + LABEL, "--format", "{{.Names}}").splitlines())
    running = set(docker("ps", "--filter", "label=" + LABEL, "--filter", "status=running",
                         "--format", "{{.Names}}").splitlines())
    restarting = set(docker("ps", "--filter", "label=" + LABEL, "--filter", "status=restarting",
                            "--format", "{{.Names}}").splitlines())
    for name in existing:
        slot = name.removeprefix("margin-vault-")
        if not re.fullmatch("[0-9a-f]{32}", slot):
            continue
        if slot not in slots:
            (STATUS / slot).unlink(missing_ok=True)
            if name in running or name in restarting:
                docker("stop", name)
    for slot in slots:
        name = "margin-vault-" + slot
        if name in running:
            marker = STATUS / slot
            if not marker.exists() and accepting_requests(name):
                marker.touch()
            continue
        (STATUS / slot).unlink(missing_ok=True)
        if name in restarting:
            continue
        if name in existing:
            docker("start", name)
            continue
        docker("run", "-d", "--name", name, "--label", LABEL, "--restart", "unless-stopped",
               "--network", "margin-sync-nodes", "--read-only", "--cap-drop", "ALL",
               "--security-opt", "no-new-privileges", "--memory", "1g", "--pids-limit", "192",
               "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=160m,mode=1777",
               "-e", "MARGIN_BACKGROUND_REPORTS=1",
               "-e", "ANYTYPE_GRPCWEB_ALLOWED_ORIGINS=" + os.environ["MARGIN_WEB_ORIGIN"],
               "--mount", f"type=volume,source={name},target=/vault",
               "--mount", f"type=bind,source={ROOT}/bin/server,target=/usr/local/bin/anytypeHelper,readonly",
               "--mount", f"type=bind,source={ROOT}/sync/etc/client.yml,target=/config/any-sync.yml,readonly",
               "margin-team-worker:0.2")



# A Docker volume can retain markers from a previous boot.
for marker in STATUS.iterdir():
    if re.fullmatch("[0-9a-f]{32}", marker.name):
        marker.unlink(missing_ok=True)

while True:
    try:
        reconcile()
    except (OSError, sqlite3.Error, subprocess.SubprocessError) as error:
        print(f"Worker service: {error}", flush=True)
    time.sleep(3)
