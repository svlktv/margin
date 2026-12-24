import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

from team import overlay


class TeamConfigTest(unittest.TestCase):
    @unittest.skipUnless(shutil.which("docker"), "requires Docker Compose")
    def test_compose_merges_desk_and_private_workers(self):
        with tempfile.TemporaryDirectory() as directory:
            members = Path(directory) / "members"
            members.write_text("anna $argon2id$fixture\nmember7 $argon2id$fixture\n")
            env = dict(os.environ, MARGIN_DESK_TEAM_ADMIN="anna", MARGIN_MEMBERS_FILE=str(members),
                       MARGIN_WEB_SITE="localhost", MARGIN_WEB_ORIGIN="https://localhost",
                       MARGIN_NETWORK_FILE=f"{directory}/network", MARGIN_HEART_LINUX_BINARY=f"{directory}/heart")
            raw = subprocess.check_output(
                [sys.executable, str(Path(__file__).with_name("team.py")), "config", "--format", "json"],
                env=env,
            )
        services = json.loads(raw)["services"]
        self.assertEqual(set(services["web"]["networks"]), {"desk", "lane7", "lane-anna"})
        self.assertEqual(set(services["service-desk"]["networks"]), {"desk"})
        for name, lane in [("worker-anna", "lane-anna"), ("member7", "lane7")]:
            worker = services[name]
            self.assertEqual(set(worker["networks"]), {lane})
            self.assertEqual({mount["target"] for mount in worker["volumes"]},
                             {"/vault", "/config/any-sync.yml", "/usr/local/bin/anytypeHelper"})

    def test_adding_logins_preserves_existing_storage(self):
        original = "member7 $argon2id$fixture\n"
        base = overlay(original, "member7")
        extended = overlay("anna $argon2id$fixture\n" + original, "member7")
        member = extended["services"]["member7"]
        self.assertEqual(member, base["services"]["member7"])
        self.assertEqual(member["volumes"], ["vault7:/vault"])
        self.assertIn("worker-member7", member["networks"]["lane7"]["aliases"])
        self.assertEqual(extended["services"]["worker-anna"]["volumes"], ["vault-anna:/vault"])

    def test_each_login_gets_a_private_lane_and_volume(self):
        names = [f"employee-{i}" for i in range(128)]
        contents = "".join(f"{name} $argon2id$fixture\n" for name in names)
        config = overlay(contents, names[0])
        self.assertEqual(len(config["services"]), len(names) + 1)
        self.assertEqual(len(config["volumes"]), len(names))
        self.assertEqual(set(config["services"]["web"]["networks"]), set(config["networks"]))
        for name in names:
            worker = config["services"]["worker-" + name]
            self.assertEqual(list(worker["networks"]), ["lane-" + name])
            self.assertEqual(worker["volumes"], ["vault-" + name + ":/vault"])

    def test_rejects_invalid_or_duplicate_logins_and_missing_owner(self):
        entry = "anna $argon2id$fixture\n"
        for invalid in ["anna", "user.name", "User", "-bad", "bad-", "a" * 57]:
            with self.subTest(login=invalid), self.assertRaises(ValueError):
                overlay(entry + invalid + " $argon2id$fixture", "anna")
        with self.assertRaises(ValueError):
            overlay(entry, "missing")

    def test_password_change_recreates_proxy_without_exposing_hash(self):
        before = overlay("anna $argon2id$first", "anna")
        after = overlay("anna $argon2id$second", "anna")
        self.assertNotEqual(before["services"]["web"], after["services"]["web"])
        self.assertNotIn("argon2id", str(after))


if __name__ == "__main__":
    unittest.main()
