# Production Deployment — Private MultiImageClient Sites

This repository has two production instances on one hostname: the owner's
original private image-making site (AVE) and Vibecoders AI Generation. Each
answers at `https://multiimageclient.alpha.fuseki.net/<private-path>/` with
its own secret path segment, which must never be printed or committed.
Changing the hostname, paths, TLS, or nginx is a separate migration, not a
release step.

The original runs on the colocated machine `tpbeta` as
`multiimageclient-ui.service`; Vibecoders runs beside it as
`multiimageclient-env-vibecoders-ai-generation.service`. Every release
updates both instances to the same build (owner decision, 2026-10-11).
`tpbeta` is host infrastructure, not the product target. Its other sites,
vhosts, and services are outside this repository's deployment scope.

The `--ui` web app lets everyone generate under a chosen username, see and
iterate on shared work, and open older days through a lazy-loaded archive.
Access is gated by three independent layers.

## The three layers

| Layer | What it stops | Where |
|---|---|---|
| Dedicated nginx hostname + secret path | Direct-IP scans and probes for other hosted sites never route here; hostname discovery still does not reveal the path | `nginx-multiimageclient.conf` |
| App login (username/password → long-lived cookie) | Anyone without credentials you handed out | `ui-auth.json` via `UiAuthFilePath` in settings.json |
| Loopback bind | Direct access to Kestrel; nginx is the only public listener | built-in (`127.0.0.1` only) |

## Commit and push (default agent sequence)

A request to commit and push, including the Cursor diff-tab commit-and-push
action, is a full local+production release unless the user excludes a step.
Since 2026-11-08 (owner instruction), agents also run this sequence after
every task that ends with a verified change, without a separate request.

1. Commit the requested files under the repository git safety rules.
2. Run the release gate below.
3. Push the requested branch to GitHub.
4. Rebuild and restart the workstation local `--ui` with
   `tools/restart-local-ui.sh`. That process listens on `127.0.0.1:5960`.
   In-flight local jobs die. Do not use `tools/start-ui.sh`; that file is
   the Surface/WSL launcher. On hostname `PC`, the systemd user unit
   `multi-image-client.service` (from mybrowser's
   `infrastructure/dev-app-services/`) owns `:5960`: run
   `systemctl --user restart multi-image-client.service` instead, which
   rebuilds with `dotnet run -c Release`. `tools/restart-local-ui.sh` would
   start a second copy beside the unit.
