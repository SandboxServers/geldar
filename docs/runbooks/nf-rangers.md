---
title: The Turbo rangers lane on geldar-nf
type: how-to
audience: operators
status: draft
last_verified: 2026-11-28 against the phase1/nf-rangers branch (before merge)
companions: [README.md, nf-live-project.md, nats-auth-inplace.md, skins.md, retire-an-agent.md]
sources: [compose/nf-live.yml, compose/nf-live-rangers.yml, deploy/nf-deploy.sh, deploy/nf-rangers-lib.sh, deploy/nats-auth-nf.ps1, shards/nf-mind.yaml, docs/analysis/neoforge/turbo-rangers-packets.md, docs/runbooks/nats-auth-inplace.md, docs/runbooks/skins.md, tools/players-cli/src/cli.ts]
---

# The Turbo rangers lane on geldar-nf

This runbook brings the five Turbo rangers (ranger-yellow, ranger-green, ranger-blue, ranger-red, ranger-pink) and their door,
geldar-mcp, onto the NeoForge shard project geldar-nf on the node. It is the node half of packets P2 to P5 in
`docs/analysis/neoforge/turbo-rangers-packets.md`. Read [nf-live-project.md](nf-live-project.md) first for the project itself.

**Run one step at a time, through the coordinator geldar-69.** Each step below needs an owner "go" recorded by geldar-69
before you start it. Stop at the first step that does not produce its expected output, do its rollback if it says one, and tell
geldar-69. Never run two steps at once, and never skip ahead.

## Order of the whole lane

Run the steps in this order, each one only after its owner "go" and the previous step's expected output:

1. N0, N1, N1b, N1a, N3a, N2, N3b, N3c (node environment values), N4, N5, N6, N7
2. The Caddy runbook [nf-mcp-caddy.md](nf-mcp-caddy.md): one board-proxy restart, with DNS in place and the owner's approval
3. Held packet 4: hand the ids and tokens to scriptorium, once kit 0.3.0 and the Mind-host CPU measurement are in. The MCP URL
   form is `https://mcp.neoforge.<domain>/p/<life-dash-id>`

## Rules for every step

- The ops account is uid 1001. Export `NF_SERVICE_UID=1001` and `NF_SECRETS_DIR=<node secrets-nf directory>` in the shell first.
  Run commands from the node checkout (`<node checkout>`).
- Use `DEPLOY_DRY_RUN=1` first wherever the script supports it.
- Never print the contents of a secret file. Use `test -s`, `stat -c '%a %U'`, or `sha256sum` to check a file.
- Never run `docker compose down`, anything with `--volumes`, or any recreate that names `neoforge`, `postgres` or `nats`.
  Never use a pattern kill (`pkill`, `killall`).
- A repo change does not reach the node by itself. `compose/**`, `deploy/**` and `shards/**` arrive only by the tree update in
  N3a (the export) and N3b (the P1 commit).
- Every `plan`, `up`, `rangers-admin` and `probe` command carries the same `NF_HUMAN`, `NF_TELEMETRY` and `NF_EXTRA_MODS` as the
  live run. Take the values from the live run (`NF_TELEMETRY` and `NF_EXTRA_MODS` from the ops env file, `NF_HUMAN` from the shell;
  never print the file). The `<same as the live run>` placeholders are not shell syntax: replace each with the live value. Omitting
  one changes the render: compose recreates `neoforge`, and `check_human_orphan` refuses while a human container exists.
- Use `<nf nats container>`, `<nf velocity container>`, `<nf postgres container>` and `<ranger container>` for the container
  names; read the real names with `docker ps` in N0.

## N0. Preflight (read only)

```sh
docker ps --filter label=com.docker.compose.project=geldar-nf --format '{{.Names}} {{.Status}}'
free -m
ss -ltn | grep 46788
```

Expected: the six base services (nats, postgres, eventsink, neoforge, velocity, velocity-human) show `Up ... (healthy)`.
`free -m` shows `available` above 30000 MiB. `ss` prints nothing.

Rollback: none (read only). If a base service is not healthy, stop and tell geldar-69.

### N0 (continued). Where the shell values come from (read only)

`NF_HUMAN`, `NF_HUMAN_BIND`, `NF_HUMAN_PORT`, `NF_TELEMETRY` and `NF_EXTRA_MODS` are shell exports at bring-up. They are not
committed ([nf-live-project.md](nf-live-project.md) section 10.2). The source of truth for the running project is the containers.
The two commands below print only whether the human binding is loopback, its port, and overlay file names. No address goes into
the repo or the step log.

```sh
docker inspect -f '{{range $p, $b := .NetworkSettings.Ports}}{{range $b}}{{.HostIp}} {{.HostPort}}{{"\n"}}{{end}}{{end}}' <nf velocity-human container> | awk 'NF==2 { print (($1=="127.0.0.1") ? "loopback" : "NOT loopback"), "port", $2 }'
docker inspect -f '{{index .Config.Labels "com.docker.compose.project.config_files"}}' <nf neoforge container> | tr ',' '\n' | xargs -n1 basename
```

Expected: one `loopback` or `NOT loopback` line with a port, and the overlay names the live project was brought up with (for
example `nf-live.yml`, `nf-live-rangers.yml`). Map them to the shell values:

- `nf-live-human.yml` listed: `NF_HUMAN=on`. Set `NF_HUMAN_BIND` and `NF_HUMAN_PORT` from the first command (the address stays in
  the shell). No such line: `NF_HUMAN` is unset or `off`.
- `nf-live-telemetry.yml` listed: `NF_TELEMETRY=on`.
- `nf-live-mod-<name>.yml` listed: `NF_EXTRA_MODS` names that mod overlay. The exact value form is UNVERIFIED: read how
  `deploy/nf-deploy.sh` parses `NF_EXTRA_MODS` before you set it.

If a listed overlay and the shell value disagree, stop and tell geldar-69. `<nf neoforge container>` and `<nf velocity-human container>`
are the names from `docker ps` in N0.

