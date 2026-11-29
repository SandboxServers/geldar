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

> **Order.** S0 preflight (done 2026-11-28), S1 NATS grants in place (no restart; owner approval first), S2 jar
> placement, S3 the flag (`NF_BLOCKOWNER=on`, no file edited), S4 restart of the neoforge service only (the
> owner-approved window), S5 read-only proof, S6 whole rollback, only if S4 or S5 fails or the owner says stop.
>
> **Stop rules (S4, the only restart).** The neoforge container is not `healthy` 20 minutes after the restart command;
> the config hash is not H; any service other than neoforge has a changed ID or start time. Any of these: go to S6.
>
> **Keep the flag on.** Every later `plan` or `up` on this node keeps `NF_BLOCKOWNER=on`. With it off,
> `check_blockowner_orphan` refuses while the neoforge container still runs the overlay. Only S6 turns it off.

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
`neoforge` entry at line 55): `Sub` on `geldar.nf.blockowner.query`, and `Pub` on `geldar.nf.blockowner.changed`. Copy the
two subjects from the generator; do not retype them. The live file has one line per user (the generator's format), so the
edit is a sed confined to the line that starts `{ user: "neoforge"`. The method is the one N1 in [nf-rangers.md](nf-rangers.md)
uses.

1. Re-measure: `docker stats --no-stream` and `free -m` (available above 30000 MiB, as N1 step 0). Record both.
2. Stage a copy of the live conf. Never edit the live file:
   ```sh
   export STAGE="$HOME/nats-stage-block-owner"; umask 077; mkdir -p "$STAGE"
   stat -c '%a %u:%g %n' "$NF_SECRETS_DIR/nats-auth.conf"
   cp "$NF_SECRETS_DIR/nats-auth.conf" "$STAGE/nats-auth.live.conf"
   sha256sum "$NF_SECRETS_DIR/nats-auth.conf" "$STAGE/nats-auth.live.conf"
   ```
   Expected: `600`, owned by the ops account; the two sha256 values are equal.
3. Count the match points on the staged copy before any edit. Each expected value is required; any other value is a STOP:
   ```sh
   grep -c 'geldar.nf.blockowner' "$STAGE/nats-auth.live.conf"                                              # expected 1 (the ranger line: its Sub allow and its PubDeny)
   grep '{ user: "neoforge"' "$STAGE/nats-auth.live.conf" | grep -c 'geldar.nf.blockowner'                 # expected 0
   grep '{ user: "mcp"' "$STAGE/nats-auth.live.conf" | grep -c 'geldar.nf.blockowner'                      # expected 0
   grep -c '{ user: "neoforge", .*publish: { allow: \["geldar\.nf\.\*", ' "$STAGE/nats-auth.live.conf"       # expected 1
   grep -c '{ user: "neoforge", .*subscribe: { allow: \["geldar\.nf\.maintenance", ' "$STAGE/nats-auth.live.conf"  # expected 1
   ```
4. Write `$STAGE/nats-auth.new.conf`. The sed is confined to the neoforge line (its address), and each substitution
   anchors on the allow list it extends. The new file is created by `>` under the umask 077 shell, so it is mode 600:
   ```sh
   sed -e '/^ *{ user: "neoforge",/{' \
     -e 's/\(publish: { allow: \[\)\("geldar\.nf\.\*", \)/\1\2"geldar.nf.blockowner.changed", /' \
     -e 's/\(subscribe: { allow: \[\)\("geldar\.nf\.maintenance", \)/\1\2"geldar.nf.blockowner.query", /' \
     -e '}' "$STAGE/nats-auth.live.conf" > "$STAGE/nats-auth.new.conf"
   grep '{ user: "neoforge"' "$STAGE/nats-auth.new.conf" | grep -c 'geldar.nf.blockowner.changed'   # expected 1
   grep '{ user: "neoforge"' "$STAGE/nats-auth.new.conf" | grep -c 'geldar.nf.blockowner.query'     # expected 1
   grep -c 'geldar.nf.blockowner' "$STAGE/nats-auth.new.conf"                                        # expected 2 (the ranger line and the neoforge line)
   ```
   A count that is not 1 on the neoforge lines (or a sed error): STOP, the live shape differs from the generator.
5. Validate the new conf with the pinned NATS image, read-only, no network, the conf mounted read only. Use the image line
   and digest of N1 step 6 (copy them from there; do not retype the digest):
   ```sh
   docker run --rm --pull never --network none --read-only --entrypoint nats-server -v "$STAGE/nats-auth.new.conf:/etc/nats/nats-auth.conf:ro" <pinned nats image@sha256 from N1 step 6> -t -c /etc/nats/nats-auth.conf
   ```
   Expected: the config test passes and prints no password.
6. Redacted diff, in the N1 form. It must show exactly one changed line pair:
   ```sh
   diff <(sed -E 's/password: "[^"]*"/password: "<redacted>"/' "$STAGE/nats-auth.live.conf") <(sed -E 's/password: "[^"]*"/password: "<redacted>"/' "$STAGE/nats-auth.new.conf")
   ```
   Expected: one `<` line and one `>` line, both the `{ user: "neoforge"` line; the `>` line gains
   `"geldar.nf.blockowner.changed"` in its publish allow and `"geldar.nf.blockowner.query"` in its subscribe allow. Any other
   line, or a second changed line: stop.
7. Backup with a timestamp, then replace the live file (`cat` writes the same inode, so mode and owner stay), then reload:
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
8. Connection counts, before step 7 and after the reload. Read the `total` field of the monitoring endpoint, not
   `num_connections` (with `limit` set, `num_connections` is the page size). Run it in the NATS container, as N1 step 11 does:
   ```sh
   docker exec <nf nats container> wget -qO- 'http://127.0.0.1:8222/connz?limit=1' | grep -o '"total": *[0-9]*'
   docker logs --tail 50 <nf nats container> 2>&1 | grep -i 'connect' | tail -n 5
   ```
   Expected: `"total": 21` before and after. The `total` field name is UNVERIFIED on the node (the repo has no other
   `/connz` check): if the grep prints nothing, STOP and copy the real reply. The base services must still be connected. A
   total that drops by more than a reconnect, or a service that lost its connection: go to rollback.
9. Two checks, both as the grant's own user, run the way N1 step 12 runs its client checks (a one-shot client with the
   password file read only). If N1 step 12 cannot be run on the node, skip the two checks and write
   `not run: no client check in N1 step 12` in the step log:
   - the **neoforge** user may subscribe `geldar.nf.blockowner.query` and publish `geldar.nf.blockowner.changed`;
   - the **ranger** user may **not** publish `geldar.nf.blockowner.changed` (the denial the generator keeps: the ranger
     entry, generator lines 81-82).

