"""Cross-build the Tauri client from the repository root with MinGW and NSIS."""
import os
from pathlib import Path
import shutil
import subprocess
import sys

output = Path(sys.argv[1]).resolve()
target = "x86_64-pc-windows-gnu"
desktop = Path("server/release/desktop")
build = Path(os.environ.get("CARGO_TARGET_DIR", desktop / "target")) / target / "release"
subprocess.run([
    "cargo", "build", "--manifest-path", str(desktop / "Cargo.toml"),
    "--locked", "--release", "--target", target,
], check=True)
loader, = build.glob("build/webview2-com-sys*/**/out/x64/WebView2Loader.dll")
output.mkdir(exist_ok=True)
shutil.copy(build / "margin-team.exe", output / "Margin.exe")
shutil.copy(loader, output)
shutil.copy("src-tauri/icons/margin.ico", output)
shutil.copy("server/release/windows.nsi", output)
subprocess.run(["makensis", "windows.nsi"], cwd=output, check=True)