## N1. NATS users, in place (no restart)

N1 adds two users, `ranger` and `mcp`, to the live `nats-auth.conf` and sends it a SIGHUP. It does not regenerate anything. The
new conf is the node's live file plus only those two user lines and their permission lines. Every existing user line and every
existing password stays byte-identical. The reload is the in-place path the Colo NATS conf uses ([nats-auth-inplace.md](nats-auth-inplace.md),
the in-place section). It is **not** `refresh-secrets`: that verb recreates neoforge too, which restarts the world, and it needs
geldar-69's say first. Do not use it for N1.

The two user lines are the generator's output for `ranger` and `mcp` in `deploy/nats-auth-nf.ps1` on main (`Get-NfNatsUsers`,
the `$broadDeny` list, and the `mcp` and `ranger` entries, with `$s` = `nf`). They are copied from it, not retyped. If the
generator changes, re-copy them. The password field is the placeholder `@PASSWORD@`, filled from the password file at write
time; no password is printed.

**Re-measure the node right before N1.** The numbers are from this moment, not from the plan.

```sh
docker stats --no-stream
free -m
```

Expected: `free -m` `available` above 30000 MiB, with the project's six services at their normal CPU. Record both outputs in the
step log. If available memory is below 30000 MiB, stop and tell geldar-69: the rangers add five Bodies and one door on this node.
The CPU floor is owner-set and not in this runbook; geldar-69 gives it with the go.

**Variables and the secrets directory (read only).** The ops account is uid 1001 (see "Rules for every step"), and the compose
services run as `NF_SERVICE_UID` (`compose/nf-live-rangers.yml`), so the secret files must be owned by that uid.

```sh
export NF_SECRETS_DIR=<node secrets-nf directory>
export NF_SERVICE_UID=1001
export STAGE="$HOME/nats-stage-rangers"
umask 077
mkdir -p "$STAGE"
stat -c '%a %u:%g %U %n' "$NF_SECRETS_DIR" "$NF_SECRETS_DIR/nats-auth.conf" "$NF_SECRETS_DIR/nats-neoforge.txt"
```

Expected: the directory is `700` and the live conf `600`, both owned by the ops account. The sibling `nats-neoforge.txt` is
`600 1001:1001` (UNVERIFIED on the node: this is the check). The new password files must match the sibling's owner and mode. If the
sibling is owned by another uid, stop and tell geldar-69 before you create anything.

1. Create the four new password files on the node, only if missing. The value is never printed. The ops account is uid 1001, so
   the files are created with the service owner; the `stat` in step 2 is the check.
   ```sh
   umask 077
   for f in nats-ranger.txt nats-mcp.txt postgres-mcp.txt mcp-token-pepper.txt; do
     if test -s "$NF_SECRETS_DIR/$f"; then echo "kept $f"; else
       printf '%s' "$(openssl rand -hex 32)" > "$NF_SECRETS_DIR/$f" && echo "created $f"
     fi
   done
   stat -c '%a %u:%g %n' "$NF_SECRETS_DIR"/nats-ranger.txt "$NF_SECRETS_DIR"/nats-mcp.txt "$NF_SECRETS_DIR"/postgres-mcp.txt "$NF_SECRETS_DIR"/mcp-token-pepper.txt
   ```
   Expected: one `created <name>` or `kept <name>` per file, and `600 1001:1001` for each `stat` line (a `test -s` failure on an
   empty file recreates it, as the generator does). If a `stat` line shows another owner, stop; the owner is fixed by the account
   that owns the directory, not in this runbook.

   Rollback: `rm` only the files this step printed as `created`. Do it before N2 starts.

2. Stage a copy of the live conf outside the live path (the live file is not touched):
   ```sh
   cp -p "$NF_SECRETS_DIR/nats-auth.conf" "$STAGE/nats-auth.live.conf"
   sha256sum "$NF_SECRETS_DIR/nats-auth.conf" "$STAGE/nats-auth.live.conf"
   ```
   Expected: the two hashes are equal.

3. Write the two user-line templates. The heredocs are quoted, so `$` is not expanded:
   ```sh
   cat > "$STAGE/ranger.tpl" <<'EOF'
         { user: "ranger", password: "@PASSWORD@", permissions: { publish: { allow: ["geldar.nf.>", "$JS.API.>", "$JS.ACK.>", "_INBOX.>", "$KV.geldar-life-registry.>", "$KV.geldar-checkpoints.>", "$KV.geldar-body-generation.>", "$KV.geldar-skins.>", "$KV.geldar-plans.>", "$KV.geldar-seen.>"], deny: ["geldar.nf.kino.>", "geldar.nf.blockowner.changed", "geldar.nf.ctl.body.>", "geldar.nf.helper.body.>", "geldar.nf.state.*.level", "geldar.nf.body.*.hearing", "geldar.nf.provenance.>", "geldar.nf.life.>", "geldar.nf.maintenance", "geldar.nf.dlq", "$JS.API.STREAM.DELETE.>", "$JS.API.STREAM.PURGE.>", "$JS.API.CONSUMER.DELETE.>"] }, subscribe: { allow: ["geldar.nf.body.>", "geldar.nf.blockowner.changed", "geldar.nf.state.*.level", "geldar.nf.provenance.>", "_INBOX.>"], deny: ["_INBOX.human.>"] }, allow_responses: true } }
   EOF
   cat > "$STAGE/mcp.tpl" <<'EOF'
         { user: "mcp", password: "@PASSWORD@", permissions: { publish: { allow: ["geldar.nf.sovereign_call", "geldar.nf.body.>", "$KV.geldar-presence.>", "$JS.API.>", "$JS.ACK.>", "_INBOX.>"], deny: ["geldar.nf.body.*.hearing", "geldar.nf.maintenance", "geldar.nf.dlq", "$JS.API.STREAM.DELETE.>", "$JS.API.STREAM.PURGE.>", "$JS.API.CONSUMER.DELETE.>"] }, subscribe: { allow: ["_INBOX.>"], deny: ["_INBOX.human.>"] }, allow_responses: true } }
   EOF
   ```
   Expected: no output. The deny lists are the `$broadDeny` list (generator line 44) plus the mcp and ranger PubDeny and SubDeny
   entries (lines 75 and 79-80). The indent is six spaces, as in the live file.