Rollback (S1): restore the backup `$BAK` from step 7 and reload. Never restart NATS for it.

```sh
cat "$BAK" > "$NF_SECRETS_DIR/nats-auth.conf"
sha256sum "$NF_SECRETS_DIR/nats-auth.conf" "$BAK"
docker kill --signal=HUP <nf nats container>
grep -c 'geldar.nf.blockowner' "$NF_SECRETS_DIR/nats-auth.conf"   # expected 1 (the ranger line only)
docker exec <nf nats container> wget -qO- 'http://127.0.0.1:8222/connz?limit=1' | grep -o '"total": *[0-9]*'   # expected 21
```

Expected after rollback: the two sha256 values equal; the Reloaded line; the count is 1; the total is 21 again; the Bodies'
connections are back.

## S2. The jar: build on the desktop, record, place

The mod jar reaches the neoforge container through a read-only bind mount. `compose/nf-live.yml` mounts the host file named by
`NF_MOD_JAR_HOST` at `/geldar/mods/geldar-neoforge.jar` (`create_host_path: false`, so a missing file stops the start). The
pin is `NF_MOD_SHA256` in the shell, passed to the container as `GELDAR_NF_MOD_SHA256`. The entrypoint
(`compose/neoforge/neoforge-entrypoint.sh`) copies the mounted jar into `/data/mods` at every start and refuses a sha256
mismatch. `deploy/nf-deploy.sh` requires `NF_MOD_SHA256` to be 64 lowercase hex digits. Both values are set in the shell that
runs compose and are committed nowhere. The pin is an env value: a plain `docker restart` does not pick up a new pin; a
recreate does (S4).

The node has no java, gradle or `.git`. The jar is built on the desktop from a git archive of the owner-approved merge
commit, never from a working tree. The live jar stays as the rollback copy and is never overwritten: the new jar goes to a
new path, and `NF_MOD_JAR_HOST` points at it for the next compose command.

