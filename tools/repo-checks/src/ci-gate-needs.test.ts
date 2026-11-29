import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const CI = fileURLToPath(new URL('../../../.github/workflows/ci.yml', import.meta.url));

type Step = {
  id?: string;
  name?: string;
  if?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: { 'retention-days'?: number };
};
type Job = {
  needs?: string | string[];
  if?: string;
  permissions?: Record<string, string>;
  outputs?: Record<string, string>;
  'timeout-minutes'?: number;
  steps?: Step[];
};
const jobs = (parse(readFileSync(CI, 'utf8')) as { jobs: Record<string, Job> }).jobs;
const needsOf = (job: Job | undefined): string[] => ([] as string[]).concat(job?.needs ?? []);
const stepsOf = (job: Job | undefined): Step[] => job?.steps ?? [];
const verifiedStep = stepsOf(jobs.verify).find((s) => s.id === 'verified');
const gateStep = stepsOf(jobs.gate).find((s) => s.name?.startsWith('every job passed'));
const gateRun = gateStep?.run ?? '';
const lookupRun = verifiedStep?.run ?? '';

// `ci gate` is the one required check: a job it does not need guards nothing, and a job with a job-level `if`
// can be skipped, which the gate counts as a failure.
describe('ci gate wiring', () => {
  it('needs every other job', () => {
    const others = Object.keys(jobs)
      .filter((name) => name !== 'gate')
      .sort();
    expect([...needsOf(jobs.gate)].sort()).toEqual(others);
  });

  it('includes the neoforge lane', () => {
    expect(needsOf(jobs.gate)).toContain('neoforge');
  });

  it('neoforge lane prints a test summary and uploads reports only on failure, for 7 days', () => {
    const steps = stepsOf(jobs.neoforge);
    const summary = steps.find((s) => s.name?.startsWith('test summary'));
    const upload = steps.find((s) => s.uses?.startsWith('actions/upload-artifact@'));
    expect(summary?.if).toBe('always()');
    expect(upload?.if).toBe('failure()');
    expect(upload?.uses).toMatch(/@[0-9a-f]{40}$/);
    expect(upload?.with?.['retention-days']).toBe(7);
  });

  // A skipped job fails the gate unless the change is docs only or a merge-queue run already verified the SHA, so the
  // only job-level conditions allowed on a needed job are those two skips. typescript needs only `verify`; the heavy
  // jobs need `changes` (for docs_only) and `verify`.
  const DOCS_SKIP = "needs.changes.outputs.docs_only != 'true'";
  const VERIFIED_SKIP = "needs.verify.outputs.already_verified != 'true'";
  it('conditions a needed job only on the docs-only and already-verified skips, with the reviewed needs', () => {
    for (const name of needsOf(jobs.gate)) {
      const job = jobs[name];
      if (job?.if === undefined) continue;
      const expected = name === 'typescript' ? VERIFIED_SKIP : `${DOCS_SKIP} && ${VERIFIED_SKIP}`;
      expect(job.if, name).toBe(expected);
      expect(needsOf(job), name).toEqual(
        name === 'typescript' ? ['verify'] : ['changes', 'verify'],
      );
    }
  });

  it('never skips changes, and typescript skips only when a merge-queue run verified the SHA', () => {
    expect(jobs.changes?.if).toBeUndefined();
    expect(jobs.typescript?.if).toBe(VERIFIED_SKIP);
  });

  it('verify holds actions: read and nothing else, has no checkout, and is capped at 2 minutes', () => {
    expect(jobs.verify?.permissions).toEqual({ actions: 'read' });
    expect(jobs.verify?.['timeout-minutes']).toBe(2);
    expect(stepsOf(jobs.verify).some((s) => s.uses !== undefined)).toBe(false);
    expect(verifiedStep?.if).toBe("github.event_name == 'push' && github.ref == 'refs/heads/main'");
  });

  it('changes holds no lookup and no actions scope', () => {
    expect(jobs.changes?.permissions).toEqual({ contents: 'read' });
    expect(Object.keys(jobs.changes?.outputs ?? {})).toEqual(['docs_only']);
    expect(stepsOf(jobs.changes).some((s) => s.id === 'verified')).toBe(false);
  });

  it('the gate reads the verified outputs from verify and lists verify in needs', () => {
    expect(needsOf(jobs.gate)).toContain('verify');
    expect(gateStep?.env?.VERIFIED).toBe(`\${{ needs.verify.outputs.already_verified }}`);
    expect(gateStep?.env?.VERIFIED_RUN).toBe(`\${{ needs.verify.outputs.verified_run }}`);
  });
});

