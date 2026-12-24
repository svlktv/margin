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

from argon2 import PasswordHasher
from cryptography import x509
from cryptography.fernet import Fernet
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from playwright.sync_api import sync_playwright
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


def serve(root, password):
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


def page_at(browser, url):
    for _ in range(120):
        for context in browser.contexts:
            for page in context.pages:
                if page.url.startswith(url):
                    return page
        browser.contexts[0].pages[0].wait_for_timeout(250) if browser.contexts[0].pages else time.sleep(.25)
    raise RuntimeError("WebView did not reach " + url)


def test_login(executable):
    with sync_playwright() as api, tempfile.TemporaryDirectory() as work:
        root = Path(work)
        thumbprint = certificate(root)
        password = secrets.token_urlsafe(24)
        server = serve(root, password)
        subprocess.run(["certutil", "-user", "-addstore", "Root", str(root / "cert.pem")], check=True)
        try:
            env = dict(os.environ, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=19989",
                       WEBVIEW2_USER_DATA_FOLDER=str(root / "profile"))
            process = subprocess.Popen([executable], env=env)
            try:
                for _ in range(45):
                    try:
                        browser = api.chromium.connect_over_cdp("http://127.0.0.1:19989", timeout=1500)
                        break
                    except Exception:
                        time.sleep(1)
                else:
                    raise RuntimeError("WebView2 not available")
                setup = page_at(browser, "http://tauri.localhost")
                setup.locator("input[name=address]").fill(ORIGIN)
                setup.locator("button").click(no_wait_after=True)
                page = page_at(browser, ORIGIN + "/team/login")
                page.locator("[name=login]").fill("installer")
                page.locator("[name=password]").fill(password)
                page.locator("button").click()
                page.wait_for_url(ORIGIN + "/team/account")
                page.get_by_text("installer", exact=True).first.wait_for()
                page.reload()
                page.get_by_text("installer", exact=True).first.wait_for()
                print("Margin HTTPS login and account reload passed")
                browser.close()
            finally:
                process.terminate()
                process.wait(15)
        finally:
            server.shutdown()
            subprocess.run(["certutil", "-user", "-delstore", "Root", thumbprint], check=True)


if __name__ == "__main__":
    test_login(sys.argv[1])