1. Build on the desktop, in Git Bash (it provides `sh`, `tar` and `git`). Use the short export path `C:\nf-export`: the
   desktop C: drive has about 25 GB free. The git archive of main is about 43.5 MB (tar); the part the build needs
   (`neoforge/`, `plugin/core-common`, `deploy/scratch`) is about 1.1 MB, and the jar is under 1 MB. The real disk cost is the
   Gradle cache and the NeoForge userdev downloads: a cold build can need several GB (UNVERIFIED; the desktop has a warm
   cache). The commands, with `<merge sha>` the owner-approved merge commit:
   ```sh
   COMMIT=$(git rev-parse <merge sha>)                       # must print exactly 40 lowercase hex
   git archive --format=tar --prefix=geldar/ -o C:/nf-export/geldar.tar "$COMMIT"
   tar -tf C:/nf-export/geldar.tar | grep -E '^/|(^|/)\.\.(/|$)' && { echo 'stop: unsafe entry'; exit 1; }
   mkdir -p C:/nf-export/src && tar -xf C:/nf-export/geldar.tar -C C:/nf-export/src
   cd C:/nf-export/src && GELDAR_MOD_BUILD_COMMIT=$COMMIT GELDAR_MOD_BUILD_FROM_EXPORT=1 sh geldar/deploy/scratch/build-neoforge-mod.sh C:/nf-export/out
   ```
   The script's usage is `sh deploy/scratch/build-neoforge-mod.sh <absolute-output-dir>` from the export root; the two
   environment names are the ones its header reads (`GELDAR_MOD_BUILD_COMMIT`, `GELDAR_MOD_BUILD_FROM_EXPORT=1`). It refuses a
   non-empty output dir. Expected: `C:/nf-export/out` holds `geldar-neoforge.jar`, `geldar-neoforge.jar.sha256` and
   `geldar-neoforge.build-info` (the build-info records `commit=<sha> (export)`); the export's `neoforge/build/libs` holds
   exactly one jar.
2. Record the sha256 of the new jar (desktop) and the live jar (node). The node's operator shell may not hold
   `NF_MOD_SHA256` or `NF_MOD_JAR_HOST` (UNVERIFIED): derive them read only from the running container, and write only the
   first 8 characters of the pin in notes:
   ```sh
   sha256sum C:/nf-export/out/geldar-neoforge.jar; wc -c < C:/nf-export/out/geldar-neoforge.jar   # expected under 1048576 bytes
   NF_ID=$(docker ps -q --filter label=com.docker.compose.project=geldar-nf --filter label=com.docker.compose.service=neoforge)
   docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$NF_ID" | grep '^GELDAR_NF_MOD_SHA256=' | cut -d= -f2 | cut -c1-8
   docker inspect -f '{{range .Mounts}}{{if eq .Destination "/geldar/mods/geldar-neoforge.jar"}}{{.Source}}{{end}}{{end}}' "$NF_ID"
   sha256sum "<bind source printed above>" | cut -c1-8
   ```
   Expected: the last two outputs print the same 8 characters (the live jar is the 783132-byte file that starts `03ed8dc6`).
   An empty pin or an empty bind source: STOP.
3. Copy the desktop jar to the node at a new path, owner only (mode 600, owner the ops account). The transfer method is
   UNVERIFIED here; it writes to a `.part` file, never to the live path:
   ```sh
   umask 077; export NEW_DIR="$HOME/nf-mod-block-owner"; mkdir -p "$NEW_DIR"; export NEW_JAR="$NEW_DIR/geldar-neoforge.jar"
   test ! -e "$NEW_JAR" && echo 'new path is free'
   # copy C:/nf-export/out/geldar-neoforge.jar to "$NEW_JAR.part" by the ops channel
   chmod 600 "$NEW_JAR.part"
   sha256sum "$NEW_JAR.part"                 # must equal the desktop sha256 from step 2
   mv "$NEW_JAR.part" "$NEW_JAR"
   stat -c '%a %U %s %n' "$NEW_JAR"          # expected 600, the ops account, the desktop size
   ```
   Then delete the desktop export: `rm -rf C:/nf-export` (the tar, the source and the output).