// Executed checks: the gate and the lookup `run:` bodies from ci.yml run under bash. `bash` reads the body from
// stdin in a fresh temp directory (relative paths work under WSL and Git Bash). `gh` is a shell function that logs
// its argv to gh.log and answers from the test's canned reply; with FAKE_JSON set it honours the -f filters
// (event, status, head_sha) and then runs the script's own --jq program through jq, as gh does.
function probe(cmd: string): boolean {
  return spawnSync('bash', ['-c', cmd], { encoding: 'utf8' }).status === 0;
}
const HAS_BASH = probe('true');
const HAS_JQ = HAS_BASH && probe('jq --version');

const FAKE_GH = `
gh() {
  for a in "$@"; do printf '%s\\n' "$a" >> gh.log; done
  echo '--' >> gh.log
  if [ "$FAKE_RC" != 0 ]; then echo 'gh: HTTP 403' >&2; return "$FAKE_RC"; fi
  if [ -z "$FAKE_JSON" ]; then printf '%s' "$FAKE_OUT"; return 0; fi
  ev=; st=; sha=; prog=; prev=
  for a in "$@"; do
    case "$a" in
      event=*) ev="\${a#event=}" ;;
      status=*) st="\${a#status=}" ;;
      head_sha=*) sha="\${a#head_sha=}" ;;
    esac
    if [ "$prev" = --jq ]; then prog="$a"; fi
    prev="$a"
  done
  printf '%s' "$FAKE_JSON" \\
    | jq -c --arg ev "$ev" --arg st "$st" --arg sha "$sha" '.workflow_runs |= [.[] | select(($ev == "" or .event == $ev) and ($st == "" or .conclusion == $st) and ($sha == "" or .head_sha == $sha))]' \\
    | jq -r "$prog"
}
`;