4. Fill each password from its file. `awk` reads the file, so the value never reaches a command line or the terminal:
   ```sh
   awk -v pf="$NF_SECRETS_DIR/nats-ranger.txt" 'BEGIN { if ((getline p < pf) <= 0 || p == "") exit 1; close(pf) } { gsub(/@PASSWORD@/, p); print }' "$STAGE/ranger.tpl" > "$STAGE/ranger.line"
   awk -v pf="$NF_SECRETS_DIR/nats-mcp.txt" 'BEGIN { if ((getline p < pf) <= 0 || p == "") exit 1; close(pf) } { gsub(/@PASSWORD@/, p); print }' "$STAGE/mcp.tpl" > "$STAGE/mcp.line"
   grep -c '@PASSWORD@' "$STAGE/ranger.line" "$STAGE/mcp.line"
   ```
   Expected: `0` for each file. A non-zero exit from either awk, or a placeholder left behind, means STOP: the password file is
   empty or unreadable.

5. Build the new conf. The anchor is the users list: the one line `    ]` that closes it, and the user line directly above it
   (the last user). `awk` counts the anchor, so a missing or doubled anchor stops the step. The last user line gains a comma, which
   the array needs, and the two new lines follow it; nothing else changes:
   ```sh
   grep -c -E '\{ user: "(ranger|mcp)"' "$STAGE/nats-auth.live.conf"
   awk -v R="$STAGE/ranger.line" -v M="$STAGE/mcp.line" '
   { l[NR] = $0 }
   END {
     c = 0; n = 0
     for (i = 1; i <= NR; i++) if (l[i] == "    ]") { n++; c = i }
     if (n != 1 || c < 2) { print "STOP: users close line missing or ambiguous" > "/dev/stderr"; exit 1 }
     if (l[c-1] !~ /allow_responses: true } }$/) { print "STOP: the line above ] is not a user line" > "/dev/stderr"; exit 1 }
     for (i = 1; i < c - 1; i++) print l[i]
     print l[c-1] ","
     while ((getline x < R) > 0) print x ","
     close(R)
     while ((getline x < M) > 0) print x
     close(M)
     for (i = c; i <= NR; i++) print l[i]
   }' "$STAGE/nats-auth.live.conf" > "$STAGE/nats-auth.new.conf" || { echo "STOP: anchor check failed"; false; }
   ```
   Expected: the first `grep -c` prints `0` (neither user exists yet; a non-zero count means STOP, the users are already in the
   conf). The awk prints nothing and writes `nats-auth.new.conf`.

6. Validate the new conf with the project's pinned NATS image, read only, no network, the conf mounted read only. The live
   container is not used:
   ```sh
   docker run --rm --pull never --network none --read-only --entrypoint nats-server -v "$STAGE/nats-auth.new.conf:/etc/nats/nats-auth.conf:ro" nats:2.15.1-alpine@sha256:7ae34c25dfd6fe2e01c6483eabef20d796690fdcac6c4d94ca780a6cf9877fde -t -c /etc/nats/nats-auth.conf
   ```
   Expected: exit 0 and a line saying the configuration is valid (the wording is UNVERIFIED). Any error: STOP.
   **This validation is the gate.** Steps 7 to 9 do not run unless this step exits 0, and the comma in step 5 is accepted or
   rejected here, not by the diff.

7. Redacted diff. Passwords are masked, and the diff must show only the expected change, or STOP:
   ```sh
   diff <(sed -E 's/password: "[^"]*"/password: "<redacted>"/' "$STAGE/nats-auth.live.conf") <(sed -E 's/password: "[^"]*"/password: "<redacted>"/' "$STAGE/nats-auth.new.conf")
   grep '^ *http:' "$NF_SECRETS_DIR/nats-auth.conf" "$STAGE/nats-auth.new.conf"
   ```
   Expected: the diff has one `<` line (the old last user line) and three `>` lines: that same line with a trailing comma, then the
   `ranger` line, then the `mcp` line. Nothing else, no other hunk. The two `http:` lines are equal. Any other difference: STOP.
   (The comma on the old last line is the one change to an existing line. The generator `deploy/nats-auth-nf.ps1` joins the user
   entries with `,` and no trailing comma, so its users array has a comma between entries; the appended entry needs the same.
   Whether NATS accepts that comma is UNVERIFIED until step 6 passes.)

8. Backup the live conf with a timestamp (the rollback uses it). Record its inode before the write in step 9:
   ```sh
   BAK="$NF_SECRETS_DIR/nats-auth.conf.bak-$(date -u +%Y%m%dT%H%M%SZ)"
   cp -p "$NF_SECRETS_DIR/nats-auth.conf" "$BAK" && cmp "$NF_SECRETS_DIR/nats-auth.conf" "$BAK" && stat -c '%a %i %n' "$BAK" "$NF_SECRETS_DIR/nats-auth.conf"
   ```
   Expected: `cmp` is silent; the backup is `600`; the live conf's inode number is the one you record.

9. Write the new conf in place. The container bind-mounts this one file, so the write must keep its inode:
   ```sh
   cat "$STAGE/nats-auth.new.conf" > "$NF_SECRETS_DIR/nats-auth.conf"
   sha256sum "$NF_SECRETS_DIR/nats-auth.conf" "$STAGE/nats-auth.new.conf"
   stat -c '%a %u %i %n' "$NF_SECRETS_DIR/nats-auth.conf"
   ```
   Expected: the two hashes are equal, mode `600`, and the inode is the one recorded in step 8. `mv` would put a new inode on the
   path, and the container would keep reading the old file. `cp` only keeps the inode while the destination exists and is not
   replaced; `cat >` is the form that writes the same inode and leaves mode and owner alone.