4. Set the new path and the new pin for the next compose command. Both are shell values; S4 applies them:
   ```sh
   export NF_MOD_JAR_HOST="$NEW_JAR"
   export NF_MOD_SHA256=<the sha256 of the new jar from step 3>          # 64 lowercase hex
   sha256sum "<live jar path from step 2>" | cut -c1-8                      # still 8 characters as in step 2: the live jar is untouched
   ```
   Record the new pin value in the step log; it is not a secret.

Expected: the new file's sha256 equals the desktop value from step 2 and `NF_MOD_SHA256`; the live jar's first 8 characters
are unchanged. The container still runs the old jar until S4.

Rollback (S2): the live jar was not touched. Point the shell back at it, with its own hash as the pin:
`export NF_MOD_JAR_HOST="<live jar path>"` and `export NF_MOD_SHA256="$(sha256sum "<live jar path>" | cut -d' ' -f1)"`
(its first 8 characters must match step 2). Then remove the new jar only if the owner asks: `rm "$NEW_JAR"`.

## S3. The flag: `NF_BLOCKOWNER=on` (no file is edited)

The block-owner lane is a compose overlay. `deploy/nf-deploy.sh` reads the shell value `NF_BLOCKOWNER`
(`deploy/nf-blockowner-lib.sh`): `on` adds `compose/nf-live-blockowner.yml`; unset or `off` adds nothing; any other value
refuses. The overlay sets three environment values on the neoforge service only: `GELDAR_NEOFORGE_EXPORT=true`,
`GELDAR_SHARD=nf` and `GELDAR_NEOFORGE_BLOCKOWNER=true`.

S3 writes nothing on the node. The mod's `geldar_neoforge.properties` is not used: the file does not exist on the node, and
`/data/config` is mode 700 owned by the container's user, so the ops account cannot write it. The env values are the
configuration.

**Owner approval (2026-11-28).** The overlay turns on the whole export (server_tps, damage, death and sleep events go to the
nf shard's NATS), not only the responder. `BlockOwnerConfig` refuses to start the responder unless the export is on, so the
two go together. The approval covers this restart (S4) only.

Preconditions:

- `ROOT` is the checkout the ops account runs `deploy/nf-deploy.sh` from, on the merge commit that contains
  `compose/nf-live-blockowner.yml` and `deploy/nf-blockowner-lib.sh`.
- The S0 `config_files` label lists `nf-live.yml`, `nf-live-telemetry.yml` and `nf-live-human.yml` and nothing else. Any
  other overlay (for example `nf-live-rangers.yml` or a `nf-live-mod-*.yml`): stop and tell geldar-69; this runbook names
  only the four files.

Read-only render check. The exports are the live run's, derived as in [nf-rangers.md](nf-rangers.md) N0 (continued,
"Where the shell values come from"): `NF_TELEMETRY=on` (telemetry listed); `NF_HUMAN=on` with `NF_HUMAN_BIND` and
`NF_HUMAN_PORT` from its first command (human listed); `NF_EXTRA_MODS` unset. Plus the block-owner flag and the new jar:

```sh
cd "$ROOT"
export NF_BLOCKOWNER=on NF_TELEMETRY=on NF_HUMAN=on NF_HUMAN_BIND=<from N0> NF_HUMAN_PORT=<from N0>
export NF_SECRETS_DIR=<node secrets-nf directory> NF_SERVICE_UID=1001
export NF_MOD_JAR_HOST="$NEW_JAR"            # S2 step 4
export NF_MOD_SHA256=<new pin, S2 step 4>    # 64 lowercase hex
F_BASE="$ROOT/compose/nf-live.yml"; F_BO="$ROOT/compose/nf-live-blockowner.yml"
F_TEL="$ROOT/compose/nf-live-telemetry.yml"; F_HUM="$ROOT/compose/nf-live-human.yml"
# the -f order that deploy/nf-deploy.sh dc() builds: compose, block-owner, telemetry, human
docker compose -p geldar-nf -f "$F_BASE" -f "$F_BO" -f "$F_TEL" -f "$F_HUM" config --quiet && echo 'render ok'
docker compose -p geldar-nf -f "$F_BASE" -f "$F_BO" -f "$F_TEL" -f "$F_HUM" config --hash neoforge   # the render hash H: record it
docker compose -p geldar-nf -f "$F_BASE" -f "$F_BO" -f "$F_TEL" -f "$F_HUM" config --hash="*" > "$STAGE/hash-with.txt"
docker compose -p geldar-nf -f "$F_BASE" -f "$F_TEL" -f "$F_HUM" config --hash="*" > "$STAGE/hash-without.txt"
diff "$STAGE/hash-without.txt" "$STAGE/hash-with.txt"
```

