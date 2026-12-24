"""Check kernel-enforced limits, not just the Docker request."""
from decimal import Decimal
from pathlib import Path
import sys


def verify(memory, cpus, values):
    ram, quota, period = values.split()
    if ram == "max" or int(ram) != int(memory) * 1048576:
        raise ValueError("Unexpected memory.max: " + ram)
    if quota == "max" or Decimal(quota) != Decimal(cpus) * int(period):
        raise ValueError("Unexpected cpu.max: " + quota + " " + period)


if __name__ == "__main__":
    group = Path("/sys/fs/cgroup")
    if (group / "cgroup.controllers").exists():
        files = ["memory.max", "cpu.max"]
    else:
        files = ["memory/memory.limit_in_bytes", "cpu/cpu.cfs_quota_us", "cpu/cpu.cfs_period_us"]
    verify(*sys.argv[1:], " ".join((group / name).read_text() for name in files))