10. Reload with SIGHUP (not a restart). Read the NATS and service state before and after (step 11).
   ```sh
   docker kill --signal=HUP <nf nats container>
   docker logs --since 2m <nf nats container> 2>&1 | tail -n 20
   ```
   Expected (the log wording is UNVERIFIED on nf): a line with `Reloaded server configuration` and a line with
   `Reloaded: authorization users`, and no `[ERR]` line.

11. Connection counts and uptime, before step 9 and after step 10. The count must be unchanged; a service restart is a STOP.
   ```sh
   docker exec <nf nats container> wget -qO- http://127.0.0.1:8222/connz | grep -o '"num_connections": *[0-9]*'
   docker ps --filter label=com.docker.compose.project=geldar-nf --format '{{.Names}} {{.Status}}'
   ```
   Expected: the same `num_connections` before and after (UNVERIFIED: the image has `wget`; the repo has no other read-only
   `/connz` check). `velocity`, `neoforge` and `eventsink` keep their uptime. A count that moves by one or two as clients
   reconnect is not a STOP on its own; say so in the log.

12. Per-role allow and deny checks. The repo has no verified check command for these, so this step is UNVERIFIED on the node. Use
   the nats CLI or the node's admin helper from a one-shot client on the nf network with the password file mounted read only.
   Never put a password on a command line. If neither tool can read a password file, STOP and report.
   - `ranger` connects, publishes `geldar.nf.body.ag_turboyelo_01.snapshot` (allowed), and is refused `geldar.nf.maintenance` (denied).
   - `mcp` connects, publishes `geldar.nf.sovereign_call` (allowed), and is refused `geldar.nf.body.ag_turboyelo_01.hearing` and
     `geldar.nf.maintenance` (denied), and is refused a subscribe to `_INBOX.human.x`.
   - Expected for a refusal: a permissions violation reported by the client (the wording is UNVERIFIED). The denied subject must
     not be delivered to any other client.

**Rollback.** Put the backup back in place, the same way, and reload. Then run the step 11 and step 12 checks again; the `ranger` and
`mcp` users are then expected to be refused, and the existing users must still connect:
```sh
cat "$BAK" > "$NF_SECRETS_DIR/nats-auth.conf"
sha256sum "$NF_SECRETS_DIR/nats-auth.conf" "$BAK"
docker kill --signal=HUP <nf nats container>
```
The four new password files may stay; the extra users are harmless unused. If the reload fails and the conf will not load,
roll back and tell geldar-69; the fallback is a restart path that recreates neoforge and needs a notice and an owner go.

## N1b. KV buckets `geldar-presence` and `geldar-skins` (read only first)

The Bodies watch `geldar-presence`, and the skins step writes `geldar-skins`. UNVERIFIED whether the nf project has either
bucket: the repo has no nf step that creates them. `tools/admin/admin.sh` has an `ensure-skins-bucket` verb (it runs
`golem/src/ensure-skins-bucket.ts`), and no runbook calls it yet. Read first, and create nothing until the read shows a gap:

```sh
docker exec <nf nats container> wget -qO- 'http://127.0.0.1:8222/jsz?streams=1' | grep -o 'KV_geldar-[a-z-]*'
```

Expected (UNVERIFIED on nf): the names of the existing KV streams. If `KV_geldar-skins` is listed, the skins bucket exists; if
`KV_geldar-presence` is listed, the presence bucket exists. If one is missing, and only then, run the admin verb one-shot (the
`rangers-admin` entrypoint accepting `ensure-skins-bucket` is UNVERIFIED; if it does not, STOP and tell geldar-69):

```sh
NF_TOKENS_DIR=/etc/geldar/tokens-nf NF_HUMAN=<same as the live run> NF_TELEMETRY=<same as the live run> NF_EXTRA_MODS=<same as the live run> docker compose -p geldar-nf -f compose/nf-live.yml -f compose/nf-live-rangers.yml --profile admin run --rm --no-deps rangers-admin ensure-skins-bucket
```

Expected: a one-line OK, then the same read again showing the bucket. **Rollback.** None needed: an empty bucket holds no world data.
Deleting a bucket is a stream delete, which the `mcp` user is denied.

## N1a. Tokens directory (before N2)

The `rangers-admin` one-shot mounts a host directory for token files (`compose/nf-live-rangers.yml`, `create_host_path: false`).
Compose never creates it, so the run fails until it exists. Create it outside the checkout, mode 0700, owned by the service uid,
the same way as the skins directory in [skins.md](skins.md) (`sudo` is needed because `/etc/geldar` is root-owned):

```sh
sudo install -d -m 0700 -o "$NF_SERVICE_UID" -g "$NF_SERVICE_UID" /etc/geldar/tokens-nf
export NF_TOKENS_DIR=/etc/geldar/tokens-nf
stat -c '%a %u %n' "$NF_TOKENS_DIR"
```

Expected: `700 1001 /etc/geldar/tokens-nf` (the uid is `NF_SERVICE_UID`). `N2` to `N5` pass `NF_TOKENS_DIR` to each `rangers-admin` run.

**Rollback.** `sudo rmdir /etc/geldar/tokens-nf` (it refuses while the directory holds files, which is correct), then `unset NF_TOKENS_DIR`.

## N2. Database (additive)

Needs the admin image `geldar-admin:nf-live` from N3a, which runs before N2 in the order above. If the image is not built, stop and run N3a first. Take a `pg_dump` of `geldar_nf` through an owner-approved path first:
that dump is the real rollback.

```sh
NF_TOKENS_DIR=/etc/geldar/tokens-nf NF_HUMAN=<same as the live run> NF_TELEMETRY=<same as the live run> NF_EXTRA_MODS=<same as the live run> docker compose -p geldar-nf -f compose/nf-live.yml -f compose/nf-live-rangers.yml --profile admin run --rm --no-deps rangers-admin migrate --dry-run
```

