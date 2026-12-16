# Local UI server maintenance

Reviewed 2026-09-10.

## Findings and decisions

The local server used removed .NET 10.0.11 runtime files after the workstation installed 10.0.12.
`/healthz` still returned `ok`, but `/api/status` returned HTTP 500 when loading `System.Diagnostics.Process`.
Restart the local UI after replacing its .NET runtime.
Verify `/api/config` and `/api/status` after startup, alongside `/healthz`.

The old restart script killed all matching UI processes and any process occupying the configured port.
It also stopped the server before building.
A failed build therefore left the local site unavailable.

## Startup history index cache (2026-11-19)

`UiHistory/index-cache.sqlite3` (`UiHistoryIndexCache`) caches lightweight metadata headers for completed prior-day jobs so startup avoids opening every archived `UiHistory/*/job.json` sequentially on spinning disks or during AVE's 15-minute idle-sleep wakeups.

- Disk `job.json` remains the sole source of truth.
- Startup scans directory names once, serves completed prior-day entries from the cache, and always re-reads `job.json` for new folders, current-day jobs, and unfinished (`Done == false`) jobs.
- `SaveMetadataStrict` and `RewritePersistedCreatorLogin` write through to the cache.
- Missing folders are pruned from the cache on scan; corrupt or schema-mismatched cache files are deleted and rebuilt from disk `job.json`.
- Set `UiHistoryIndexCacheDbPath` in `settings.json` to keep `index-cache.sqlite3` on local NVMe when `ImageDownloadBaseFolder` lives on NFS or SMB.
- Connections disable pooling (`Pooling = false`) so no SQLite page cache remains resident in process RAM.

## Continuous integration (2026-11-19)

