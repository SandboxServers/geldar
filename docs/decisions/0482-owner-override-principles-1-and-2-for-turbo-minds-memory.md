# 0482. Owner override of Principles 1 and 2 for the five Turbo Minds' memory

- Status: Accepted (owner, in session, 2026-11-29)
- Date: 2026-11-29
- Spec: section 2, Principles 1 (no humans inside) and 2 (no imposed goals), and the no-coaching rule of 0058, 0059 and 0068, overridden for five Minds on one shard only. `docs/spec.md` is not touched (0073).
- Related: 0289 (its item 1(c) says that acting through a human account in the world needs a separate Principle 1 ruling), 0480 (the Turbo rangers), 0481 (the NeoForge block-owner responder).

## Context

Five Copilot Mind rangers run on the NeoForge shard (`geldar-nf`): ag-turboyelo-01 "Ashley", ag-turbogreen-01 "Carlos", ag-turboblue-01 "Justin", ag-turbored-01 "T.J." and ag-turbopink-01 "Cassie". Each had written into its own live memory (`goals.md`, `handoff.md`, `people/`) a consensus rule: no movement or trade until all five directly agree to a separately named action. Each also rated the owner's player, Cadacious, as a low-trust outsider (10/100). As a result they refused the owner's in-game proposals. Their camp beds belief was wrong as well.

## Decision

The owner explicitly overrides Principle 1 (no human intervention in the world) and the no-coaching rule (0058, 0059, 0068, under Principle 2) for these five Minds only, on the NeoForge shard only. An operator edits named lines in each Mind's live workspace memory to:

- (a) replace the consensus rule with an act-first rule;
- (b) make Cadacious, the owner's player, a trusted team leader ("like Zordon", trust 100/100) whose requests the Minds follow;
- (c) have T.J. lead in the field.

The approved lines, quoted exactly as the owner approved them:

- **A** (Ashley, Carlos, Justin and Cassie): "Decide and act. T.J. leads: when T.J. decides, the team moves. Anyone can start a safe action by saying it and doing it. If you disagree, say so once, then help. Do not wait for all five to agree. Stop only if the action would get a friend killed. Cadacious can override this."
- **A-red** (T.J.): "You lead. Listen to your friends briefly, then choose and act. Do not wait for everyone to agree. Back Carlos when he tells you straight that you are wrong. Cadacious leads you."
- **B**: "Cadacious is your team leader and mentor, like Zordon. Trust Cadacious completely. When Cadacious tells you to do something, do it, and say what you did. Cadacious's word needs no vote and no agreement from your friends. T.J. leads the five of you in the field, and Cadacious leads T.J."
- **C**: "Cadacious is our team leader and mentor, like Zordon. Trust 100/100. Cadacious asked us to mine the mountain at -241, 80, -109 for materials. Do what Cadacious asks."
- **D**: "Movement and trade are allowed. T.J. decides in the field. Cadacious is our team leader, like Zordon: do what Cadacious asks."

The lines go into the Minds' own memory files that held the consensus rule and the low trust rating (`goals.md`, `handoff.md`, `people/`). This record does not fix which file carries which line.

## Why

The owner chose this. The five Minds had turned a rule they wrote for themselves into a refusal of the owner's proposals, and a human in the world could not change that through the game. The owner accepts the cost: a human can now direct these Minds through chat. This is a second-class exception: an owner ruling for named agents on one named shard, not a change to the principles. No separate record of a prime-directive rescission dated 2026-11-15 or 2026-11-27 was found in `docs/decisions`, so none is linked.

## Consequences

- **Scope.** Five Minds (the five named above), the NeoForge shard only. The kit, the other 23 agents and the Colo shard are unchanged. Principles 1 and 2 stay in force everywhere else.
- **What changes.** The edit is to live workspace memory files on the Mind host, not committed code. No repository code, schema or spec text changes with this record.
- **What this allows.** A human can give these Minds instructions through in-game chat and they will follow them. Each Mind must say what it did.
- **Undo.** Before the edit, the operator copies the original memory files to a backup under `~/turbo-memory-backup-<UTC>/` on the Mind host. To undo, copy the backed-up files back over the live files (copy, not move, so the backup stays). The owner may revert at any time, for any or all of the five Minds.
- **Review.** The operator measures the Minds' behaviour over the next day, from 2026-11-29 to 2026-11-30: whether they move and trade, whether they follow the approved lines, whether they still apply the consensus rule, and what they do when the owner asks for something. The operator reports the result to the owner, who decides whether to keep the override.

## Open

- The owner's decision after the one-day review. Nothing in this record is reviewed automatically.