Expected: the dry run lists five pending files, `0031`, `0053`, `0057`, `0067` and `0068`, all additive. Stop if it lists any other
file. Read only, before the apply: the database already holds the `mcp_*` tables (empty), and the roles exist. Only `geldar` can log in;
`geldar_mcp` is NOLOGIN until the second command below sets its password:

```sh
docker exec <nf postgres container> psql -U geldar -d geldar_nf -Atc "select tablename from pg_tables where tablename like 'mcp_%' order by 1; select rolname, rolcanlogin from pg_roles where rolname in ('geldar','geldar_mcp') order by 1"
```

Expected: the `mcp_*` names (no rows, or empty tables), then `geldar|t` and `geldar_mcp|f`. Then apply without `--dry-run`:

```sh
NF_TOKENS_DIR=/etc/geldar/tokens-nf NF_HUMAN=<same as the live run> NF_TELEMETRY=<same as the live run> NF_EXTRA_MODS=<same as the live run> docker compose -p geldar-nf -f compose/nf-live.yml -f compose/nf-live-rangers.yml --profile admin run --rm --no-deps rangers-admin migrate
NF_TOKENS_DIR=/etc/geldar/tokens-nf NF_HUMAN=<same as the live run> NF_TELEMETRY=<same as the live run> NF_EXTRA_MODS=<same as the live run> docker compose -p geldar-nf -f compose/nf-live.yml -f compose/nf-live-rangers.yml --profile admin run --rm --no-deps rangers-admin migrate --set-role-password geldar_mcp --password-file /run/secrets/postgres-mcp.txt
```

Expected: a one-line OK for the second command, and no password printed. Verify read only:

```sh
docker exec <nf postgres container> psql -U geldar -d geldar_nf -Atc "select max(version) from schema_migrations; select rolcanlogin from pg_roles where rolname='geldar_mcp'"
```

Expected: `0068` and `t`.

**Rollback.** Migrations are forward only. `ALTER ROLE geldar_mcp NOLOGIN` restores the role state. The real rollback is the
`pg_dump` taken first, restored by the owner.

## N3a. Build the images and re-export the tree (allowed before P1)

The node's source tree is an old exported commit: `compose/nf-live-rangers.yml` and `deploy/nf-rangers-lib.sh` are not on it.
N3a brings the tree to the main commit that contains both #991 and #992 (`<main commit with #991 and #992>`, see N3b) and builds the images. It starts and
recreates no container.

**Which path.** The supported path is the SAFE-EXPORT procedure in [nf-live-project.md](nf-live-project.md) (`git archive` of the
commit, the path check, extraction into an empty directory outside any checkout). `deploy/colo-cd.sh` is the Colo CD and reads its
own src extract; it is not the path for this lane, and no nf CD is verified in the repo (UNVERIFIED).

1. Check what the node tree is (read only):
   ```sh
   test -d <node checkout>/.git && git -C <node checkout> rev-parse HEAD || echo 'export (no .git)'
   test -e <node checkout>/compose/nf-live-rangers.yml && echo 'rangers overlay present' || echo 'rangers overlay absent'
   ```
   Expected on the old tree: `rangers overlay absent`. If `present` and the commit is `<main commit with #991 and #992>` or later, skip to step 5.

2. On the trusted machine, export the commit. Keep the archive and the export outside any checkout. Run the same steps in pwsh 7
   on the desktop (its `tar` is bsdtar). Stop at the first failed step:
   ```sh
   ARCH="$HOME/nf-export/<main sha>.tar"; LIST="$HOME/nf-export/<main sha>.list"; EXP="$HOME/nf-export/<main sha>"
   mkdir -p "$EXP" && test -z "$(ls -A "$EXP")"
   git archive -o "$ARCH" <main sha>
   tar -tf "$ARCH" > "$LIST" && ! grep -E '^/|^[A-Za-z]:|(^|/)\.\.(/|$)' "$LIST"
   tar -xf "$ARCH" -C "$EXP" && test -e "$EXP/compose/nf-live-rangers.yml" && test -e "$EXP/deploy/nf-rangers-lib.sh"
   ```
   Expected: the path grep prints nothing (a hit fails the chain and stops), and the last `test` passes. Never pipe the archive
   into `tar`.

3. Back up the old tree, then copy the export over it. The secrets are not in the archive and stay where they are (`NF_SECRETS_DIR`).
   The copy channel from the trusted machine to the node is not named in the repo (UNVERIFIED): use the channel the owner approved.
   ```sh
   cp -a <node checkout> <node checkout>.bak-$(date -u +%Y%m%dT%H%M%SZ)
   ```
   Then copy `$EXP` over `<node checkout>`. Check one file by hash on both sides, read only:
   `sha256sum <node checkout>/compose/nf-live-rangers.yml` must equal `sha256sum "$EXP/compose/nf-live-rangers.yml"`.

   Rollback: move the new tree aside and the backup back (UNVERIFIED that no running container mounts a path under the checkout;
   check `docker inspect -f '{{range .Mounts}}{{.Source}} {{end}}' <nf neoforge container>` before the move).

