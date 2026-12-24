"""Offline worker controller. No HTTP listener or network. Only opaque slot IDs enter Docker."""
from contextlib import closing
import os
import secrets
from pathlib import Path
import re
import sqlite3
import subprocess
import time

from limits import verify

MEMORY = os.environ["MARGIN_USER_MEMORY_MB"]
CPUS = os.environ["MARGIN_USER_CPUS"]
IDLE = int(os.environ["MARGIN_IDLE_SECONDS"])
POLICY = f"ws-{MEMORY}-{CPUS}-{int(bool(IDLE))}"
POLICY_LABEL = "org.margin.team.policy"
PROBES = {}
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


def leases():
    with closing(sqlite3.connect("file:/data/team.db?mode=ro", uri=True)) as db:
        return {slot: seen for slot, seen in db.execute("SELECT slot,last_seen FROM users WHERE enabled=1")
                if re.fullmatch("[0-9a-f]{32}", slot)}


def active(seen):
    return not IDLE or seen > time.time() - IDLE


def in_flight(name):
    # Keep long uploads and streaming calls alive even when browser timers pause.
    # Read only the worker network namespace. Ignore listeners and closed sockets.
    sockets = docker("exec", name, "cat", "/proc/net/tcp", "/proc/net/tcp6")
    for line in sockets.splitlines():
        fields = line.split()
        if len(fields) >= 4 and fields[3] == "01":
            port = int(fields[1].split(":")[-1], 16)
            if port in (8789, 31008, 47800):
                return True
    return False


def synced(name):
    # Require a fresh answer from Heart for this idle period. Unopened
    # profiles have no background session. Lost answers are retried.
    nonce, started = PROBES.get(name, ("", 0))
    if not nonce or time.monotonic() - started > 30:
        nonce = secrets.token_hex(16)
        PROBES[name] = (nonce, time.monotonic())
    answer = docker("exec", name, "/bin/bash", "-c",
                    'if [[ ! -f /tmp/margin-active ]]; then echo inactive; '
                    'elif [[ -f /tmp/margin-synced && $(cat /tmp/margin-synced) == "$1" ]]; '
                    'then echo synced; else printf %s "$1" > /tmp/margin-probe; fi', "probe", nonce)
    return answer in ("inactive", "synced")


def check_limits(name):
    values = docker("exec", name, "/bin/bash", "-c",
                    'cd /sys/fs/cgroup && if [[ -f cgroup.controllers ]]; '
                    'then cat memory.max cpu.max; '
                    'else cat memory/memory.limit_in_bytes cpu/cpu.cfs_quota_us cpu/cpu.cfs_period_us; fi')
    verify(MEMORY, CPUS, values)


def manage(slot, seen, state, policy):
    name = "margin-vault-" + slot
    marker = STATUS / slot
    running = state == "running"
    if seen is None or policy != POLICY or not running:
        marker.unlink(missing_ok=True)
    if seen is None:
        if running or state == "restarting":
            docker("stop", "--time", "30", name)
        PROBES.pop(name, None)
        return
    if state and policy != POLICY:
        # The named vault survives container replacement after a policy change.
        if running or state == "restarting":
            docker("stop", "--time", "30", name)
        docker("rm", name)
        state = None
        running = False
    if not active(seen):
        if running and in_flight(name):
            PROBES.pop(name, None)
            return
        if running and synced(name):
            marker.unlink(missing_ok=True)
            # A visitor can arrive while the sync probe is running.
            if not active(leases().get(slot, 0)):
                docker("stop", "--time", "30", name)
            PROBES.pop(name, None)
        return
    PROBES.pop(name, None)
    if running:
        if not marker.exists() and accepting_requests(name):
            try:
                check_limits(name)
            except (ValueError, subprocess.SubprocessError):
                docker("stop", name)
                raise
            marker.touch()
        return
    if state == "restarting":
        return
    if state:
        docker("start", name)
        return
    docker("run", "-d", "--name", name, "--label", LABEL, "--label", POLICY_LABEL + "=" + POLICY,
           "--restart", "on-failure:3" if IDLE else "unless-stopped",
           "--network", "margin-sync-nodes", "--read-only", "--cap-drop", "ALL",
           "--security-opt", "no-new-privileges", "--memory", MEMORY + "m", "--cpus", CPUS,
           "--pids-limit", "192", "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=160m,mode=1777",
           "-e", "MARGIN_BACKGROUND_REPORTS=1", "-e", "MARGIN_IDLE_PROBE=" + str(int(bool(IDLE))),
           "-e", "ANYTYPE_GRPCWEB_ENABLE_WEBSOCKETS=1",
           "-e", "ANYTYPE_GRPCWEB_ALLOWED_ORIGINS=" + os.environ["MARGIN_WEB_ORIGIN"],
           "--mount", f"type=volume,source={name},target=/vault",
           "--mount", f"type=bind,source={ROOT}/bin/server,target=/usr/local/bin/anytypeHelper,readonly",
           "--mount", f"type=bind,source={ROOT}/sync/etc/client.yml,target=/config/any-sync.yml,readonly",
           "margin-team-worker:0.2")


def reconcile():
    if not Path("/data/team.db").exists():
        return
    slots = leases()
    rows = docker("ps", "-a", "--filter", "label=" + LABEL, "--format",
                  '{{.Names}}|{{.State}}|{{.Label "org.margin.team.policy"}}')
    existing = {}
    for row in rows.splitlines():
        name, state, policy = row.split("|")
        if re.fullmatch("margin-vault-[0-9a-f]{32}", name):
            existing[name.removeprefix("margin-vault-")] = (state, policy)
    for slot in slots.keys() | existing.keys():
        try:
            manage(slot, slots.get(slot), *existing.get(slot, (None, None)))
        except (ValueError, OSError, subprocess.SubprocessError) as error:
            print(f"Worker {slot}: {error}", flush=True)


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
