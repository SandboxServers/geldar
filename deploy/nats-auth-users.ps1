# NATS user table and scratch subject shard for ./geldar.ps1 shard nats-auth. geldar.ps1 dot-sources this file
# (it is at its line cap on its own). Get-SubjectShard and Get-NatsUsers are moved here unchanged.

# --subject-shard <name> names the scratch shard whose subjects the phase0 scratch table uses. The item-2 harness runs its body
# under a scratch shard name (golem/src/bench/sheet/guard.ts), so the scratch NATS grants need that prefix. Only the subject
# prefix changes: the compose file, the seed user and the passwords are phase0's. Refused, before anything is written, unless
# it is phase0 with --scratch (not --local), given once, followed by a name matching ^scratch-[a-z0-9-]+$. Without the flag it
# returns the shard itself, so the output is unchanged.
function Get-SubjectShard([string] $Shard, [string[]] $Flags) {
  if ($Flags -notcontains '--subject-shard') { return $Shard }
  $at = [array]::IndexOf($Flags, '--subject-shard')
  $name = if ($at + 1 -lt $Flags.Count) { $Flags[$at + 1] } else { '' }
  if ($Shard -ne 'phase0' -or -not ($Flags -contains '--scratch') -or ($Flags -contains '--local')) {
    throw "shard nats-auth ${Shard}: --subject-shard is valid only for phase0 with --scratch (not with --local). Nothing was written."
  }
  if (@($Flags | Where-Object { $_ -eq '--subject-shard' }).Count -ne 1) {
    throw 'shard nats-auth phase0: --subject-shard is given more than once; pass it once. Nothing was written.'
  }
  if ($name -cnotmatch '^scratch-[a-z0-9-]+$') {
    throw 'shard nats-auth phase0: --subject-shard needs a scratch shard name matching ^scratch-[a-z0-9-]+$ (the value is missing or does not match). Nothing was written.'
  }
  return $name
}