// WSL does not inherit the Windows environment, so the step env is exported inside the script instead.
function exportLines(env: Record<string, string>): string {
  return `${Object.entries(env)
    .map(([k, v]) => `export ${k}='${v.replace(/'/g, "'\\''")}'`)
    .join('\n')}\n`;
}

type Ran = { status: number | null; text: string; files: Record<string, string> };
function runBody(body: string, env: Record<string, string>, files: string[]): Ran {
  const dir = mkdtempSync(join(tmpdir(), 'ci-gate-'));
  try {
    const r = spawnSync('bash', ['-s'], {
      cwd: dir,
      input: exportLines(env) + body,
      encoding: 'utf8',
    });
    const read = (f: string) =>
      existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8') : '';
    return {
      status: r.status,
      text: `${r.stdout}${r.stderr}`,
      files: Object.fromEntries(files.map((f) => [f, read(f)])),
    };
  } finally {
    // WSL can still hold the directory for a moment after bash exits; a leftover temp dir is harmless.
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // retried by the OS temp cleanup
    }
  }
}
const parseOutput = (text: string): Record<string, string> =>
  Object.fromEntries(
    text
      .split('\n')
      .filter((l) => l.includes('='))
      .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
  );

// Gate table. RESULTS is `join(needs.*.result)` over the gate's needs, in order: changes verify typescript plugin
// neoforge compose sql images integration.
const PR_OK = 'success success success success success success success success success';
const DOCS = 'success success success skipped skipped skipped skipped skipped skipped';
const VERIFIED_OK = 'success success skipped skipped skipped skipped skipped skipped skipped';
type GateCase = {
  name: string;
  results: string;
  changes?: string;
  docsOnly?: string;
  verified?: string;
  verifiedRun?: string;
  exit: number;
  says?: string;
};
const GATE_CASES: GateCase[] = [
  {
    name: 'pull request, code change, every job passed',
    results: PR_OK,
    docsOnly: 'false',
    verified: 'false',
    exit: 0,
  },
  {
    name: 'pull request, docs-only change, heavy jobs skipped',
    results: DOCS,
    docsOnly: 'true',
    verified: 'false',
    exit: 0,
  },
  {
    name: 'pull request, code change, a heavy job skipped',
    results: 'success success success skipped success success success success success',
    verified: 'false',
    exit: 1,
    says: 'a required job did not succeed (skipped)',
  },
  {
    name: 'docs-only change, typescript skipped',
    results: 'success success skipped skipped skipped skipped skipped skipped skipped',
    docsOnly: 'true',
    verified: 'false',
    exit: 1,
    says: 'typescript (skipped) must succeed',
  },
  {
    name: 'unverified push, typescript skipped',
    results: 'success success skipped skipped skipped skipped skipped skipped skipped',
    verified: 'false',
    exit: 1,
    says: 'typescript (skipped) must succeed',
  },
  {
    name: 'unverified push, typescript failed',
    results: 'success success failure success success success success success success',
    verified: 'false',
    exit: 1,
    says: 'typescript (failure) must succeed',
  },
  {
    name: 'unverified push, a heavy job cancelled',
    results: 'success success success success success success success success cancelled',
    verified: 'false',
    exit: 1,
  },
  {
    name: 'empty already_verified (no lookup output) is not a verified push',
    results: VERIFIED_OK,
    verified: '',
    exit: 1,
    says: 'typescript (skipped) must succeed',
  },
  {
    name: 'verified push, every job skipped or passed',
    results: VERIFIED_OK,
    verified: 'true',
    verifiedRun: '123',
    exit: 0,
    says: 'skipped: the merge-queue run for this SHA passed (run 123)',
  },
  {
    name: 'verified push, a heavy job failed',
    results: 'success success skipped failure skipped skipped skipped skipped skipped',
    verified: 'true',
    verifiedRun: '123',
    exit: 1,
    says: 'a job failed on a verified push (failure)',
  },
  {
    name: 'verified push, a heavy job cancelled',
    results: 'success success skipped skipped skipped skipped skipped skipped cancelled',
    verified: 'true',
    verifiedRun: '123',
    exit: 1,
  },
  {
    name: 'verified push, typescript failed',
    results: 'success success failure skipped skipped skipped skipped skipped skipped',
    verified: 'true',
    verifiedRun: '123',
    exit: 1,
  },
  {
    name: 'verified push, verify job failed (no outputs)',
    results: 'success failure skipped skipped skipped skipped skipped skipped skipped',
    verified: '',
    exit: 1,
  },
  {
    name: 'verified push, changes failed',
    results: 'failure success skipped skipped skipped skipped skipped skipped skipped',
    changes: 'failure',
    verified: 'true',
    verifiedRun: '123',
    exit: 1,
  },
  {
    name: 'verified push with an empty run id is an error',
    results: VERIFIED_OK,
    verified: 'true',
    verifiedRun: '',
    exit: 1,
    says: 'verified without a run id',
  },
  {
    name: 'verified is only the literal true (TRUE is not verified)',
    results: VERIFIED_OK,
    verified: 'TRUE',
    exit: 1,
  },
  {
    name: 'changes failed is an error even when RESULTS does not show it',
    results: PR_OK,
    changes: 'failure',
    verified: 'false',
    exit: 1,
    says: 'changes (failure) must succeed',
  },
];

describe('gate script, executed for every outcome', () => {
  it('the gate step is found in ci.yml', () => {
    expect(gateRun.length).toBeGreaterThan(0);
  });
  for (const c of GATE_CASES) {
    it.skipIf(!HAS_BASH)(c.name, () => {
      const r = runBody(
        gateRun,
        {
          RESULTS: c.results,
          CHANGES: c.changes ?? 'success',
          TYPESCRIPT: c.results.split(' ')[2] ?? '',
          DOCS_ONLY: c.docsOnly ?? 'false',
          VERIFIED: c.verified ?? '',
          VERIFIED_RUN: c.verifiedRun ?? '',
          GITHUB_STEP_SUMMARY: 'summary.md',
        },
        ['summary.md'],
      );
      expect(r.status, r.text).toBe(c.exit);
      if (c.says !== undefined) expect(r.text).toContain(c.says);
    });
  }
});

// Lookup: the verify job's step against canned replies from a fake gh. The shape of the run list is the real one:
// the API filters by event, status and head_sha (honoured by the fake), and the script's --jq program picks the id.
const SHA = '0123456789abcdef0123456789abcdef01234567';
const OTHER = 'fedcba9876543210fedcba9876543210fedcba98';
const RUNS = [
  { id: 900, event: 'merge_group', head_sha: SHA, conclusion: 'failure' },
  { id: 800, event: 'push', head_sha: SHA, conclusion: 'success' },
  { id: 700, event: 'merge_group', head_sha: OTHER, conclusion: 'success' },
  { id: 600, event: 'merge_group', head_sha: SHA, conclusion: 'success' },
];
const LOOKUP_BASE: Record<string, string> = {
  GH_TOKEN: 'test-token',
  REPO: 'SandboxServers/geldar',
  SHA,
  RUNNER_TEMP: '.',
  GITHUB_OUTPUT: 'out.txt',
  FAKE_RC: '0',
  FAKE_OUT: '',
  FAKE_JSON: '',
};
type LookupCase = {
  name: string;
  env: Record<string, string>;
  jq?: boolean;
  verified: boolean;
  run?: string;
};
const LOOKUP_CASES: LookupCase[] = [
  {
    name: 'a passed merge-queue run on this SHA is named (jq program over canned runs)',
    env: { FAKE_JSON: JSON.stringify({ workflow_runs: RUNS }) },
    jq: true,
    verified: true,
    run: '600',
  },
  {
    name: 'failed, wrong-event and wrong-SHA runs do not count',
    env: { FAKE_JSON: JSON.stringify({ workflow_runs: RUNS.slice(0, 3) }) },
    jq: true,
    verified: false,
  },
  {
    name: 'a bare run id from gh is accepted',
    env: { FAKE_OUT: '46289118189' },
    verified: true,
    run: '46289118189',
  },
  {
    name: 'gh exits non-zero (403): fails safe and the step passes',
    env: { FAKE_RC: '1' },
    verified: false,
  },
  { name: 'an empty reply is not verified', env: {}, verified: false },
  {
    name: 'a JSON error body is not verified',
    env: { FAKE_OUT: '{"message":"Not Found"}' },
    verified: false,
  },
  {
    name: 'two ids on separate lines are not verified',
    env: { FAKE_OUT: '1\n2' },
    verified: false,
  },
  { name: 'zero is not a run id', env: { FAKE_OUT: '0' }, verified: false },
  { name: 'an HTML error page is not verified', env: { FAKE_OUT: '<html>' }, verified: false },
];
const LOOKUP = FAKE_GH + lookupRun;

describe('lookup script, executed against a fake gh', () => {
  for (const c of LOOKUP_CASES) {
    it.skipIf(!HAS_BASH || (c.jq === true && !HAS_JQ))(c.name, () => {
      const r = runBody(LOOKUP, { ...LOOKUP_BASE, ...c.env }, ['out.txt']);
      expect(r.status, r.text).toBe(0);
      const out = parseOutput(r.files['out.txt'] ?? '');
      expect(out.already_verified).toBe(c.verified ? 'true' : 'false');
      expect(out.verified_run ?? '').toBe(c.verified ? (c.run ?? '') : '');
    });
  }

  it.skipIf(!HAS_BASH)('a SHA that is not 40 lowercase hex never reaches gh', () => {
    for (const bad of [
      '0123456789ABCDEF0123456789ABCDEF01234567',
      '',
      `${SHA}"; touch pwned; echo "`,
    ]) {
      const r = runBody(LOOKUP, { ...LOOKUP_BASE, SHA: bad, FAKE_OUT: '46289118189' }, [
        'out.txt',
        'gh.log',
      ]);
      expect(parseOutput(r.files['out.txt'] ?? '').already_verified, bad).toBe('false');
      expect(r.files['gh.log'], bad).toBe('');
    }
  });

  it.skipIf(!HAS_BASH)(
    'the query asks for merge_group runs with status success on this SHA',
    () => {
      const r = runBody(LOOKUP, { ...LOOKUP_BASE, FAKE_OUT: '46289118189' }, ['gh.log']);
      const args = (r.files['gh.log'] ?? '').split('\n');
      expect(args).toContain('repos/SandboxServers/geldar/actions/workflows/ci.yml/runs');
      expect(args).toContain('event=merge_group');
      expect(args).toContain('status=success');
      expect(args).toContain(`head_sha=${SHA}`);
    },
  );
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
