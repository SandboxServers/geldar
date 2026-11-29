---
title: The NeoForge block-owner responder on geldar-nf
type: how-to
audience: operators
status: draft
last_verified: 2026-11-28 against the phase1/nf-p4-6-docs branch (stacked on P4-5; before merge)
companions: [nf-rangers.md, nats-auth-inplace.md, nf-live-project.md, ../analysis/neoforge/p4-block-owner-responder.md]
sources: [neoforge/src/main/java/dev/geldar/neoforge/BlockOwnerLifecycle.java, neoforge/src/main/java/dev/geldar/neoforge/BlockOwnerConfig.java, compose/nf-live.yml, compose/neoforge/neoforge-entrypoint.sh, deploy/nf-deploy.sh, deploy/nats-auth-nf.ps1, docs/runbooks/nf-rangers.md, docs/decisions/0481-nf-block-owner-responder.md]
---

# The NeoForge block-owner responder on geldar-nf

This runbook turns on the NeoForge answer to `geldar.nf.blockowner.query`. Until it runs, the five Turbo Bodies get "no
responders" every 5 s, read every cell as protected, and cannot dig. Decision [0481](../decisions/0481-nf-block-owner-responder.md)
records the choices. The code is P4-1 to P4-5 on `phase1/nf-p4-*`; nothing here is merged or run by the PR.

**Who runs it.** geldar-69's ops, one step at a time, with the owner's approval. **The owner's approval for the window is
needed before S1** (the NATS grants) and again before S4 (the only restart). Stop at the first unexpected result and tell
geldar-69.

Everything below is for the NeoForge node. Placeholders in angle brackets are filled in the shell only; no address,
name, password or secret value goes into the step log.

## Order

S0 preflight (read only), S1 NATS grants in place (no restart), S2 jar placement, S3 the flag, S4 restart of the
neoforge service only (the window), S5 read-only proof, S6 whole rollback.

## Rules for every step

- Never print the contents of a secret file. Use `test -s`, `stat -c '%a %U'` or `sha256sum`.
- Never run `adam up`. Never run `refresh-secrets`, `down`, `human-down` or `rangers-down` in this runbook: they recreate
  other services.
- Record every command's output in the step log, minus secret values and addresses.
- Shell values for compose commands come from the live containers, as in [nf-rangers.md](nf-rangers.md) N0 (the
  `config_files` label). Set `NF_SERVICE_UID=1001` and `NF_SECRETS_DIR=<node secrets-nf directory>`, as in N1.

## S0. Preflight (read only)

```sh
docker ps --filter label=com.docker.compose.project=geldar-nf --format '{{.Names}} {{.Status}}'
docker ps --filter label=com.docker.compose.project=geldar-nf --filter label=com.docker.compose.service=neoforge -q | xargs -r docker inspect -f '{{.Name}} started {{.State.StartedAt}}'
docker inspect -f '{{index .Config.Labels "com.docker.compose.project.config_files"}}' <nf neoforge container> | tr ',' '\n' | xargs -n1 basename
docker logs --since 10m <nf neoforge container> 2>&1 | grep -c 'blockowner' || true
for c in <ranger-yellow> <ranger-green> <ranger-blue> <ranger-red> <ranger-pink>; do docker logs --tail 400 "$c" 2>&1 | grep 'ownership_lookups' | tail -1; done
docker logs --tail 400 <nf nats container> 2>&1 | grep -c 'no responders' || true
```

Expected:

- Six base services `Up ... (healthy)` (nats, postgres, eventsink, neoforge, velocity, velocity-human), plus the rangers
  and geldar-mcp if [nf-rangers.md](nf-rangers.md) is up.
- The overlay names match the shell values as N0 maps them. Write them down; S4 needs them.
- The `ownership_lookups` line of each Body shows `unknown` for the chunks it asked. The `blockowner` grep count is `0`:
  the feature is not on yet.
- The NATS or Body log shows `no responders` lines (the count is above 0).
- The neoforge start time is recorded. S4 compares it.