5. If the push updated `origin/master`, release both production instances:
   GitHub Actions (`ci.yml` `release` job) automatically builds the `linux-x64`
   Release tarball and streams it to `/usr/local/sbin/multiimageclient-release`
   (`deploy/receive-release.sh`), which checks helper hashes, runs the idle gate,
   and updates both original (AVE) and Vibecoders together. For a manual
   workstation release of committed `HEAD`, run `bash deploy/agent-redeploy.sh`.
   Never release one instance alone. Skip production when the push did not
   update `origin/master`. Feature-branch pushes still restart the local site.
   Both production steps change nothing while an instance has unfinished
   jobs or goal loops; see [the release idle gate](#release-idle-gate-2026-10-12).
6. Verify local `http://127.0.0.1:5960/healthz`, then the production
   checks listed after each command.

## Local server restart

The workstation launcher publishes an isolated build before stopping the verified local UI process.
It refuses unrelated listeners and checks ownership again after publishing.
Read [the local server contract](../docs/local-ui-server.md) for dependencies, logs, process records, and verification.
Restart after workstation .NET upgrades, then verify `/api/config` and `/api/status` as well as `/healthz`.

## Routine production release

`.github/workflows/ci.yml` runs the verification gate (`tools/release-gate.sh --skip-worktree-release` plus `dotnet build -c Release`) on pushes, pull requests, and `workflow_dispatch`.
On `master` pushes and `workflow_dispatch`, the `release` job runs after `verify` passes:
it publishes `linux-x64` (`deploy/package-release.sh`) on the GitHub runner and streams the
verified tarball over SSH using the `production-tpbeta` environment secret `TPBETA_MIC_RELEASE_SSH_KEY`
and pinned `deploy/known_hosts` into `/usr/local/sbin/multiimageclient-release` (`deploy/receive-release.sh`)
on `146.190.147.109`. That receiver validates SHA-256, safe archive paths, and installed helper hashes,
enforces the idle gate, and updates both the original (AVE) and Vibecoders instances from `origin/master`.
`tpbeta` carries only the .NET 10 ASP.NET Core runtime in `/home/tparkour/.dotnet` (no SDK, NuGet cache, or checkout).
Use `workflow_dispatch` with `wait_minutes` to wait for busy instances instead of exiting with status 75.

Run the local release gate before pushing (or run `bash tools/release-gate.sh` to execute all checks plus the clean-worktree Release build in one command):

```bash
node --check MultiImageClient/Ui/wwwroot/app.js
node --test MultiImageClient/Ui/tests/*.test.js
python3 -m unittest discover -s deploy -p 'test_*.py'
dotnet test MultiImageClient.sln --no-restore
git status --short --branch
```

Also build Release once from a clean worktree. Some package checks run
only in Release builds. On 2026-11-03, the ImageSharp 3.2.0 license check
passed the Debug tests and then failed both releases. ImageSharp was
removed on 2026-11-04; the Release check remains. Do not build Release
in the repo itself: the local service runs from the repo's `bin/Release`.

```bash
wt=$(mktemp -d) && git worktree add -q --detach "$wt" HEAD &&
  (cd "$wt" && dotnet build MultiImageClient.sln -c Release); git worktree remove --force "$wt"
```

Push the intended commit to GitHub only after those checks pass. When releasing manually from the home workstation instead of GitHub Actions, run:

```bash
bash deploy/agent-redeploy.sh [--wait-minutes N]
```

`agent-redeploy.sh` builds a clean detached worktree of committed `HEAD` via
`deploy/package-release.sh` and streams the tarball to `tpbeta-root`'s
`/usr/local/sbin/multiimageclient-release`, which verifies SHA-256 and helper
hashes, updates `/opt/multiimageclient` (`multiimageclient-ui.service`), and
then runs `/usr/local/lib/multiimageclient-update/update-vibecoders.sh`. It
does not touch nginx or any neighboring service. Use CI or this script for
normal releases; do not substitute host-wide rsync, service restarts, or nginx changes.

After it returns, check:

- the running build hash / commit printed by `update-vibecoders.sh` matches `HEAD`;
- both `multiimageclient-ui.service` and `multiimageclient-env-vibecoders-ai-generation.service` are active;
- loopback `/healthz` probes succeed;
- both private vhost routes still answer 401 at their login gates.

Never print the secret path, login credentials, cookies, or provider keys in
deployment output.

### Release idle gate (2026-10-12)

The owner requires releases to wait until both instances have no running work.
A restart kills in-flight jobs and goal loops.
`deploy/check-unfinished-work.py` decides from each instance's files on disk.
It sends no HTTP request, so a sleeping original stays asleep.
The update helpers run a root-owned copy of it; see
[the helper installation](#passwordless-redeploy-helper-installation).

- A job is unfinished when its `events.jsonl` changed after the current
  process started and holds no `job-done` record.
- A job from an earlier process cannot still run.
  Startup closes such a job as interrupted.
- A goal loop is unfinished while its `loop.json` status is `running`.
  Startup stops loops that an earlier process left running.
- A corrupt `loop.json` counts as running.
- An `inactive` or `failed` service has no process, so it counts as idle.
  A sleeping original is `inactive`.
- Other states, such as `activating` or `deactivating`, count as busy.

| Release step | Instances checked |
|---|---|
| `agent-redeploy.sh`, before it publishes | Original and Vibecoders |
| Update helper, before it replaces `/opt/multiimageclient` | Original, again |
| `update-vibecoders.sh`, before the swap | Vibecoders |

A busy instance makes the step exit with status 75 and change nothing.
A refused helper step also deletes the staged build.
Status 2 means an instance's state could not be read; nothing changed either.
The output names units and counts only.
Add `--wait-minutes N` to either script to poll every 30 seconds for up to N minutes.
A job submitted in the seconds between the last check and the restart still dies.

Release gently, waiting up to two hours:

```bash
bash deploy/agent-redeploy.sh --wait-minutes 120
```

## Updating Vibecoders (every release)

Since 2026-10-11, publishing always means both instances. After the original
passes the checks above, install the same build into Vibecoders using the
root-owned copy installed by `deploy/install-agent-deploy.sh`:

```bash
ssh tpbeta-root \
  '/usr/local/lib/multiimageclient-update/update-vibecoders.sh'
```

`update-shared-host.sh` deletes `~/multiimageclient-publish-staging` after installing the original service.
After a verified original-service release, the verified publish is `/opt/multiimageclient` itself.
The service writes only under `/var/lib/multiimageclient`, and the update skips `settings.json`.

The script performs these steps and prints no private path:

1. It exits with status 75 and changes nothing while Vibecoders has unfinished jobs or goal loops.
   The [release idle gate](#release-idle-gate-2026-10-12) defines unfinished work.
   Rerun it after that work finishes, or add `--wait-minutes N`.
   The release stays incomplete until it succeeds.
2. It runs the root-owned `create-environment.py update --id vibecoders-ai-generation --publish /opt/multiimageclient`.
   That command restarts only the Vibecoders service and waits for its loopback `/healthz`.
   It deletes the replaced build during the swap, even when the new build fails to start.
   Before staging, it writes the `gc-heap-limit.conf` drop-in: 62.5% of the unit's live `MemoryHigh` (2026-10-12).
3. It verifies that the installed tree equals `/opt/multiimageclient`.
4. It prints the service start time and the running process's `gc_heap_limit`, and stops when that value is absent.
   It requires loopback `/healthz` 200 and the login gate's 401 through the manifest `privatePath`.

No site keeps a recovery copy of any build (owner decision, 2026-10-11).
Recover from a failed release by rebuilding and redeploying from the repository.
Any further environment updates only when explicitly selected, through the same `create-environment.py update` command.

## Updating .NET on the host (2026-11-04)

Both instances run framework-dependent on the shared .NET 10 runtime in `/home/tparkour/.dotnet`.
No other service on the host uses that copy, and apt does not update it.
Microsoft publishes .NET patches monthly, usually on the second Tuesday, and sometimes between.
Install the newest .NET 10 ASP.NET Core runtime (pruning versions older than the newest two) as `tparkour`:

```bash
ssh tpbeta-root 'sudo -u tparkour -H bash -s -- --runtime-only --prune' < deploy/update-dotnet.sh
```

On the workstation (which builds releases and runs tests), run `bash deploy/update-dotnet.sh [--prune]` for the full SDK.

`update-dotnet.sh` runs Microsoft's `dotnet-install.sh --channel 10.0` with `--skip-non-versioned-files`.
Linux refuses to overwrite a running program, and both services run the `dotnet` launcher.
The script therefore takes the new launcher from the downloaded archive and replaces the old one by rename.
Running services keep the old file until the release restarts them, and `--prune` keeps the newest two runtimes so un-restarted processes keep their mapped libraries.
The script also deletes usage reports that the SDK queued before the opt-out.

Then release both instances as usual.
The app starts on the newest installed 10.0 runtime, so the release restart applies the patch.
Check the runtime each running service loaded:

```bash
ssh tpbeta-root 'for s in multiimageclient-ui multiimageclient-env-vibecoders-ai-generation; do p=$(systemctl show -p MainPID --value $s.service); echo "$s $(grep -m1 -o "Microsoft.NETCore.App/[0-9.]*" /proc/$p/maps)"; done'
```

The original sleeps after 15 idle minutes; run the check right after the release.
The install script keeps older runtimes and SDKs beside the new ones.
`agent-redeploy.sh` exports `DOTNET_CLI_TELEMETRY_OPTOUT=1` and `DOTNET_NOLOGO=1`; without them the SDK sends usage data to Microsoft.

| Date | Runtime before | Runtime after | SDK after |
|---|---|---|---|
| 2026-11-04 | 10.0.10 (installed 2026-08-05) | 10.0.14 | 10.0.403 |

## Root release helper installation

Release tarballs are received on `tpbeta` by five root-owned scripts installed by
`deploy/install-agent-deploy.sh` (`receive-release.sh` → `/usr/local/sbin/multiimageclient-release`,
`update-shared-host.sh` → `/usr/local/sbin/multiimageclient-update`, and
`check-unfinished-work.py`, `create-environment.py`, `update-vibecoders.sh` →
`/usr/local/lib/multiimageclient-update/`). Rerun whenever any of those five files changes:

```bash
tar -C deploy -cf - . | ssh tpbeta-root 'd=$(mktemp -d) && tar -C "$d" -xf - && bash "$d/install-agent-deploy.sh" --src-dir "$d" && rm -rf "$d"'
```

Root release steps must never execute a file that an unprivileged user can edit;
`deploy/test_release_helper.py` checks this rule for the receiver, original updater,
and Vibecoders updater, and `receive-release.sh` refuses any release whose
`deploy-helpers.sha256` manifest disagrees with the five installed root-owned helpers.

## Setup steps

1. **App**: publish under `/opt/multiimageclient`; keep the private settings
   separately under `/etc/multiimageclient/settings.json`. The systemd unit
   selects it with `MULTIIMAGECLIENT_SETTINGS`, so no secret file sits in the
   code tree. The following is a conservative **greenfield baseline**, not a
   snapshot of current production:
   ```json
   "UiAuthFilePath": "/etc/multiimageclient/ui-auth.json",
   "ImageDownloadBaseFolder": "/var/lib/multiimageclient/saves",
   "LogFilePath": "/var/lib/multiimageclient/logs/multiimageclient.log",
   "UiMaxConcurrentJobs": 1,
   "UiMaxConcurrentGenerators": 2,
   "UiMaxPendingJobs": 64,
   "UiTargetConcurrency": {
     "openai": 2,
     "xai-api": 1,
     "grok-web-ws": 1,
     "google": 2,
     "bfl": 2,
     "ideogram": 1,
     "recraft": 1,
     "comfyui": 1
   },
   "UiMinimumFreeDiskBytes": 3221225472
   ```
   `UiMaxConcurrentGenerators` is the process-wide request cap.
   `UiTargetConcurrency` applies provider/account caps beneath it.
   `UiMaxConcurrentJobs` now gates only memory-heavy contact-sheet
   finalization, so one slow job does not prevent later jobs from using
   unrelated targets.
   Current production was verified 2026-08-06 at 1 finalizer, 14 aggregate
   requests, default 64 pending jobs, scheduler-default lane caps, and a 3 GiB
   reserve. `/etc/multiimageclient/settings.json` is the source of truth for
   live app-level caps.
2. **Auth file**: copy `ui-auth.example.json` to
   `/etc/multiimageclient/ui-auth.json`. The file is version 2: `enabled` must
   be `true`, `secret` must be at least 32 characters
   (`openssl rand -hex 24`), and each account stores a PBKDF2-SHA256 hash
   rather than a password. Generate a hash with
   `python3 deploy/migrate-ui-auth-v1-to-v2.py --emit-hash 'passphrase'`.
   The example file's hashes are for `example-passphrase-not-for-production`
   and `another-example-passphrase-not-for-production`; replace them. A
   version-1 plaintext file is a hard startup error. Stop
   `multiimageclient-ui` before migrating an existing production file: the
   old binary cannot read version 2, and the new binary rejects version 1.
   Then run
   `python3 deploy/migrate-ui-auth-v1-to-v2.py /etc/multiimageclient/ui-auth.json`
   (keeps `ui-auth.json.pre-hash-v1` until you verify login, then delete that
   plaintext backup), deploy the new binary, and start the unit. Existing
   cookies die at migration; everyone logs in again. Make both config files
   `root:multiimageclient` mode `0640`; never commit either one.
   - **Invalidate someone**: delete their account line, or replace their
     `passwordHash`. Their saved browser cookie dies within ~1 second (the
     file is re-read on change). No restart needed.
   - Blank `UiAuthFilePath` = auth off (local development unchanged).
     `enabled: false` is rejected, not an open mode.
3. **systemd**: create the unprivileged `multiimageclient` system user, then
   install `multiimageclient-ui.service`. It confines writes to
   `/var/lib/multiimageclient`, caps memory/CPU/I/O, and gives the process no
   Linux capabilities.
4. **nginx**: `nginx-multiimageclient.conf` is a named vhost, never a default
   vhost. This is intentional on shared nginx servers: it cannot take routing
   away from existing applications. Replace `REPLACE_HOSTNAME` and the
   `REPLACE-WITH-LONG-RANDOM-SEGMENT` secret path (`openssl rand -hex 16`).
   Share the full URL `https://host/SECRET/` only with your friends.
5. **TLS without disturbing other vhosts**: first install only the template's
   port-80 server and ACME location, validate with `nginx -t`, and reload.
   Then run:
   ```sh
   certbot certonly --webroot -w /var/www/letsencrypt \
     -d REPLACE_HOSTNAME --non-interactive --agree-tos \
     --register-unsafely-without-email
   ```
   Install the final TLS block, run `nginx -t` again, then reload (never
   restart) nginx. Note: every issued
   certificate is published in public certificate-transparency logs, so the
   HOSTNAME is discoverable — that's why the secret is in the PATH, which CT
   logs never see.

## How users experience it

- First visit: minimal login page. One login, then the cookie lasts ~10 years
  (until you revoke it).
- Top bar: "creating as [name]" — required before generating, saved in the
  browser, prefilled with their login name. Filter chips (`everyone` /
  per-person) control whose jobs are shown; multi-select works.
- The feed shows today's jobs live; the archive below lists earlier days
  (yesterday, then dated) and loads a day's full history on click — with
  working copy-prompt, set-active, and image viewer.

## Operational notes

- All history lives under `{ImageDownloadBaseFolder}/UiHistory/` +
  `saves/<day>/`; the archive endpoints serve straight from what
  `UiJobStorage` already persists. Server restarts keep everything.
- **Do not move the saves folder between OSes**: `images.json` records
  absolute paths, so history written under `/mnt/c/...` (WSL) or `C:\...`
  (Windows) only serves images on the OS that wrote it.
- Watch spend in the UI cost bar per session; the SQLite generation archive
  records per-attempt costs for real accounting.
- On colocated hosts, the free-space guard rejects new image/video jobs before
  reading uploads once the configured reserve is reached. Active jobs are
  still allowed to finish; reserve several GiB above their plausible output.

## Public prompt sharing migration (2026-09-17)

The owner authorized public prompt pages with per-post confirmation.
Read [the public sharing contract](../docs/public-prompt-sharing.md).
Run `deploy/install-public-sharing.py --environment original` as Linux root.
For the approved Vibecoders instance, run it with `--environment vibecoders-ai-generation`.
The installer provisions their common thread directory and selected service permissions.
Configure a valid bot token before enabling sends.
The installer adds only the selected instance's `/shared/<environment>/` route and sharing settings.
It backs up the existing configuration, validates nginx, and reloads nginx.
The private route and other services remain unchanged.
Then run the normal release above, which updates both instances.
Verify anonymous unknown tokens return 404 without revealing the private address.
Do not publish existing private prompts or post test messages during release checks.

## Discord account request activation (2026-09-20)

Read [the account contract](../docs/workspaces-prd.md#discord-account-requests-2026-09-20) before enabling signup.
The implementation defaults to off and requires no new nginx location.
Both public sites link to the original controller's existing `/shared/original/signup` route.
The controller uses its existing Vibecoders bot credential and webhook destination.

1. Pause **Discord account requests** before upgrading an existing automatic-delivery installation.
2. Configure `DiscordAccountReviewerId` with Brouhahaha's verified permanent Discord ID on the original controller.
3. Run the normal release gate and original-service release.
4. Update Vibecoders through `deploy/update-vibecoders.sh`.
5. Verify both selected services run compatible code before changing the shared registry or accepting Discord accounts.
6. Enable **Discord account requests** for Vibecoders AI Generation in administration, then select **Save configuration**.
7. Verify both public image pages link to the controller's public signup form.
8. Verify the claim page opens without signing in or consuming a token.

Verify **Administration → Discord account requests** loads without sending messages.
The owner must click **Test**, check the Brouhahaha DM, then click **Confirmed, send to user**.
An ordinary release check must not click either delivery control.
New review tickets require a compatible controller parser; preserve them during rollback planning.
The September 21 update makes issued DM links reusable without expiry.
Its controller ticket records use zero expiry and an optional `accountTokenHash` credential binding.
Older controllers reject these records. Never remove binding fields to force a rollback.
Retained older tickets remain usable; previously pruned tickets cannot be recovered.
The 30-minute owner-test deadline and 24-hour unconfirmed request deadline remain unchanged.

New shared account records contain `discordUserId`; enabled environment records contain `discordAccountRequests`.
Older application versions reject these fields.
Do not enable signup while an older reader remains running.
Disable signup before investigating delivery or account-creation failures.
Disabling signup preserves established accounts and does not make their records readable by older versions.
Preserve current accounts and memberships during recovery; never delete new fields to force an incompatible rollback.
Use recipient-approved requests for any live DM check. Ordinary release checks send no Discord messages.
Do not print DM tokens, existing credentials, or the private site prefix.

Development verification uses `DiscordAccountRequestTests` and `tools/test-discord-account-requests.cjs` with mocked Discord responses.
Run `tools/test-discord-account-reviews.cjs` for the owner controls and lost-response recovery.
Set `MIC_DISCORD_SIGNUP_FIXTURES` to a temporary directory during the C# tests and the browser check.

## Additional isolated environments

See [the environment setup guide](../docs/workspaces-prd.md#operator-setup-and-recipient-flow).
Use `create-environment.py` to prepare, install, or update an explicitly selected additional instance.
It creates another private path under the existing hostname.
It preserves the original service and its data.
Routine releases above update the original and Vibecoders; any further instance updates only when explicitly selected.


### Global administration bootstrap (2026-09-09)

Run `sudo bash deploy/install-environment-controller.sh` on the production host after updating its checkout.
The script preserves existing account hashes and prepares the selected Vibecoders environment.
Release the original application through `deploy/agent-redeploy.sh`.
Then run `sudo systemctl enable --now multiimageclient-environment-controller.timer`.
Run the controller service once and verify both public sites before reporting completion.
Use the existing owner username and password; do not generate another owner account.
See the [canonical global-account contract](../docs/workspaces-prd.md) for permissions, data boundaries, and capacity limits.

## Original on-demand lifecycle (2026-09-09)

The owner selected socket activation for the original environment; Vibecoders remains resident.
Release the socket-aware binary, then run `python3 deploy/install-original-on-demand.py` as root on the production host.
The installer preserves the URL and enables `multiimageclient-ui.socket` on the existing loopback port.
The original application exits after 15 idle minutes, provided no jobs, requests, or goal loops remain active.
The next connection wakes it. Existing passwords and stored work remain unchanged.
Health probes do not extend the idle timeout, but probing a sleeping socket wakes the application.
Use `systemctl is-active multiimageclient-ui.socket` to check availability without waking it.
Routine releases stop the activation socket before stopping the original service and restore it before verification.
Read [the lifecycle contract](../docs/workspaces-prd.md#original-environment-sleeps-on-demand-2026-09-09) before changing these units.