`.github/workflows/ci.yml` runs on `push` to `master` and on pull requests (`ubuntu-latest`, .NET 10, Node 22, Python 3.12): restores NuGet packages, runs `bash tools/release-gate.sh --skip-worktree-release` (JS syntax checks, JS unit tests, Python deploy tests, C# unit tests), and executes `dotnet build MultiImageClient.sln -c Release --no-restore`.

## .NET toolchain on this PC (owner decision, 2026-11-04)

This PC builds with Microsoft's .NET SDK in `~/.dotnet`, not Ubuntu's
`dotnet-sdk-10.0` package. Ubuntu's 10.0.114 build crashed MSBuild in 6 of 25
`dotnet test` runs with "Internal CLR error (0x80131506)". The five examined
crashes stopped the runtime at the same instructions. Microsoft's build of the
same version crashed in 0 of 25 runs. Fisher's exact test gives two-sided
p = 0.022. Production already used Microsoft's build.

- `~/.zshrc` and `~/.profile` put `~/.dotnet` first on `PATH` and set
  `DOTNET_ROOT`, `DOTNET_CLI_TELEMETRY_OPTOUT=1`, and `DOTNET_NOLOGO=1`.
- The local service unit comes from mybrowser's
  `infrastructure/dev-app-services/install-dev-app-services.sh`, rendered with
  `DOTNET_BIN=$HOME/.dotnet/dotnet`. That adds the same environment lines.
- Ubuntu's packages stay installed; nothing on this PC calls them by path.
- Apt does not update `~/.dotnet`. After each monthly .NET release, run
  `bash deploy/update-dotnet.sh`, then restart the local service. The script
  runs Microsoft's `dotnet-install.sh --channel 10.0` and replaces the running
  `dotnet` launcher by rename; see `deploy/README.md`.
- Installed on 2026-11-04: SDK 10.0.403 with runtime 10.0.14.

## Local request guard

Decided 2026-11-03. With a blank `UiAuthFilePath` the UI has no login, so it
refuses requests that another web page could make in the owner's browser:

- `Host` must be `localhost`, a `*.localhost` name (Caddy serves
  `multi-image-client.localhost`), `127.0.0.1` or `[::1]`, with any port. DNS
  rebinding points an attacker's domain at 127.0.0.1, and the browser then
  sends that domain as `Host`; the request is refused before any endpoint runs.
- A request other than GET, HEAD or OPTIONS is refused when its `Origin` is not
  one of those hosts (`Origin: null` included) or, without `Origin`, when
  `Sec-Fetch-Site` is `cross-site`. This stops cross-site forms and fetches
  aimed at `127.0.0.1:5960`. curl and agent scripts send neither header and pass.
- Refusals get 403 with a JSON error. The first 20 per process are logged as
  `UI local guard: refused ...`.

Shared deployments set `UiAuthFilePath`, are reached through nginx under their
public hostname, and are protected by the login gate, so the guard is not
registered there. Code: `MultiImageClient/Implementation/UiLocalRequestGuard.cs`;
tests: `MultiImageClient.Tests/UiLocalRequestGuardTests.cs`.

## Restart contract

Run `tools/restart-local-ui.sh` from this checkout on Linux.
The shell entry point invokes `tools/restart_local_ui.py` with Python's standard library.
The launcher requires .NET 10, `ss`, and Python with Linux process-descriptor support.

| Requirement | Behavior |
|---|---|
| Default address | Listen on `127.0.0.1:5960`. |
| Port selection | `MIC_UI_PORT` accepts integers from 1 through 65535. |
| Exact process | Check the listener's user, working directory, executable path, and complete UI arguments before signaling. |
| Ambiguity | Refuse foreign, wildcard, multiple, or unidentified listeners. |
| Signal identity | Use a Linux process descriptor, which prevents signals from reaching a reused process identifier. |
| Build isolation | Publish into a new `.local-ui/<port>/release-*/app` directory before stopping the existing process. |
| Build failure | Retain the running server when publishing fails. |
| Shutdown | Allow 40 seconds for termination, then kill only the verified process if necessary. |
| Startup | Start the published DLL directly in a separate process session. |
| Readiness | Require the started process to own the exact loopback listener and return HTTP 200 with `ok` from `/healthz`. |
| Probe timeout | Bound each HTTP probe to two seconds and startup polling to 60 seconds. |
| Failed startup | Stop the new child and report failure. Do not claim success from another listener. |
| Concurrent restarts | Lock each checkout's configured port during publishing, shutdown, and startup. |
| Generated files | Keep only the active published directory. A startup failure after shutdown removes every release for that port. A build failure keeps the running server's release. |
| Process record | Store the verified process identifier in `.local-ui/<port>/server.pid`. Never use a saved identifier as authority to kill. |
| Logs | Use `/tmp/mic-ui-local.log`, or `/tmp/mic-ui-local-<port>.log` for other ports. `MIC_UI_LOCAL_LOG` overrides the path. |

The launcher recognizes the repository's former apphost launch and its new direct-DLL launch.
Both use `--ui`, optional explicit `--ui-port`, and optional `--ui-no-open`, in that order.
Unrecognized commands require inspection instead of broad process matching.

The launcher keeps no recovery copy of a release (owner decision, 2026-10-11).
Recovery means rebuilding from the repository.
Settings, saved images, history, and source files remain outside generated release cleanup.
The app retains its existing settings lookup and source-tree static-file selection.
The runtime remains framework-dependent, so workstation runtime replacement still requires a restart.
In-flight local jobs can be interrupted during restart.
Production releases continue to use `deploy/agent-redeploy.sh` under the existing release policy.

## Compatible dependency updates

The 2026-09-10 review updates these libraries across all referencing projects.

| Library | Before | After | Verified source |
|---|---|---|---|
| Magick.NET Core and Q16 AnyCPU | 14.16.0 | 14.17.1 | [NuGet](https://www.nuget.org/packages/Magick.NET-Q16-AnyCPU/14.17.1) |
| Microsoft.Data.Sqlite.Core | 10.0.10 | 10.0.12 | [NuGet](https://www.nuget.org/packages/Microsoft.Data.Sqlite.Core/10.0.12) |
| Newtonsoft.Json | 13.0.3 | 13.0.4 | [NuGet](https://www.nuget.org/packages/Newtonsoft.Json/13.0.4) |
| SixLabors.ImageSharp | 3.1.11 | 3.1.12 | [NuGet](https://www.nuget.org/packages/SixLabors.ImageSharp/3.1.12) |
| SixLabors.ImageSharp.Drawing | 2.1.4 | 2.1.7 | [NuGet](https://www.nuget.org/packages/SixLabors.ImageSharp.Drawing/2.1.7) |
| SQLitePCLRaw.provider.dynamic_cdecl | 3.0.4 | 3.0.5 | [NuGet](https://www.nuget.org/packages/SQLitePCLRaw.provider.dynamic_cdecl/3.0.5) |

Superseded 2026-11-04: SkiaSharp and Svg.Skia replaced Magick.NET, ImageSharp, and ImageSharp.Drawing. See [shared-site security](shared-site-security.md).
Provider SDK upgrades remain outside this server maintenance change.
These library updates preserve provider request contracts.
The baseline NuGet audit reported no known vulnerabilities in direct or transitive application packages.

## Upstream sync and local verification

The 2026-09-10 review fast-forwarded local `master` through upstream commit `5f73b3fc838018b1436264962a9e936a0d2086f2`.
This included 13 upstream commits after `9fa101cb5a6c`.
Upstream additions include GPT Image 2.5, Grok Imagine 2.0, configurable environments, and adaptive goal-loop search.
The local server runs this upstream revision with the uncommitted maintenance changes.
This task did not push code or deploy production.

The full solution passed 384 C# tests with `DOTNET_EnableWriteXorExecute=0`.
The JavaScript suites passed 24 tests, and the launcher suite passed 10 tests.
Two local restarts verified migration from the old executable and replacement of the new published-DLL process.
The running server reports .NET 10.0.12 and the exact recorded process identifier.
Health, configuration, status, jobs, goal loops, and archive-day endpoints returned HTTP 200 after restart.
The browser displayed the new model selectors and approximately 144 MiB of process memory.
The NuGet audit after the library updates reported no known vulnerabilities in direct or transitive application packages.
Compiler warnings remain.
These checks did not exercise paid provider generation or Discord posting.

## Status API

`GET /api/status` adds `processId`, `runtimeVersion`, and `processStartedAtUtc` to its existing memory and scheduler fields.
These identify the running process after a restart.
The existing authentication policy still applies.
`/healthz` remains content-free and independent of authentication.

Memory measurements use only the current process's recorded Linux control group, which defines its resource limits.
Missing membership produces unavailable values, never another service's measurements.
Without a control-group limit, the header reports this server process's working set.
An uncapped desktop control group can include unrelated applications.
The review observed 17.21 GiB for that group while the server used approximately 140 MiB.
Limited deployments retain group usage against their configured limit.
The tooltip identifies the displayed measurement and separately labels the group total.
See [shared-host-memory-budget.md](shared-host-memory-budget.md).

## Verification commands

```bash
python3 -m unittest discover -s tools/tests -p 'test_restart_local_ui.py' -v
DOTNET_EnableWriteXorExecute=0 dotnet test MultiImageClient.sln -c Release
node --test MultiImageClient/Ui/tests/*.test.js tools/tests/*.test.cjs
tools/restart-local-ui.sh
curl --fail --max-time 5 http://127.0.0.1:5960/healthz
curl --fail --max-time 5 http://127.0.0.1:5960/api/status
```

The restart tests cover build failure, startup failure after shutdown, changed port ownership, unrelated processes, and exact process termination.
`UiProcessMemoryTests` covers process identity and missing or invalid control-group membership.
The RAM-header tests distinguish desktop process memory from a limited service's total memory.
