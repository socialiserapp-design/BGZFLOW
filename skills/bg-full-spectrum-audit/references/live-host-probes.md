# Live-host probes

Code that runs on a laptop can fail on the host for reasons no test shows: a missing binary, a disabled kernel feature, no fonts, a blocked network call. This step proves each runtime dependency where the product actually runs.

## Two modes

The user chooses one at startup.

| Mode | Allowed | Not allowed |
|---|---|---|
| Read-only probe | version checks, capability checks, reading config and headers, listing | starting jobs, writing data, spending money, changing settings |
| Real end-to-end run | one real journey through the product inside the stated spend cap, on a test account | anything past the cap, customer accounts or data, a second run to "make sure" |

A real run needs the user's explicit choice and a cap. Before any retry, check whether the first attempt actually completed; a timeout is not proof that it failed.

## What to probe

`artifacts/runtime-probe-plan.md` lists every dependency the scan found with a suggested command. Typical ones:

| Dependency | Read-only probe on the host |
|---|---|
| Chromium | `chromium --version \|\| google-chrome --version` |
| Chromium sandbox | `cat /proc/sys/kernel/unprivileged_userns_clone; id -u` |
| FFmpeg | `ffmpeg -version \| head -n 1 && ffprobe -version \| head -n 1` |
| `unshare` and namespaces | `command -v unshare && unshare --net true && echo NETNS_OK` |
| Fonts | `fc-list \| wc -l` and the specific family the product needs |
| Native bindings | `node -e "require('<module>'); console.log('LOAD_OK')"` |
| System packages | `dpkg -s <package> \| head -n 2` |
| CSP | `curl -sI <public-url> \| grep -i content-security-policy` |
| Network reach | `curl -sS -o /dev/null -w "%{http_code}" <required-upstream>` |

Adapt the command to the host. A container host may only allow a one-off command through its own CLI; a serverless host may have no shell at all, in which case the probe is a deployed read-only diagnostic route or the host's own logs.

## Getting to the host

Use only access that already exists and is authorised: SSH, the host's CLI already signed in to the right project, or a read-only diagnostic the product already exposes. Do not switch accounts, create credentials or change deployment settings to get in. The startup self-check says which host tools are present; presence is not proof of sign-in, so the first command confirms it.

## Recording proof

Save the raw output of each probe to `<audit-dir>/artifacts/probes/<dependency>.txt` with the host name and time at the top. Never paste secrets, tokens or full environment dumps into it. Then write the report line:

```
- ffmpeg: [Observed] VERIFIED-ON-HOST | host=<real host name> | evidence=artifacts/probes/ffmpeg.txt
```

## When it cannot be proven

Say so, and name exactly what is missing:

```
- unshare: [Unverified] UNVERIFIED / BLOCKED | needs=SSH access to the production render host (none configured on this machine)
```

Good `needs`: the tool, the access and where. "More access" or "TBD" is rejected by the gate. A blocked dependency is a finding in its own right: it goes in the summary with its consequence if the dependency turns out to be absent.

Never write `VERIFIED-ON-HOST` from a local run, a container on your own machine, a CI runner or a mocked test, even when the versions match. Those go in as `[Observed]` local facts with their own wording, and the host line stays `UNVERIFIED / BLOCKED`.

## Real output for media

A render that exits 0 can still produce a black video, silent audio or the wrong aspect ratio. When the product makes pictures, audio or video, one real output is fetched from the host and actually watched and listened to from start to finish, checking that it plays, that sound is present and in sync, and that it matches what was asked for. Save the file, or a link and a few captured frames, under `artifacts/probes/`. If that cannot be done:

```
- media output: [Unverified] UNVERIFIED / BLOCKED | needs=a real render on the production host to watch and listen to
```

## Reporting

Keep three things apart for every dependency and for the journey as a whole: built (the code exists), reached (it runs on the host), used (a real journey produced a real result). Only the last one means it works.