The `ownership_lookups` line format and the `no responders` wording are UNVERIFIED on the node: copy the real line into
the step log and match it, do not trust the grep above until you have seen one.

Rollback: none (read only). If a base service is not healthy, stop and tell geldar-69.

## S1. NATS grants, in place (no restart; owner approval first)

S1 adds two grants to the **neoforge** user in the live `nats-auth.conf`, then sends NATS a SIGHUP. It does not regenerate
anything and does not touch another user. The grants are the P4-4 generator output (`deploy/nats-auth-nf.ps1`, the
`neoforge` entry): `Sub` on `geldar.nf.blockowner.query`, and `Pub` on `geldar.nf.blockowner.changed`. Copy the two
subjects from the generator; do not retype them. The method is the one N1 in [nf-rangers.md](nf-rangers.md) uses.

1. Re-measure: `docker stats --no-stream` and `free -m` (available above 30000 MiB, as N1 step 0). Record both.
2. Stage a copy of the live conf. Never edit the live file:
   ```sh
   export STAGE="$HOME/nats-stage-block-owner"; umask 077; mkdir -p "$STAGE"
   stat -c '%a %u:%g %n' "$NF_SECRETS_DIR/nats-auth.conf"
   cp "$NF_SECRETS_DIR/nats-auth.conf" "$STAGE/nats-auth.live.conf"
   sha256sum "$NF_SECRETS_DIR/nats-auth.conf" "$STAGE/nats-auth.live.conf"
   ```
   Expected: `600`, owned by the ops account; the two sha256 values are equal.
