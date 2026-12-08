from pathlib import Path
import re
import unittest

deploy = Path(__file__).parent
release_line = "release=/usr/local/sbin/multiimageclient-release\n"
checker_line = "checker=/usr/local/lib/multiimageclient-update/check-unfinished-work.py\n"
env_tool_line = "env_tool=/usr/local/lib/multiimageclient-update/create-environment.py\n"
vibecoders_line = "vibecoders=/usr/local/lib/multiimageclient-update/update-vibecoders.sh\n"


def read(name):
    return (deploy / name).read_text(encoding="utf-8")


def code_lines(text):
    return [line for line in text.splitlines() if not line.lstrip().startswith("#")]


# Every file executed as root during a release must be a root-owned copy that
# cannot be edited by unprivileged users, and tarballs must be verified safely.
class ReleaseHelperTests(unittest.TestCase):
    def test_helper_runs_only_the_root_owned_checker_copy_and_root_staging(self):
        helper = read("update-shared-host.sh")
        self.assertIn(checker_line, helper)
        code = "\n".join(code_lines(helper))
        self.assertNotIn("BASH_SOURCE", code)
        self.assertNotIn("multiimageclient-publish-staging", code)
        self.assertIn("^/var/tmp/mic-staging-[A-Za-z0-9]{6}$", code)
        self.assertIn("stat -c %u", code)
        self.assertNotIn("check-unfinished-work.py", code.replace(checker_line.strip(), ""))
        runs = [line for line in code_lines(helper) if "python" in line]
        self.assertEqual(len(runs), 2)
        for line in runs:
            self.assertIn('/usr/bin/python3 -I "$checker"', line)

    def test_vibecoders_runs_only_root_owned_tools_without_server_checkout(self):
        script = read("update-vibecoders.sh")
        for expected in (checker_line, env_tool_line, vibecoders_line):
            self.assertIn(expected, script)
        code = "\n".join(code_lines(script))
        self.assertNotIn("BASH_SOURCE", code)
        self.assertNotIn("/home/tparkour/multiImageClient", code)
        python_runs = [line for line in code_lines(script) if "python" in line]
        self.assertEqual(len(python_runs), 3)
        self.assertIn('/usr/bin/python3 -I "$checker"', python_runs[0])
        self.assertIn('/usr/bin/python3 -I "$env_tool"', python_runs[1])
        self.assertIn('/usr/bin/python3 -I - "$manifest"', python_runs[2])

    def test_receiver_validates_command_tar_members_and_helper_hashes(self):
        receiver = read("receive-release.sh")
        self.assertIn(checker_line, receiver)
        self.assertIn("updater=/usr/local/sbin/multiimageclient-update\n", receiver)
        self.assertIn(vibecoders_line, receiver)
        code = "\n".join(code_lines(receiver))
        self.assertNotIn("BASH_SOURCE", code)
        self.assertIn("release-tarball", code)
        self.assertIn("3<&0", code)
        self.assertNotIn("sys.stdin.buffer", code)
        self.assertIn("max_bytes = 250 * 1024 * 1024", code)
        self.assertIn("member.isreg() or member.isdir()", code)
        self.assertIn("is_relative_to(staging_root)", code)
        self.assertIn('/usr/bin/python3 -I "$checker"', code)
        self.assertIn('rm -f "$manifest"', code)
        self.assertLess(code.index('rm -f "$manifest"'), code.index('"$updater" --staging "$staging"'))
        self.assertLess(code.index('"$updater" --staging "$staging"'), code.index('"$vibecoders" --commit "$commit"'))
        python_runs = [
            line for line in code_lines(receiver)
            if "python" in line and not line.strip().startswith(("import ", "raise "))
        ]
        for line in python_runs:
            self.assertIn("/usr/bin/python3 -I", line)

    def test_installer_copies_dependencies_root_owned_before_callers(self):
        installer = read("install-agent-deploy.sh")
        for expected in (release_line, checker_line, env_tool_line, vibecoders_line):
            self.assertIn(expected, installer)
        self.assertIn("helper=/usr/local/sbin/multiimageclient-update\n", installer)
        checker = installer.index('install -o root -g root -m 0644 "$src_checker" "$checker"')
        env_tool = installer.index('install -o root -g root -m 0644 "$src_env_tool" "$env_tool"')
        vibecoders = installer.index('install -o root -g root -m 0755 "$src_vibecoders" "$vibecoders"')
        helper = installer.index('install -o root -g root -m 0755 "$src_update" "$helper"')
        release = installer.index('install -o root -g root -m 0755 "$src_release" "$release"')
        self.assertLess(checker, helper)
        self.assertLess(checker, vibecoders)
        self.assertLess(env_tool, vibecoders)
        self.assertLess(helper, release)
        self.assertLess(vibecoders, release)

    def test_packager_and_receiver_agree_on_helper_manifest_paths(self):
        packager = read("package-release.sh")
        receiver = read("receive-release.sh")
        packager_paths = set(re.findall(r'"deploy/[^:]+:(/usr/local/[^"]+)"', packager))
        receiver_paths = set(re.findall(r'"(/usr/local/[^"]+)"', receiver))
        expected = {
            "/usr/local/sbin/multiimageclient-release",
            "/usr/local/sbin/multiimageclient-update",
            "/usr/local/lib/multiimageclient-update/check-unfinished-work.py",
            "/usr/local/lib/multiimageclient-update/create-environment.py",
            "/usr/local/lib/multiimageclient-update/update-vibecoders.sh",
        }
        self.assertEqual(packager_paths, expected)
        self.assertTrue(expected.issubset(receiver_paths))

    def test_workstation_redeploy_uses_clean_worktree_and_streams_tarball(self):
        redeploy = read("agent-redeploy.sh")
        self.assertIn("git -C \"$repo\" worktree add -q --detach \"$wt\" HEAD", redeploy)
        self.assertIn("package-release.sh", redeploy)
        self.assertIn("/usr/local/sbin/multiimageclient-release", redeploy)
        self.assertNotIn("sudo -u tparkour", redeploy)

    def test_receiver_accepts_forced_command_prefix_and_rejects_bad_commands(self):
        import subprocess
        receiver = read("receive-release.sh")
        m = re.search(r"if \[\[ \$request =~ (.+?) \]\]; then", receiver)
        self.assertIsNotNone(m)
        pattern = m.group(1)
        commit = "a" * 40
        sha = "b" * 64
        for req in (
            f"release-tarball {commit} {sha}",
            f"release-tarball {commit} {sha} --wait-minutes 15",
            f"/usr/local/sbin/multiimageclient-release release-tarball {commit} {sha}",
            f"/usr/local/sbin/multiimageclient-release release-tarball {commit} {sha} --wait-minutes 5",
        ):
            res = subprocess.run(
                ["bash", "-c", f'[[ "$1" =~ {pattern} ]] && printf "%s|%s|%s" "${{BASH_REMATCH[2]}}" "${{BASH_REMATCH[3]}}" "${{BASH_REMATCH[5]:-0}}"', "_", req],
                text=True, capture_output=True, check=False,
            )
            self.assertEqual(res.returncode, 0, msg=req)
            got_commit, got_sha, got_wait = res.stdout.split("|")
            self.assertEqual(got_commit, commit)
            self.assertEqual(got_sha, sha)
            expected_wait = req.split("--wait-minutes ")[1] if "--wait-minutes " in req else "0"
            self.assertEqual(got_wait, expected_wait)
        for bad in (
            "release",
            f"release-tarball {commit} short",
            f"release-tarball {commit} {sha}; id",
            f"/usr/bin/other release-tarball {commit} {sha}",
        ):
            res = subprocess.run(
                ["bash", "-c", f'[[ "$1" =~ {pattern} ]]', "_", bad],
                text=True, capture_output=True, check=False,
            )
            self.assertNotEqual(res.returncode, 0, msg=bad)


if __name__ == "__main__":
    unittest.main()