# The per-user allow lists of decision 0087, the table the live test proves (threshold/mcp/test/nats-auth.it.test.ts).
# Every subject starts with the shard, or is a KV bucket, a JetStream API subject or an inbox. No role is scoped to one
# life: a life is not known when the file is written, so the application checks its own life's subjects.
function Get-NatsUsers([string] $Shard, [string] $SubjectShard = '') {
  # The subject prefix. A scratch run may name another scratch shard (Get-SubjectShard); the table's identity stays $Shard.
  $s = if ($SubjectShard) { $SubjectShard } else { $Shard }
  $js = @('$JS.API.>', '$JS.ACK.>', '_INBOX.>')
  $kv = { param($b) "`$KV.$b.>" }
  $mindTypes = @('wake', 'intent', 'action', 'plan_result', 'reflex_fired', 'speech', 'damage', 'death', 'sleep')
  $table = [ordered]@{
    body = @{ Pub = @("geldar.$s.>") + $js + @((& $kv 'geldar-life-registry'), (& $kv 'geldar-checkpoints'), (& $kv 'geldar-body-generation'), (& $kv 'geldar-skins'), (& $kv 'geldar-plans'), (& $kv 'geldar-seen'));
      # Kino (decision 0075, review fix A): the body never publishes, and so never forges, the Kino feed or control subjects.
      # Control (C7-03b1): the body never publishes a ctl.body request, so it cannot start or stop a body for an owner.
      # State (0280): the body never publishes a level push, so it cannot forge a domain level. It still requests the
      # proficiency subject (state.<life>.proficiency), which this deny does not match.
      # Hearing (decision 0199, MH-CH): only the plugin publishes a hearing notice, so the body cannot forge one.
      # Provenance (AN-28c): the body hears provenance and cannot forge it (the plugin is the only publisher).
      # Sheet life (GX-NATS): the body cannot publish the life subtree; eventsink is its only publisher.
      PubDeny = @("geldar.$s.kino.>", "geldar.$s.blockowner.changed", "geldar.$s.ctl.body.>", "geldar.$s.helper.body.>", "geldar.$s.state.*.level", "geldar.$s.body.*.hearing", "geldar.$s.provenance.>", "geldar.$s.life.>");
      # Block ownership (decision 0165): the body queries geldar.<s>.blockowner.query (inside its geldar.<s>.> allow) and
      # hears blockowner.changed; it is denied publishing changed, so it cannot forge an owner.
      # State (AN-12b): the body hears only the level pushes (state.<life>.level); its request is in its Pub, and replies come on _INBOX.>.
      Sub = @("geldar.$s.body.>", "geldar.$s.blockowner.changed", "geldar.$s.state.*.level", "geldar.$s.provenance.>", '_INBOX.>') }
    # Hearing (decision 0199, MH-CH): the mind's body.> allow would cover the hearing subject, so it is denied by name.
    mind = @{ Pub = @($mindTypes | ForEach-Object { "geldar.$s.$_" }) + $js + @("geldar.$s.body.>");
      PubDeny = @("geldar.$s.body.*.hearing");
      Sub = @('_INBOX.>') }
    # State (0280, AN-02b, AN-12b): the eventsink publishes the level push (state.<life>.level) and subscribes to the
    # request (state.<life>.proficiency, queue group state-service) on the state subtree, and replies on the inbox.
    # Sheet life (GX-NATS): the eventsink publishes the sheet subject of each life (geldar.<s>.life.<id>.sheet); no other role may.
    eventsink = @{ Pub = @("geldar.$s.dlq", "geldar.$s.state.>", "geldar.$s.life.*.sheet") + $js; Sub = @("geldar.$s.state.*.proficiency", '_INBOX.>') }
    # Hearing (decision 0199, MH-CH): mcp's body.> allow would cover the hearing subject, so it is denied by name.
    mcp = @{ Pub = @("geldar.$s.sovereign_call", "geldar.$s.body.>", (& $kv 'geldar-presence')) + $js; PubDeny = @("geldar.$s.body.*.hearing"); Sub = @('_INBOX.>') }
    # Read-only (0137 item 3, 0087 correction): a KV watch and get on two buckets; no $KV publish, no $JS.API.>.
    velocity = @{ Pub = @(foreach ($b in 'geldar-life-registry', 'geldar-skins') { "`$JS.API.STREAM.INFO.KV_$b"; "`$JS.API.CONSUMER.CREATE.KV_$b"; "`$JS.API.CONSUMER.CREATE.KV_$b.>"; "`$JS.API.CONSUMER.INFO.KV_$b.>"; "`$JS.API.CONSUMER.DELETE.KV_$b.>" }) + @('$JS.FC.>', '_INBOX.>'); Sub = @('_INBOX.>') }
    # Kino: the plugin publishes the feed and reads the control subject, and cannot publish control (so it cannot forge a start).
    # Maintenance (CD-1c): the plugin reads the notice subject and says the line; the deploy's publish is CD-1d.
    # Block ownership (decision 0165): the plugin answers blockowner.query (replies go to the inbox) and publishes blockowner.changed;
    # it is denied publishing the query itself.
    # State (0280): paper is denied the level push too; the eventsink is the only publisher of it.
    # Sheet life (GX-NATS): paper is denied the life subtree too; the eventsink is the only publisher of it.
    paper = @{ Pub = @("geldar.$s.>") + $js; PubDeny = @("geldar.$s.kino.control", "geldar.$s.blockowner.query", "geldar.$s.ctl.body.>", "geldar.$s.helper.body.>", "geldar.$s.state.*.level", "geldar.$s.life.>"); Sub = @("geldar.$s.kino.control", "geldar.$s.maintenance", "geldar.$s.blockowner.query", '_INBOX.>') }
    # Kino: Glass reads the feed and publishes control, and nothing else. Created with the others; mounted only by compose/colo-kino.yml.
    kino = @{ Pub = @("geldar.$s.kino.control"); Sub = @("geldar.$s.kino.*.feed", '_INBOX.>') }
    # Deploy (CD-1d): colo-notice.sh publishes the maintenance notice as this user and nothing else (no JetStream API, no Kino).
    deploy = @{ Pub = @("geldar.$s.maintenance"); Sub = @('_INBOX.>') }
    # Body control (C7-03b1, decision 0152 item 3): the supervisor answers geldar.<s>.ctl.body.> and replies to inboxes;
    # it has no JetStream and no wider subject. The register service requests those ops and needs its inbox for replies.
    # Body helper (C7-03c1): the supervisor requests the four verbs on their exact subjects; the helper hears them and replies to inboxes.
    supervisor = @{ Pub = @('_INBOX.>') + @(@('start', 'stop', 'status', 'logtail') | ForEach-Object { "geldar.$s.helper.body.$_" }); Sub = @("geldar.$s.ctl.body.>", '_INBOX.>') }
    register = @{ Pub = @("geldar.$s.ctl.body.>"); Sub = @('_INBOX.>') }
    helper = @{ Pub = @('_INBOX.>'); Sub = @(@('start', 'stop', 'status', 'logtail') | ForEach-Object { "geldar.$s.helper.body.$_" }) }
  }
  # Scratch only (identity-seed of compose/opt-in/scratch.yml): creates the two identity KV buckets before velocity starts, and
  # nothing else. Only the phase0 table (the shard scratch runs) has it, so the colo table and its generated file are unchanged.
  # The bucket names are the ones golem creates (REGISTRY_BUCKET, SKINS_BUCKET); the JetStream API subjects are the create,
  # info and update of each KV stream. Untested against a live server.
  if ($Shard -eq 'phase0') {
    $seedBuckets = 'geldar-life-registry', 'geldar-skins'
    $table['seed'] = @{ Pub = @('$JS.API.INFO') + @(foreach ($b in $seedBuckets) { "`$JS.API.STREAM.CREATE.KV_$b"; "`$JS.API.STREAM.INFO.KV_$b"; "`$JS.API.STREAM.UPDATE.KV_$b" }) + @('_INBOX.>'); Sub = @('_INBOX.>') }
  }
  return $table
}