Expected: `render ok`; the hash H (it differs from the live label prefix `e75fa1f0` because of the new env and the new pin:
expected); the `diff` shows only the `neoforge` line. Any other service in the diff: stop and tell geldar-69. The `config`
output is hashes only; never run `config` without `--quiet` or `--hash`, because it prints secret values.

Rollback (S3): none on the node. S3 wrote nothing. Set `NF_BLOCKOWNER=off` or unset it for later commands, but the orphan
check then refuses while the neoforge container still runs the overlay; the real rollback is S6.

## S4. Restart the neoforge service only (owner-approved window)

**owner-approved window (2026-11-28): drops any human online and the five Bodies until they reconnect.** Start this step
only with geldar-69's go for the window. The Bodies reconnect on their own (`restart: unless-stopped`).

The jar pin is an env value, so only a recreate applies it; a plain `docker restart` does not. `deploy/nf-deploy.sh` has no
verb that recreates only neoforge (`refresh-secrets` recreates five services). So this step calls compose directly, with the
same four files in the same order as the S3 render, in the shell of S3 (the same exports, `NF_BLOCKOWNER=on` included).
Later plan or up runs must keep `NF_BLOCKOWNER=on`: with it off, `check_blockowner_orphan` refuses while the neoforge
container still runs the overlay.

**BEFORE**

1. The live config hash, and the render hash H from S3:
   ```sh
   docker inspect -f '{{index .Config.Labels "com.docker.compose.config-hash"}}' <nf neoforge container>
   ```
   Record it (its prefix is `e75fa1f0`) and H in the step log.
2. The ID and start time of every geldar-nf service:
   ```sh
   docker ps -a --filter label=com.docker.compose.project=geldar-nf --format '{{.ID}} {{.Names}}' | sort > "$STAGE/ids-before.txt"
   docker ps -a --filter label=com.docker.compose.project=geldar-nf -q | xargs -r docker inspect -f '{{.Name}} {{.Id}} {{.State.StartedAt}}' | sort > "$STAGE/starts-before.txt"
   ```
3. Who is online, as counts only; no names go into the log:
   ```sh
   docker logs --since 1h <nf neoforge container> 2>&1 | grep -c 'joined the game'
   docker logs --since 1h <nf neoforge container> 2>&1 | grep -c 'left the game'
   docker logs --tail 400 <nf velocity container> 2>&1 | grep -ci 'admit'
   for c in <ranger-yellow> <ranger-green> <ranger-blue> <ranger-red> <ranger-pink>; do docker logs --tail 400 "$c" 2>&1 | grep -i 'admit\|join\|connected' | tail -1; done
   ```
   Humans online is joined minus left over the window (a `list` count is better where the ops account has one). The
   `joined the game` and `left the game` wording is the vanilla server's, and the admission wording is UNVERIFIED on the
   node: copy one real line of each into the step log and match it before you rely on the counts. The restart drops every
   human online.

**RESTART**

```sh
docker compose -p geldar-nf -f "$F_BASE" -f "$F_BO" -f "$F_TEL" -f "$F_HUM" up -d --wait --wait-timeout 1200 --no-deps neoforge
```

`--no-deps` keeps the other services as they are, and compose recreates neoforge only because its config hash changed. Do
not add `--force-recreate`. Do not name any other service. The command returns when the container is healthy or after 20
minutes. The health check has a 15 minute `start_period`, so the wait can take several minutes; that is normal.

**AFTER**