3. Add the two subjects to the neoforge user's lines only. Use `sed` on a copy, and confirm the match count first:
   ```sh
   grep -c 'geldar.nf.blockowner' "$STAGE/nats-auth.live.conf"   # expected 0
   grep -n 'user: *neoforge\|"neoforge"' "$STAGE/nats-auth.live.conf"   # expected one neoforge user block; the exact form is UNVERIFIED on the node
   ```
   Then write `$STAGE/nats-auth.new.conf` with the two subjects added to that block only (the sed expression is written
   by the operator from the live block's shape; it must not touch the `ranger`, `mcp`, `body` or other users).
4. Validate the new conf with the pinned NATS image, read-only, the same run as N1 step 6 (copy the image line and
   digest from N1; do not retype the digest):
   ```sh
   docker run --rm --pull never --network none --read-only --entrypoint nats-server -v "$STAGE/nats-auth.new.conf:/etc/nats/nats-auth.conf:ro" <pinned nats image@sha256 from N1> -t -c /etc/nats/nats-auth.conf
   ```
   Expected: the config test passes and prints no password.
5. Redacted diff. It must show only the neoforge user's line (or lines) changed:
   ```sh
   diff <(sed -E 's/(password|pass|token)[^,;]*/\1 <redacted>/Ig' "$STAGE/nats-auth.live.conf") <(sed -E 's/(password|pass|token)[^,;]*/\1 <redacted>/Ig' "$STAGE/nats-auth.new.conf")
   ```
   Expected: one or two changed lines, both in the neoforge user's permission block. Any other line: stop.
6. Backup with a timestamp, then replace the live file, then reload:
   ```sh
   BAK="$NF_SECRETS_DIR/nats-auth.conf.bak-$(date -u +%Y%m%dT%H%M%SZ)"
   cp -p "$NF_SECRETS_DIR/nats-auth.conf" "$BAK"; sha256sum "$BAK"
   cat "$STAGE/nats-auth.new.conf" > "$NF_SECRETS_DIR/nats-auth.conf"
   sha256sum "$NF_SECRETS_DIR/nats-auth.conf" "$STAGE/nats-auth.new.conf"
   docker kill --signal=HUP <nf nats container>
   docker logs --tail 50 <nf nats container> 2>&1 | grep -i 'reload'
   ```
   Expected: the two sha256 values equal; the NATS log shows a configuration reload (`Reloaded` lines; the exact wording
   is UNVERIFIED on the node: copy it).
7. Connection counts before and after: `docker logs --tail 50 <nf nats container>` for the connection lines, and the
   monitoring endpoint on the nf network if N1 step 11 uses one (UNVERIFIED on the node; if N1 does not, record only the
   logs). The base services must still be connected. A service that lost its connection: go to rollback.
8. Two checks, both as the grant's own user, using the NATS CLI only if N1 step 11 already does so. If it does not,
   skip the two checks and write `not run: no NATS CLI check in N1` in the step log:
   - the **neoforge** user may subscribe `geldar.nf.blockowner.query` and publish `geldar.nf.blockowner.changed`;
   - the **ranger** user may **not** publish `geldar.nf.blockowner.changed` (the denial the generator keeps: nats-auth-nf.ps1 lines 77-80).

Rollback (S1): restore the backup and reload. Never restart NATS for it.

```sh
cat "$BAK" > "$NF_SECRETS_DIR/nats-auth.conf"
sha256sum "$NF_SECRETS_DIR/nats-auth.conf" "$BAK"
docker kill --signal=HUP <nf nats container>
```

Expected after rollback: the two sha256 values equal; the Reloaded line; the Bodies' connections are back.

## S2. The jar: build, record, place

The mod jar reaches the neoforge container through a read-only bind mount: `compose/nf-live.yml` mounts the host file
named by `NF_MOD_JAR_HOST` (default `./nf-live-unset/geldar-neoforge.jar`) at the path the entrypoint reads. The pin is
`NF_MOD_SHA256` in the shell, passed to the container as `GELDAR_NF_MOD_SHA256`; the entrypoint checks the jar against it
(`compose/neoforge/neoforge-entrypoint.sh`). `deploy/nf-deploy.sh` requires `NF_MOD_SHA256` to be 64 lowercase hex digits.
So the pin is set in the shell that runs compose and must match the file. Nothing is committed for it.

1. Build from the merge commit of this branch with the existing nf-mod flow. The exact command is UNVERIFIED here: read
   the header of `deploy/scratch/build-neoforge-mod.sh` (or the build section of `neoforge/README.md`, "Build and run")
   before running it, and write the command you ran in the step log. The built jar must come from the commit the owner
   approved, not from a working tree.
2. Record the new jar's sha256 and the previous one:
   ```sh
   sha256sum <new jar>
   sha256sum "$NF_MOD_JAR_HOST"        # the previous jar, the one the container runs now
   ```
3. Keep the previous jar, then place the new one:
   ```sh
   cp -p "$NF_MOD_JAR_HOST" "$NF_MOD_JAR_HOST.bak"
   cp <new jar> "$NF_MOD_JAR_HOST.new"
   sha256sum "$NF_MOD_JAR_HOST.new"     # must equal the value from step 2
   mv "$NF_MOD_JAR_HOST.new" "$NF_MOD_JAR_HOST"
   sha256sum "$NF_MOD_JAR_HOST" "$NF_MOD_JAR_HOST.bak"
   ```
4. Set the pin for the next compose command: `export NF_MOD_SHA256=<the new sha256>` (64 lowercase hex). Write the value
   in the step log; it is not a secret.

Expected: the new file's sha256 equals the value recorded in step 2; the `.bak` equals the previous sha256 value.

Rollback (S2): `mv "$NF_MOD_JAR_HOST.bak" "$NF_MOD_JAR_HOST"` and set `NF_MOD_SHA256` back to the previous sha256. The
neoforge container still runs the old jar until S4, so nothing changes before the restart.

## S3. The flag: `blockowner.enabled=true`

The mod reads `config/geldar_neoforge.properties` (`ExportConfig.FILE_NAME`), and the block-owner flag
`blockowner.enabled` is read from the same file, or from env `GELDAR_NEOFORGE_BLOCKOWNER` (which wins). The file is in the
`neoforge-data` volume, which the neoforge container mounts at `/data`. Least invasive choice: edit the properties file in
the volume, with a backup. Reason: an env override needs a compose change to pass a new variable into the service, which
is a change to the file, not a shell value; the file edit needs no new variable and nothing is recreated for it. The
restart in S4 loads it. The export must already be on (`export.enabled=true`); if it is not, stop.

The volume's mountpoint on the host is UNVERIFIED for this node. Find it without printing contents:

```sh
docker inspect -f '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Source}}{{end}}{{end}}' <nf neoforge container>
```

Then, with `<mount>` the path that printed:

```sh
F="<mount>/config/geldar_neoforge.properties"
test -s "$F" && stat -c '%a %U:%G %n' "$F"
grep -c '^blockowner.enabled=' "$F"          # expected 0 before the edit
grep -c '^export.enabled=true' "$F"          # expected 1; if 0, stop
cp -p "$F" "$F.bak-$(date -u +%Y%m%dT%H%M%SZ)"
```

If the file is owned by root (the usual case for a volume written by the container), the edit needs the same way root
access as the volume was written with; that is UNVERIFIED here, so ask geldar-69 before you write. Then set the key once:

```sh
grep -q '^blockowner.enabled=' "$F" && sed -i 's/^blockowner\.enabled=.*/blockowner.enabled=true/' "$F" || printf '%s\n' 'blockowner.enabled=true' >> "$F"
grep -n '^blockowner.enabled=' "$F"          # expected: blockowner.enabled=true
```

Expected: one line, `blockowner.enabled=true`; the export line unchanged; the `.bak` exists.

Rollback (S3): `cp -p "$F.bak-<timestamp>" "$F"`, then `grep -n '^blockowner.enabled=' "$F"` shows no `true`. The file takes effect only at the next neoforge start.

## S4. Restart the neoforge service only (needs the owner's approval for the window)

This drops any human online and disconnects the five Bodies. The Bodies reconnect on their own (`restart: unless-stopped`).

The neoforge config hash changes when the jar pin (`NF_MOD_SHA256`) or the env changes. The expected new hash is the one
`docker compose` computes **after** the pin change:

```sh
docker compose -p geldar-nf <every -f file from the S0 config_files label, in that order> config --hash neoforge
```

Record the value before and after the change in the step log.

**Proof of the set of services before.** Record the ID and start time of every geldar-nf service:

```sh
docker ps -a --filter label=com.docker.compose.project=geldar-nf --format '{{.ID}} {{.Names}}' | sort > "$STAGE/ids-before.txt"
docker ps -a --filter label=com.docker.compose.project=geldar-nf -q | xargs -r docker inspect -f '{{.Name}} {{.Id}} {{.State.StartedAt}}' | sort > "$STAGE/starts-before.txt"
```

**The restart.** `deploy/nf-deploy.sh` has no verb that recreates only neoforge: `refresh-secrets` recreates nats, velocity,
eventsink, velocity-human and neoforge (its `up -d --force-recreate --no-deps` lines). So this step uses compose directly,
with the same `-f` files and the same shell env as S0:

```sh
docker compose -p geldar-nf <same -f files> up -d --wait --no-deps neoforge
```

`--no-deps` keeps the other services as they are; compose recreates neoforge only if its config hash changed. Do not add
`--force-recreate`. Do not name any other service.

**Proof that only neoforge changed.** Compare the IDs and start times:

```sh
docker ps -a --filter label=com.docker.compose.project=geldar-nf --format '{{.ID}} {{.Names}}' | sort > "$STAGE/ids-after.txt"
diff "$STAGE/ids-before.txt" "$STAGE/ids-after.txt"
docker ps -a --filter label=com.docker.compose.project=geldar-nf -q | xargs -r docker inspect -f '{{.Name}} {{.Id}} {{.State.StartedAt}}' | sort > "$STAGE/starts-after.txt"
diff "$STAGE/starts-before.txt" "$STAGE/starts-after.txt"
```

Expected: only the neoforge line differs (its ID and start time). The IDs and start times of `velocity`, `velocity-human`,
`nats`, `eventsink`, `postgres`, `geldar-mcp` and the five rangers (`ranger-yellow`, `ranger-green`, `ranger-blue`,
`ranger-red`, `ranger-pink`) are unchanged. Any other difference: stop and tell geldar-69.

Then check the Bodies rejoin: `docker logs --since 5m <ranger container> 2>&1 | grep -i 'admit\|join\|connected' | tail -3`
(the admission wording is UNVERIFIED; copy the real line). Expected: each of the five shows an admission line within a
few minutes. A Body that does not rejoin: tell geldar-69; do not restart the rangers from here.

Rollback (S4): S6 below is the whole rollback. It restores the previous jar and pin, sets the flag off and restarts
neoforge only with the same command.

## S5. Read-only proof

1. The Bodies: `docker logs --tail 400 <ranger container> 2>&1 | grep 'ownership_lookups' | tail -1` for each of the five.
   Expected: `answered` above 0 and `unknown` falling from the S0 value (copy the lines; the format is UNVERIFIED).
2. The `no responders` lines stop: `docker logs --since 10m <nf nats container> 2>&1 | grep -c 'no responders'` is `0`
   after a few minutes (it was above 0 in S0).
3. The neoforge log shows the block-owner lifecycle started, with no player name and no position:
   `docker logs --since 15m <nf neoforge container> 2>&1 | grep -i 'blockowner' | tail -5`. Expected: a start line. Check
   that it contains no name: it must not match a name in the list of human names you hold (step 4).
4. The data file exists and grows only with agent or `human` records. Without printing any name:
   ```sh
   F="<mount>/geldar/blockowner.log"      # the server directory is the neoforge-data /data volume (UNVERIFIED path on the node)
   test -s "$F" && stat -c '%s bytes %n' "$F"
   grep -c -F -f "$HUMAN_NAMES_FILE" "$F"        # expected 0; the file of human names lives outside the repo, in the ops account
   grep -c '"owner":"human"' "$F"
   ```
   `$HUMAN_NAMES_FILE` is a file the owner's ops account holds, one name per line; never paste it, never print it. A
   count above `0` from the first grep: stop, do not copy the file anywhere, and tell geldar-69.
5. The subject: a request on `geldar.nf.blockowner.query` gets a reply. Use the NATS CLI check only if N1 step 11 already
   does so (see S1 step 8); otherwise write `not run` in the step log and rely on items 1 and 2.

Expected end state: the Bodies' `ownership_lookups` show answers; no `no responders` lines; the data file holds agent and
`human` records only.

Rollback: S6.

## S6. Whole rollback

Use this if S4 or S5 fails, or the owner says stop.

1. Restore the previous jar and its pin: `mv "$NF_MOD_JAR_HOST.bak" "$NF_MOD_JAR_HOST"`, and set `NF_MOD_SHA256` back to the
   sha256 recorded in S2 step 2 (the previous value).
2. Set the flag off: restore the S3 backup (`cp -p "$F.bak-<timestamp>" "$F"`) or set `blockowner.enabled=false`.
3. Restart only the neoforge service, with the same command as S4 and the same `-f` files:
   `docker compose -p geldar-nf <same -f files> up -d --wait --no-deps neoforge`.
4. Prove the base again: the same `diff` of IDs and start times as S4 (only neoforge differs), the Bodies rejoin, and the
   neoforge log no longer shows the block-owner lifecycle.
5. The NATS grants stay. They are harmless without the responder: the mod's subscribe is simply unused. Removing them is
   S1's rollback, done only if the owner asks.

Tell geldar-69 what state the node is in, with the step log attached.

## What is not verified here

- The build command for the jar (S2 step 1), the volume mountpoint and its owner (S3), the NATS reload and monitoring
  wording (S1 step 7), the Body log wording (S0, S4, S5), and the NATS CLI check (S1 step 8, S5 item 5). Each is marked
  UNVERIFIED at its step; read the real output and match it before you proceed.
- The shutdown write of the listeners after `stop()` (decision 0481, known gaps) is not proven by this runbook.
- The Bodies' own-owner comparison (`human` against the bot's name) is read from the decision, not run on a live Body.