4. (Only if the node tree is a git checkout instead: `git -C <node checkout> fetch` then `git -C <node checkout> merge --ff-only <main sha>`, where `<main sha>` is the main commit with #991 and #992.)

5. Build the three images. `build` starts no container. The first command records any existing tags:
   ```sh
   docker images -q geldar-mcp:nf-live geldar-body:nf-live geldar-admin:nf-live
   docker compose -p geldar-nf -f compose/nf-live.yml -f compose/nf-live-rangers.yml build geldar-mcp ranger-yellow rangers-admin
   docker images | grep -E 'geldar-(mcp|body|admin):nf-live'
   ```
   Expected: the first command prints nothing (if it prints IDs, record them). `build` finishes for three images, each from its
   Dockerfile: `geldar-mcp:nf-live` from `threshold/mcp/Dockerfile`, `geldar-body:nf-live` from `golem/Dockerfile` (the ranger
   Body image, `NF_BODY_IMAGE`; the other four ranger services share it), and `geldar-admin:nf-live` from `tools/admin/Dockerfile`
   (`NF_ADMIN_IMAGE`). All three contexts are the repo root (`context: ..`). `docker images` lists the three tags with a new
   creation time.

   **Rollback.** If the first command printed nothing, `docker rmi geldar-mcp:nf-live geldar-body:nf-live geldar-admin:nf-live`.
   If it printed IDs, re-tag those IDs back to the tags. Do not remove any other image.

## N3b. P1 gate and config (before N4)

**Prerequisite P1 (hard gate).** Golem must accept `neoforge` as an RCON host. P1 is PR #988, MERGED as
`437a432c6f6554f60589065c09f26c1758a83a79` and deployed to the golem image. `check_rangers_inputs` refuses `plan` and `up` without
it, so the deploy still refuses without it. Do not start N4 before P1 is in the tree and the five ranger Bodies are recreated from
it. Without P1 the Bodies crash-loop under `restart: unless-stopped`, because they cannot reach RCON on `neoforge`.

Confirm P1 on the node tree after N3a (read only; the tree must be the one N3a exported):

```sh
grep -n 'neoforge' <node checkout>/golem/src/config.ts
```

Expected: the `IN_NETWORK_HOSTS` set includes `'neoforge'` (the line is `const IN_NETWORK_HOSTS = new Set([... 'neoforge'])`). No match means the tree predates P1: STOP.

N3a must bring the tree to the main commit that contains both #991 and #992, which is later than `437a432c`. N4 needs #992 (it adds
`NF_MCP_TRUSTED_PROXIES`). `d8a4f21e` is the floor for the overlay only; it is not enough for N4, so N3a exports the `<main commit with #991 and #992>` instead. Repeat N3a steps 2 and 3
at that commit (`<main commit with #991 and #992>`), or step 4 on a git checkout. Then check the config, read only:

```sh
docker compose -p geldar-nf -f compose/nf-live.yml -f compose/nf-live-rangers.yml config --quiet
```

Expected: nothing printed. Rollback: as N3a step 3, with the old backup.

## N3c. Node environment values (read first, then set)

Set these before N4. Each value is read first, and no value is written into the repo or this runbook.