4. Only neoforge changed. Compare the IDs and start times:
   ```sh
   docker ps -a --filter label=com.docker.compose.project=geldar-nf --format '{{.ID}} {{.Names}}' | sort > "$STAGE/ids-after.txt"
   diff "$STAGE/ids-before.txt" "$STAGE/ids-after.txt"
   docker ps -a --filter label=com.docker.compose.project=geldar-nf -q | xargs -r docker inspect -f '{{.Name}} {{.Id}} {{.State.StartedAt}}' | sort > "$STAGE/starts-after.txt"
   diff "$STAGE/starts-before.txt" "$STAGE/starts-after.txt"
   ```
   Expected: only the neoforge line differs (its ID and start time). The IDs and start times of `velocity`, `velocity-human`,
   `nats`, `eventsink`, `postgres`, `geldar-mcp` and the five rangers (`ranger-yellow`, `ranger-green`, `ranger-blue`,
   `ranger-red`, `ranger-pink`) are unchanged. Any other difference: stop and tell geldar-69.
5. Health. Poll until it prints `healthy`:
   ```sh
   docker inspect -f '{{.State.Health.Status}}' <nf neoforge container>
   ```
   `starting` for several minutes is expected under the 15 minute `start_period`. Not `healthy` 20 minutes after the restart
   command: stop and go to S6.
6. The new config hash equals H:
   ```sh
   docker inspect -f '{{index .Config.Labels "com.docker.compose.config-hash"}}' <nf neoforge container>
   ```
   Not H: stop and go to S6.
7. The mod loaded the new jar, and the export and responder are on:
   ```sh
   docker logs --since 30m <nf neoforge container> 2>&1 | grep -E 'geldar_neoforge (loaded on the dedicated server|export enabled, shard nf|block owner on, shard nf)'
   docker logs --since 30m <nf neoforge container> 2>&1 | grep -c 'neoforge-entrypoint:'
   docker exec <nf neoforge container> sha256sum /data/mods/geldar-neoforge.jar | cut -c1-8
   sha256sum "$NF_MOD_JAR_HOST" | cut -c1-8
   ```
   Expected: the three `geldar_neoforge` lines (`loaded on the dedicated server`, `export enabled, shard nf`,
   `block owner on, shard nf`); the count of `neoforge-entrypoint:` lines is `0`. The entrypoint logs only refusals, and each
   refusal line starts `neoforge-entrypoint:` and stops the start; a successful copy of the mod jar into `mods/` prints
   nothing. So the proof of the copy is the last two lines: the same 8 characters, the new jar's. The `docker exec` runs
   `sha256sum` only.
8. The Bodies rejoin. For each of the five:
   ```sh
   docker logs --since 10m <ranger container> 2>&1 | grep -i 'admit\|join\|connected' | tail -3
   ```
   Expected: an admission line for each of the five within a few minutes (the wording as in BEFORE 3). A Body that does not
   rejoin: tell geldar-69; do not restart the rangers from here. The humans reconnect on their own; record their count
   again, as in BEFORE 3.

**Stop rules.** Any of these: stop and go to S6.

- The container is not `healthy` 20 minutes after the restart command.
- The config hash is not H.
- Any service other than neoforge has a changed ID or start time (tell geldar-69 first, then S6).

Rollback (S4): S6. It restores the previous jar and pin, sets the flag off and restarts neoforge only, with the same command
and the same four files.

## What turning the export on does

The S3 overlay turns on the whole export, not only the responder (owner approval 2026-11-28). The facts below are from
the code: [neoforge/README.md](../../neoforge/README.md), `ExportListeners.java`, `EventMapping.java`, `ExportHandlers.java`
and `compose/nf-live.yml`.

- **Events.** Four types, published on `geldar.nf.<type>` (`geldar.<shard>.<type>`, shard `nf`):
  - `damage` (`LivingDamageEvent.Post`) and `death` (`LivingDeathEvent`, no drops, no respawn): written when they happen.
  - `sleep` (`CanPlayerSleepEvent`): written only when `getProblem()` is `null`; a refused sleep writes nothing.
  - `server_tps`: every 400 ticks (20 s at 20 TPS).
  No chat is exported, and the mod has no name mask (README, "This mod exports no chat").
- **Stream and storage.** The stream is the default `GELDAR_EVENTS` (`eventsink/src/config.ts`): 30 days (`max_age`) and a
  2 GiB cap. The nf `eventsink` service consumes it and writes every event to the nf Postgres `events` table. Nothing
  prunes that table yet (`eventsink/README.md`, "Retention of the Postgres `events` table": an open follow-up).
