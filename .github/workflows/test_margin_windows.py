"""Run the installed WebView2 client against the actual portal on a disposable HTTPS origin."""
import datetime
import ipaddress
import os
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile
import threading
import time

import psutil
from argon2 import PasswordHasher
from cryptography import x509
from cryptography.fernet import Fernet
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from pywinauto import Desktop
from pywinauto.keyboard import send_keys
from flask import request, g
from werkzeug.serving import make_server

ORIGIN = "https://127.0.0.1:18443"


def certificate(root):
    now = datetime.datetime.now(datetime.timezone.utc)
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, "Margin test")])
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name)
            .public_key(key.public_key()).serial_number(x509.random_serial_number())
            .not_valid_before(now - datetime.timedelta(minutes=1))
            .not_valid_after(now + datetime.timedelta(hours=1))
            .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]), False)
            .sign(key, hashes.SHA256()))
    (root / "cert.pem").write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    (root / "key.pem").write_bytes(key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    return cert.fingerprint(hashes.SHA1()).hex()


def serve(root, password, login, account):
    for name in ("config", "status", "data"):
        (root / name).mkdir()
    (root / "config/key").write_bytes(Fernet.generate_key())
    (root / "config/owner").write_text(PasswordHasher().hash(password))
    os.environ.update(MARGIN_PORTAL_ROOT=str(root), MARGIN_WEB_ORIGIN=ORIGIN, MARGIN_DESK_TEAM_ADMIN="installer")
    sys.path.insert(0, str(Path("server/release/portal").resolve()))
    from portal import app, database, redirect

    with database() as db:
        slot = db.execute("SELECT slot FROM users").fetchone()[0]
        (root / "status" / slot).touch()

    @app.after_request
    def observe(response):
        if request.path == "/team/login" and response.status_code == 200:
            login.set()
        if request.path == "/team/account" and response.status_code == 200 and g.user["login"] == "installer":
            account.set()
        return response

    @app.get("/margin.webmanifest")
    def manifest():
        return {"name": "Margin"}

    @app.get("/")
    def home():
        return redirect("/team/account")

    server = make_server("127.0.0.1", 18443, app, threaded=True,
                         ssl_context=(str(root / "cert.pem"), str(root / "key.pem")))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def measure_idle(pid):
    """Sample the installed client and its WebView2 tree on the account page."""
    parent = psutil.Process(pid)

    def sample():
        metrics = {}
        for process in [parent, *parent.children(recursive=True)]:
            try:
                cpu = process.cpu_times()
                metrics[process.pid] = (cpu.user + cpu.system, process.memory_info().private)
            except psutil.NoSuchProcess:
                continue
        return metrics

    time.sleep(5)
    before = sample()
    start = time.monotonic()
    time.sleep(30)
    after = sample()
    elapsed = time.monotonic() - start
    cpu = sum(after[key][0] - before[key][0] for key in after.keys() & before.keys())
    private = sum(memory for _, memory in after.values())
    print(f"Margin account idle: {len(after)} processes, {private / 2**20:.1f} MiB private bytes, "
          f"{100 * cpu / elapsed:.2f}% of one CPU over {elapsed:.1f}s")


def test_login(executable):
    with tempfile.TemporaryDirectory() as work:
        root = Path(work)
        thumbprint = certificate(root)
        password = secrets.token_hex(24)
        login, account = threading.Event(), threading.Event()
        server = serve(root, password, login, account)
        subprocess.run(["certutil", "-f", "-addstore", "Root", str(root / "cert.pem")], check=True)
        try:
            process = subprocess.Popen([executable])
            try:
                time.sleep(5)
                send_keys(ORIGIN + "{ENTER}")
                if not login.wait(30):
                    raise RuntimeError("HTTPS login form did not open")
                time.sleep(2)
                window = Desktop(backend="uia").window(process=process.pid, title_re=".*Margin.*")
                window.set_focus()
                fields = window.descendants(control_type="Edit")
                print("Login fields:", len(fields))
                if len(fields) != 2:
                    raise RuntimeError("Missing login fields")
                fields[0].click_input()
                send_keys("installer")
                fields[1].click_input()
                send_keys(password + "{ENTER}")
                if not account.wait(30):
                    raise RuntimeError("Login failed")
                print("Margin HTTPS login passed")
            finally:
                process.terminate()
                process.wait(15)
            account.clear()
            time.sleep(2)
            process = subprocess.Popen([executable])
            try:
                if not account.wait(30):
                    raise RuntimeError("Saved server and account did not reopen")
                measure_idle(process.pid)
                print("Margin restart with saved address and account passed")
            finally:
                process.terminate()
                process.wait(15)
        finally:
            server.shutdown()
            subprocess.run(["certutil", "-f", "-delstore", "Root", thumbprint], check=True)


if __name__ == "__main__":
    test_login(sys.argv[1])
