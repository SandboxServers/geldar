import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const CI = fileURLToPath(new URL('../../../.github/workflows/ci.yml', import.meta.url));

type Job = { needs?: string[]; if?: string; steps?: unknown[] };
const jobs = (parse(readFileSync(CI, 'utf8')) as { jobs: Record<string, Job> }).jobs;

// `ci gate` is the one required check: a job it does not need guards nothing, and a job with a job-level `if`
// can be skipped, which the gate counts as a failure.
describe('ci gate wiring', () => {
  it('needs every other job', () => {
    const others = Object.keys(jobs)
      .filter((name) => name !== 'gate')
      .sort();
    expect([...(jobs.gate?.needs ?? [])].sort()).toEqual(others);
  });

  it('includes the neoforge lane', () => {
    expect(jobs.gate?.needs).toContain('neoforge');
  });

  it('neoforge lane prints a test summary and uploads reports only on failure, for 7 days', () => {
    const steps = (jobs.neoforge?.steps ?? []) as Array<{
      name?: string;
      if?: string;
      uses?: string;
      with?: { 'retention-days'?: number };
    }>;
    const summary = steps.find((s) => s.name?.startsWith('test summary'));
    const upload = steps.find((s) => s.uses?.startsWith('actions/upload-artifact@'));
    expect(summary?.if).toBe('always()');
    expect(upload?.if).toBe('failure()');
    expect(upload?.uses).toMatch(/@[0-9a-f]{40}$/);
    expect(upload?.with?.['retention-days']).toBe(7);
  });

  // A skipped job fails the gate unless the change is docs only or a merge-queue run already verified the SHA, so the
  // only job-level conditions allowed on a needed job are those two skips, and only on a job that needs `changes`.
  const DOCS_SKIP = "needs.changes.outputs.docs_only != 'true'";
  const VERIFIED_SKIP = "needs.changes.outputs.already_verified != 'true'";
  it('conditions a needed job only on the docs-only and already-verified skips', () => {
    for (const name of jobs.gate?.needs ?? []) {
      const job = jobs[name];
      if (job?.if === undefined) continue;
      const expected = name === 'typescript' ? VERIFIED_SKIP : `${DOCS_SKIP} && ${VERIFIED_SKIP}`;
      expect(job.if, name).toBe(expected);
      expect(([] as string[]).concat(job.needs ?? []), name).toContain('changes');
    }
  });

  it('never skips changes; typescript (tests read docs/) skips only when a merge-queue run verified the SHA', () => {
    expect(jobs.changes?.if).toBeUndefined();
    expect(jobs.typescript?.if).toBe(VERIFIED_SKIP);
  });
});

type Step = { id?: string; name?: string; if?: string; run?: string; env?: Record<string, string> };
const changesJob = jobs.changes as Job & { permissions?: Record<string, string> };
const changesSteps = (changesJob.steps ?? []) as Step[];
const verifiedStep = changesSteps.find((s) => s.id === 'verified');
const gateSteps = (jobs.gate?.steps ?? []) as Step[];
const gateRun = gateSteps.find((s) => s.name?.startsWith('every job passed'));

// A push to main may skip its heavy jobs only when a merge-queue run of this workflow already passed on the same SHA.
// Every other case (direct push, error, unexpected reply) must leave already_verified empty or false, and the gate
// must fail on any failed job in that case.
describe('push to main skips only after a passed merge-queue run', () => {
  it('the changes job holds actions: read for the lookup, and nothing wider', () => {
    expect(changesJob.permissions).toEqual({ contents: 'read', actions: 'read' });
  });

  it('the lookup runs only on a push to main, and fails safe to already_verified=false', () => {
    expect(verifiedStep?.if).toBe("github.event_name == 'push' && github.ref == 'refs/heads/main'");
    expect(verifiedStep?.run).toContain('verified=false');
    expect(verifiedStep?.run).toContain('echo "already_verified=$verified"');
    expect(verifiedStep?.run).toContain('[1-9][0-9]*');
    expect(verifiedStep?.run).toContain('select(.head_sha == ');
    expect(verifiedStep?.run).toContain('.event == \\"merge_group\\"');
  });

  it('the gate reads the verified output and the run id from the changes job', () => {
    expect(gateRun?.env?.VERIFIED).toContain('needs.changes.outputs.already_verified');
    expect(gateRun?.env?.VERIFIED_RUN).toContain('needs.changes.outputs.verified_run');
  });

  it('the gate passes a verified push only with a skipped line naming the run, and fails any failed job', () => {
    expect(gateRun?.run).toContain(
      'echo "skipped: the merge-queue run for this SHA passed (run $VERIFIED_RUN)"',
    );
    expect(gateRun?.run).toContain('if [ "$r" != success ] && [ "$r" != skipped ]; then');
    expect(gateRun?.run).toContain('if [ "$TYPESCRIPT" != success ]; then');
  });
});

// A wrapper stored as 100644 fails on Linux with "Permission denied" before Gradle starts (the neoforge-ledger lane did).
describe('gradle wrappers', () => {
  it('every tracked gradlew is executable in the git index (mode 100755)', () => {
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const listing = execFileSync('git', ['ls-files', '-s', '--', '*gradlew'], {
      cwd: root,
      encoding: 'utf8',
    });
    const wrappers = listing.split('\n').filter((l) => /\sgradlew$|\/gradlew$/.test(l));
    expect(wrappers.length).toBeGreaterThan(0);
    expect(wrappers.filter((l) => !l.startsWith('100755 '))).toEqual([]);
  });
});