- **Who is named.** Agent life ids only. The README's "Privacy: no human name leaves the shard" paragraph: `player` is
  written only for an agent life id; a human's event is still written (positions, cause, dimension, time) with no
  `player` field, so humans are counted and anonymous.
- **Nothing reaches an agent.** The responder adds no chat line, no system line and no event; the Bodies read only the
  two contract subjects (decision [0481](../decisions/0481-nf-block-owner-responder.md), item 6). Decisions 0058 (the
  character knowledge boundary) and 0068 (nothing an agent can read may say that observers watch it) are the agent-text
  rules; 0059 says `identity_mode: watched` lets humans observe and says nothing to the agents. No MCP tool reads the
  events table: a grep of `threshold/` for SQL reads of `events` found none. That is a grep, not a proof.
- **How to turn it off.** Set `NF_BLOCKOWNER` to `off` or unset, then recreate neoforge with the three live overlay files
  (S6 step 3). The overlay is the only thing that sets the export and the responder, so both stop; the Bodies go back to
  `unknown`. Stored events stay in the stream and the database; how to purge them is not covered here.

## S5. Read-only proof

1. The Bodies' counters. Each Body logs one `ownership_lookups` JSON line per 60 s interval, and none when it was idle
   (`golem/src/body/ownership-counters.ts`, lines 102 to 112):
   `{"event":"ownership_lookups","interval_ms":60000,"total":{"lookups","cache_hits","queries","answered","truncated","unknown","errors","with_block",...},"interval":{...}}`.
   Read the `total` object of the last line of each of the five:
   ```sh
   for c in <ranger-yellow> <ranger-green> <ranger-blue> <ranger-red> <ranger-pink>; do docker logs --tail 400 "$c" 2>&1 | grep 'ownership_lookups' | tail -1 | grep -o '"total":{[^}]*}'; done
   ```
   - BEFORE (S0 recorded): `total.answered` 0 and `total.unknown` about 731 to 743 on each, and rising.
   - AFTER: `total.answered` above 0 on each of the five. `total.unknown` stops growing: take two lines one interval
     (60 s) apart and compare. An unchanged `unknown` between them is the proof.
2. The `no responders` lines stop. Read the Bodies' logs, not the NATS log (the NATS server never logs `no responders`):
   ```sh
   for c in <ranger-yellow> <ranger-green> <ranger-blue> <ranger-red> <ranger-pink>; do docker logs --since 5m "$c" 2>&1 | grep -c 'no responders'; done
   ```
   Expected: `0` on each, after a few minutes. Before S4 the lines read `block owner query ... failed ... no responders`
   (the wording as S0 recorded it).
3. The mod's lifecycle lines. Expected: `geldar_neoforge block owner on, shard nf` (`BlockOwnerLifecycle.java`, line 142).
   ```sh
   docker logs --since 30m <nf neoforge container> 2>&1 | grep 'geldar_neoforge block owner'
   ```
   Other lines the grep can show, and what each means: `geldar_neoforge block owner could not start (<ExceptionClass>...`
   (`BlockOwnerLifecycle.java`, line 146: the responder is down; go to S6 if it is the only start line); `geldar_neoforge
   block owner not started: export.enabled is not true` (`BlockOwnerConfig.java`, line 41: the overlay's export value did
   not apply; stop); `geldar_neoforge block owner not started: <problem>` (`BlockOwnerConfig.java`, line 49); and, at a
   stop only, `geldar_neoforge block owner stopped` (`BlockOwnerLifecycle.java`, line 170). The lines carry the shard token
   and an exception class, never a name or a position.
4. The data file. It is absent until the first record, so a `stat` error before any block is placed or broken is
   expected. It grows only after an agent or a human places or breaks a block:
   ```sh
   docker exec <nf neoforge container> stat -c '%s bytes %n' /data/geldar/blockowner.log
   ```
   It must never hold a player name. Each line is `BlockOwnerLine` JSON with the owner in field `o`: an agent life id
   (`^ag_[a-z][a-z0-9]{0,15}_[0-9]{2,}$`), the constant `human`, or `null` (a cleared cell). Count the lines that are none
   of those, without printing any line:
   ```sh
   docker exec <nf neoforge container> grep -vcE '"o":(null|"human"|"ag_[a-z][a-z0-9]{0,15}_[0-9]{2,}")' /data/geldar/blockowner.log
   ```
   Expected: `0`. Any other count: stop, do not copy the file anywhere, and tell geldar-69. A `grep: not found` error
   means the check did not run: stop; do not fall back to printing the file.