| Variable | Value | Where it is set | Check |
|---|---|---|---|
| `GELDAR_NF_MCP_UPSTREAM` | `127.0.0.1:46788` | the root-only `GELDAR_PUBLIC_ENV` file that `deploy/colo-public.sh` reads. The operator edits it; it has no default. Same form as `GELDAR_MCP_UPSTREAM`: `127.0.0.1:<port>` | `46788` is `RANGERS_PORT` in `deploy/nf-rangers-lib.sh` and the loopback publish in `compose/nf-live-rangers.yml` |
| `NF_MCP_TRUSTED_PROXIES` | `<geldar-nf gateway>` | exported in the shell that runs `deploy/nf-deploy.sh` for N4 (PR #992 adds this variable; the tree needs #992, see N3b) | read the gateway, read only: `docker network inspect geldar-nf_nf --format '{{range .IPAM.Config}}{{.Gateway}}{{end}}'` |

The `<geldar-nf gateway>` is the gateway address of the `geldar-nf` bridge network. Its subnet is auto-assigned, not pinned; it
changes only if the network is recreated. Read it, do not type it from memory, and never write the address into the repo, this
runbook or the step log: use the placeholder.

```sh
docker network inspect geldar-nf_nf --format '{{range .IPAM.Config}}{{.Gateway}}{{end}}'
```

Expected: one address (the gateway). Empty output means the network name differs: STOP and read `docker network ls`.

**UNVERIFIED:** that Docker's userland proxy presents this bridge gateway as the caller address on this node. The check is the
first request (see N4): the address the MCP logs for the caller must equal `NF_MCP_TRUSTED_PROXIES` (the same check as
`deploy/README.md`, "Live check for the trusted proxies"). If it differs, set `NF_MCP_TRUSTED_PROXIES` to the logged address and
recreate `geldar-mcp` through `deploy/nf-deploy.sh` (the only verb that names it is `up`, which runs `rangers_up`:
`up -d --wait --no-deps geldar-mcp` and the five Bodies; Compose recreates a container only if its config changed). Run it with the
same `NF_RANGERS=on`, `NF_HUMAN`, `NF_TELEMETRY` and `NF_EXTRA_MODS` as N4, and check `plan` first with `DEPLOY_DRY_RUN=1`.
Rollback: set the variable back and repeat `up`.

## N4. Bring the rangers up

Needs the N3c values in this shell first. The tree must be at or after the #991 and #992 merge (N3b).

```sh
export NF_MCP_TRUSTED_PROXIES=<geldar-nf gateway>
NF_RANGERS=on NF_HUMAN=<same as the live run> NF_TELEMETRY=<same as the live run> NF_EXTRA_MODS=<same as the live run> DEPLOY_DRY_RUN=1 deploy/nf-deploy.sh plan
```

Expected for the export: no output. `NF_MCP_TRUSTED_PROXIES` is the N3c value, read from the `geldar-nf_nf` gateway, never typed in.

Expected: the plan lists the rangers step, which reads exactly:

```text
rangers (NF_RANGERS=on, after the steps above): up -d --wait --no-deps geldar-mcp and the five ranger Bodies (ranger-yellow ranger-green ranger-blue ranger-red ranger-pink); geldar-mcp publishes 127.0.0.1:46788, the Bodies publish nothing
```

and no recreate of nats, neoforge, velocity, eventsink or postgres. The `46788` is `RANGERS_PORT` in `deploy/nf-rangers-lib.sh`.

```sh
NF_RANGERS=on NF_HUMAN=<same as the live run> NF_TELEMETRY=<same as the live run> NF_EXTRA_MODS=<same as the live run> deploy/nf-deploy.sh up
```

Expected: `geldar-mcp` healthy, `127.0.0.1:46788` listening (`ss -ltn | grep 46788`), and the five ranger containers `Up`.
`docker logs <ranger container>` shows one JSON line per event with a `life_id`. The six base services keep their original uptime.

Expected after the first MCP request: `docker logs --tail 20 <geldar-mcp container> 2>&1` shows the first logged caller address,
and it equals `NF_MCP_TRUSTED_PROXIES` (the `geldar-nf` gateway exported above). If it differs, follow the N3c recheck; do not
change the variable without reading the log line.

**Join check on NeoForge 26.1.2 (sovereign Body).** Run it before any Mind starts. It is the check that a sovereign Body joins the
NeoForge 26.1.2 shard; the P0 probe is the evidence for it (`docs/analysis/neoforge/p0-findings.md`).

1. With `presence.start: always` each Body joins through velocity at start. Run:
   ```sh
   docker logs <nf velocity container> 2>&1 | grep 'Admitted'
   ```
   Expected: five agent names listed, one per ranger.
2. Check each ranger's own log for a join error:
   ```sh
   docker logs <ranger container> 2>&1 | grep -i -E 'error|exception|join' | tail -n 20
   ```
   Expected: no error lines. Repeat for the five rangers, one command each.
3. Check the door and the Bodies are connected (read only). `sovereign_call` is not a Body call. geldar-mcp publishes it as an
   audit event on `geldar.<shard>.sovereign_call`, one per MCP tool call (`threshold/mcp/src/record/sovereign-call.ts`). Nothing
   publishes one before a Mind calls a tool, so do not wait for one:
   ```sh
   docker logs --tail 20 geldar-nf-geldar-mcp-1 2>&1
   docker logs --tail 20 <ranger container> 2>&1
   ```
   Expected: the geldar-mcp tail shows no NATS or Postgres error (the container name `geldar-nf-geldar-mcp-1` is UNVERIFIED until it
   runs; use the name from `docker ps`). The ranger tail shows JSON lines with a `life_id`.

   The MCP-to-Body path is NATS request/reply on `geldar.nf.body.<life>.{snapshot,plan,book,image,view,plan_check,survey}`, served
   by `golem/src/mind-link/server.ts` in players-host. UNVERIFIED that players-host wires it in. Confirm it by a Body answer: a
   read-only `snapshot` request for one life, from the `mcp` user (the client check in N1 step 12), must get a reply. No reply
   within the timeout means STOP and tell geldar-69.

   **Ordering, UNVERIFIED consequence.** `rangers_up` has no `depends_on` between geldar-mcp, which creates `geldar-presence`, and
   the five Bodies, which watch it. A Body may retry until the bucket exists. Check the ranger log for retries, and the bucket
   (N1b), before you call the join check failed.

**If any join check fails, tell geldar-69 before anything else, and do not start a Mind.**

**Rollback.** `NF_RANGERS=on deploy/nf-deploy.sh rangers-down` stops and removes the six rangers-lane containers only. The base
services are not touched.

## N5. Registration (through rangers-admin)

Run each command as a one-shot:

```sh
NF_TOKENS_DIR=/etc/geldar/tokens-nf NF_HUMAN=<same as the live run> NF_TELEMETRY=<same as the live run> NF_EXTRA_MODS=<same as the live run> docker compose -p geldar-nf -f compose/nf-live.yml -f compose/nf-live-rangers.yml --profile admin run --rm --no-deps rangers-admin owner-add <owner id> --cap 5
NF_TOKENS_DIR=/etc/geldar/tokens-nf NF_HUMAN=<same as the live run> NF_TELEMETRY=<same as the live run> NF_EXTRA_MODS=<same as the live run> docker compose -p geldar-nf -f compose/nf-live.yml -f compose/nf-live-rangers.yml --profile admin run --rm --no-deps rangers-admin roster add <name> --owner <owner id>
NF_TOKENS_DIR=/etc/geldar/tokens-nf NF_HUMAN=<same as the live run> NF_TELEMETRY=<same as the live run> NF_EXTRA_MODS=<same as the live run> docker compose -p geldar-nf -f compose/nf-live.yml -f compose/nf-live-rangers.yml --profile admin run --rm --no-deps rangers-admin player-add <player-id> --owner <owner id> --life <life id> --name <Name> --harness <harness>
NF_TOKENS_DIR=/etc/geldar/tokens-nf NF_HUMAN=<same as the live run> NF_TELEMETRY=<same as the live run> NF_EXTRA_MODS=<same as the live run> docker compose -p geldar-nf -f compose/nf-live.yml -f compose/nf-live-rangers.yml --profile admin run --rm --no-deps rangers-admin players-status
```

Repeat `roster add` and `player-add` for each of the five rangers. `<owner id>` and `<harness>` are owner inputs; the harness
value is UNVERIFIED. Expected: `players-status` lists five players and prints no token value.

### What each N5 input needs (the coordinator asks the owner)

| Input | Value | Source | Read-only check |
|---|---|---|---|
| owner id | the owner's id; `owner-add <owner id> --cap 5` creates it | the owner | an existing id, if the owner already has one: `docker exec <nf postgres container> psql -U geldar -d geldar_nf -Atc "select tablename from pg_tables where tablename like 'owner%'"`, then select from that table (its name is UNVERIFIED) |
| harness | `copilot` (`--harness`) | the owner's brief | UNVERIFIED that `copilot` is an accepted value; read the `player-add` parser in `tools/admin` before the run |
| life ids | `ag_turboyelo_01`, `ag_turbogreen_01`, `ag_turboblue_01`, `ag_turbored_01`, `ag_turbopink_01` | `shards/nf-mind.yaml` | `grep -n 'ag_turbo' shards/nf-mind.yaml` |
| kit player ids | `ag-turboyelo-01`, `ag-turbogreen-01`, `ag-turboblue-01`, `ag-turbored-01`, `ag-turbopink-01` | `sovereign.players` in `shards/nf-mind.yaml` | `grep -n 'ag-turbo' shards/nf-mind.yaml` |
| skin model per ranger | `classic` or `slim` (`skin set --model`) | the owner (gate G3) | see below |

**Skin model.** Default `classic`; the five PNGs are 64x64 RGBA classic-format files unless the owner says slim. To tell them
apart: a classic arm is four pixels wide, a slim (Alex) arm is three, and the fourth column of each arm block is transparent on a
slim skin. Read the alpha of the arm columns in the PNG with any image tool; no repo tool reads it (UNVERIFIED). The owner confirms
each skin's model before the upload; do not guess it from the file name.

**Rollback.** `token-revoke` for each player, then retire per [retire-an-agent.md](retire-an-agent.md). No world effect.

## N6. Skins

Run the "Skins step" below. N6 needs the owner's go recorded for the five MineSkin uploads (gate G1, met by the owner on 2026-11-28),
and gate G3 (classic or slim for each skin).

## N7. Show them

Reconnect each Body, one at a time, so the checkpoint is kept (main handles SIGTERM):

```sh
docker restart <ranger container>
docker logs <nf velocity container> 2>&1 | grep 'skin:'
```

Expected from the grep, after all five restarts: `skin: applied for <life id> (variant classic|slim)` five times and
`skin: bucket geldar-skins synced, 5 keys cached, 0 rejected`. A `skin: lookup skipped` line means the name is not in the registry;
report it. Then the owner joins with the human client and looks.

**Rollback.** A restart reverts to the default look. Skin records can be removed by the same NATS user (`nats kv del`).

## N8. Whole-lane rollback

```sh
NF_RANGERS=on deploy/nf-deploy.sh rangers-down
```

Then remove `NF_RANGERS` from the environment. The four new secret files and the two conf users may stay. What stays behind:
Postgres rows (owners, players, roster), the skins bucket keys, the registry keys (they expire by TTL), and the images.

## Skins step (desktop, with a tunnel)

Rules from the code: `skin set <player id> <png>` takes the **player id** (for example `ag-turbogreen-01`), looks it up in the shard file
`sovereign.players` (`tools/players-cli/src/cli.ts`), and writes the key `life_id` into `geldar-skins`. The PNG must be 8-bit RGB or
RGBA, 64x64 or 64x32, with only IHDR, IDAT and IEND chunks, at most 24 KiB ([skins.md](skins.md)). A PNG with extra chunks is refused,
so run `--check-only` first. Visibility stays `unlisted` (decision 0250): do not pass `--visibility`.

1. Approval. The owner approved the five MineSkin uploads on 2026-11-28 (unlisted, vault key). Decision 0140 covered six only.
   Gate G3 (classic or slim per skin) is the owner's; default classic.
2. The key, straight from the vault into the git-ignored file, with no echo and no variable:
   ```powershell
   az keyvault secret show --vault-name <key vault> --name <mineskin secret name> --query value -o tsv > compose/secrets/mineskin.txt
   ```
   Restrict the file to your own user. Check it is non-empty with `(Get-Item compose/secrets/mineskin.txt).Length -gt 0`.
3. Point the CLI at the shard file: `$env:GELDAR_SHARD_FILE = '<checkout>/shards/nf-mind.yaml'` (needs P3 merged).
4. Check only, one per life. Expected: `ok: 64x64 skin for <player id> (life <life id>); not uploaded`.
   ```powershell
   ./geldar.ps1 pnpm --filter @geldar/players-cli exec node src/cli.ts skin set ag-turbogreen-01 <Downloads>/<png file> --check-only
   ```
   The five files are `2013_11_21_skin_<id>.png` in the Downloads folder: green `ag-turbogreen-01`, yellow `ag-turboyelo-01`
   (life `ag_turboyelo_01`, 15 characters), blue, red and pink. Use the player id listed in the shard file for each.
5. Tunnel. Read the NATS container's bridge address (read only, on the node):
   ```sh
   docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' <nf nats container>
   ```
   Then, in a second terminal, `ssh -N -L 14222:<nats container address>:4222 <node user>@<node host>`. The port 46222 is not
   published, so the tunnel goes to the container address. In the first terminal set `GELDAR_NATS_URL=nats://127.0.0.1:14222`,
   `GELDAR_NATS_USER=ranger` and the password-file variable the CLI reads (its name is UNVERIFIED here: read `connectNats` in
   `contract/` before this step). The file holds the `ranger` password with `$KV.geldar-skins.>` publish (N1). Never put the password on
   a command line.
6. Upload, one at a time, classic unless G3 says slim:
   ```powershell
   ./geldar.ps1 pnpm --filter @geldar/players-cli exec node src/cli.ts skin set ag-turbogreen-01 <Downloads>/<png file> --model classic
   ```
   Expected: `stored the classic skin for ag-turbogreen-01 (life ag_turbogreen_01) in geldar-skins`. MineSkin rate limits apply
   ([skins.md](skins.md)): wait between uploads if refused. All five are 64x64.
7. Verify: `skin show <player id>` prints the variant, the texture host `textures.minecraft.net` and a signature length. Close the
   tunnel. Delete `compose/secrets/mineskin.txt` with `Remove-Item`, clear the `GELDAR_*` variables, and check `git status` is clean.
8. Reconnect and look: N7.

**Fallback without a tunnel** ([skins.md](skins.md), "Sign a skin"): `skin set ... --no-store --export-json <path outside the repo>`,
copy the JSON to the node, and import it in the node's admin container with `skin-import`. That needs the overlay's admin service to
mount a 0700 directory read-only at `/run/skins`.

## Held: packet 4 (hand ids and tokens to scriptorium)

**HELD. Do not run.** Packet 4 gives the five life ids and player ids, the MCP URL, and five bearer tokens to scriptorium. It waits on
two things: kit 0.3.0, and the Mind-host CPU measurement. The MCP URL is loopback (`127.0.0.1:46788`, path `/p/<player id>`); the
public route and the Host allow-list for nf are not set up. Tokens are minted by `token-mint` into a 0700 directory and delivered
through the owner's channel only, never into the repo or a log. Before that hand-off, geldar-69 flips `presence.start` to `on_demand`
if the owner chose `always`.

Nothing in this runbook starts a Mind. Stop before packet 4 and tell geldar-69.