5. The subject. A request on `geldar.nf.blockowner.query` gets a reply. The method is N1 step 12 in
   [nf-rangers.md](nf-rangers.md) (a one-shot nats CLI client with the password file mounted read only; UNVERIFIED on the
   node). Use it only if N1 step 12 was run on the node, with the request shape from `contract/`. Otherwise write
   `not run: the Bodies' answered counter is the proof` in the step log.

Expected end state: the Bodies' `total.answered` is above 0 and their `unknown` has stopped growing; no `no responders`
lines; the data file holds agent and `human` owners only (the count in item 4 is `0`).

Rollback: S6.

## S6. Whole rollback

Use this if S4 or S5 fails, or the owner says stop.

1. Restore the previous jar and its pin. The rollback jar is the one S0 recorded: the file `geldar-neoforge.jar` in the
   `nf-stage-1c-20261117T204943Z` directory (its sha256 starts `03ed8dc6`; the full hash was recorded at S0). S2 never
   overwrites it. Set the shell values back to it, and check the first 8 characters:
   ```sh
   export NF_MOD_JAR_HOST="<rollback jar path, from the S0 record>"
   export NF_MOD_SHA256="<the full 64-character hash recorded at S0>"
   sha256sum "$NF_MOD_JAR_HOST" | cut -c1-8      # expected 03ed8dc6
   ```
2. Set the flag off: `export NF_BLOCKOWNER=off` (or `unset NF_BLOCKOWNER`). Nothing is restored on the node: S3 wrote no
   file, and the flag is an env value only. Do not edit any properties file.
3. Recreate neoforge with the three live overlay files only: `compose/nf-live.yml`, `nf-live-telemetry.yml` and
   `nf-live-human.yml`, not the block-owner file, so the export and the responder go off again. Use the same `NF_HUMAN`,
   `NF_TELEMETRY` and `NF_EXTRA_MODS` exports as S3, and the same command form as S4:
   ```sh
   docker compose -p geldar-nf -f "$F_BASE" -f "$F_TEL" -f "$F_HUM" up -d --wait --wait-timeout 1200 --no-deps neoforge
   ```
4. Prove the base again:
   - The neoforge config hash prefix is back to `e75fa1f0`:
     `docker inspect -f '{{index .Config.Labels "com.docker.compose.config-hash"}}' <nf neoforge container> | cut -c1-8`.
   - The other services' container IDs are unchanged. Compare the lines that are not neoforge with the S4 BEFORE list:
     `diff <(grep -v neoforge "$STAGE/ids-before.txt") <(docker ps -a --filter label=com.docker.compose.project=geldar-nf --format '{{.ID}} {{.Names}}' | grep -v neoforge | sort)`
     Expected: no output.
   - The Bodies rejoin, and their `ownership_lookups` lines go back to `unknown` (expected: the counters show `unknown`
     growing again). Use S5 item 1 to read them.
   - The neoforge log no longer shows the block-owner lifecycle: `docker logs --since 15m <nf neoforge container> 2>&1 | grep -c 'geldar_neoforge block owner on'` is `0`.
   - The export is off: `grep -c 'geldar_neoforge export enabled'` is `0` (the log shows `geldar_neoforge export disabled`).
5. The NATS grants added in S1 may stay: they are harmless without the responder, since the mod's subscribe is unused.
   Removing them is S1's rollback, done only if the owner asks. Stored events stay in the database and the stream. The
   data file `geldar/blockowner.log` stays on the volume; nothing reads it while the feature is off.

Tell geldar-69 what state the node is in, with the step log attached.

## What is not verified here

- The build command for the jar (S2 step 1), the volume mountpoint and its owner (S3), the NATS reload and monitoring
  wording (S1 step 7), the Body log wording (S0, S4, S5), and the NATS CLI check (S1 step 8, S5 item 5). Each is marked
  UNVERIFIED at its step; read the real output and match it before you proceed.
- The shutdown write of the listeners after `stop()` (decision 0481, known gaps) is not proven by this runbook.
- The Bodies' own-owner comparison (`human` against the bot's name) is read from the decision, not run on a live Body.
