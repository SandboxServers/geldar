import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The NF_BLOCKOWNER cases of deploy/nf-deploy.sh: the overlay (compose/nf-live-blockowner.yml) is added on only, a bad value is
// refused, and the calls are byte-identical when the lane is off. The fixture tree and stubs follow nf-deploy-rangers.test.ts.
vi.setConfig({ testTimeout: 120000 });

const DEPLOY = fileURLToPath(new URL('..', import.meta.url));
const ROOT = resolve(DEPLOY, '..');
const SCRIPT_SRC = resolve(DEPLOY, 'nf-deploy.sh');
const SECRET_FILES =
  /^SECRET_FILES="([^"]+)"$/m.exec(readFileSync(SCRIPT_SRC, 'utf8'))?.[1].split(' ') ?? [];
const JAR_BYTES = 'geldar neoforge mod fixture\n';
const MOD_SHA = createHash('sha256').update(JAR_BYTES).digest('hex');

const STUB_SCRIPTS: Record<string, string> = {
  docker: [
    '#!/bin/sh',
    'echo "docker $*" >>"$STUB_LOG"',
    'case "$1" in',
    '  ps) case "$*" in *service=neoforge*) [ -z "$FAIL_PS" ] || exit 1; printf "%s\\n" "$NF_IDS" ;; esac; exit 0 ;;',
    '  inspect) [ -z "$FAIL_INSPECT" ] || exit 1; printf "%s\\n" "$NF_ENV" ;;',
    '  compose) case "$*" in *" ps "*) printf "%s\\n" "$COMPOSE_PS" ;; esac; exit 0 ;;',
    'esac',
    'exit 0',
  ].join('\n'),
  ss: ['#!/bin/sh', 'exit 0'].join('\n'),
  free: ['#!/bin/sh', 'printf "Mem: 1 1 1 1 1 100000000\\n"'].join('\n'),
  df: [
    '#!/bin/sh',
    'printf "Filesystem 1024-blocks Used Available Capacity Mounted\\n"',
    'printf "fixture 1 1 100000000 1%% /\\n"',
  ].join('\n'),
  stat: ['#!/bin/sh', 'case "$*" in *%a*) echo 600 ;; *%u*) echo 1000 ;; esac'].join('\n'),
  tar: ['#!/bin/sh', 'exit 0'].join('\n'),
};

const UP_PS = [
  'nats running healthy',
  'postgres running healthy',
  'velocity running healthy',
  'eventsink running ',
  'neoforge running healthy',
  'identity-seed exited 0',
].join('\n');

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// The fixture tree: the script, every lib it sources, the two overlays the lane touches, the secrets and the stubs.
// opts.overlay false omits compose/nf-live-blockowner.yml.
function makeRepo(opts: { overlay?: boolean } = {}): string {
  const repo = mkdtempSync(join(tmpdir(), 'nf-blockowner-'));
  made.push(repo);
  for (const dir of ['deploy', 'compose/secrets-nf', 'compose/neoforge', 'stubs']) {
    mkdirSync(join(repo, dir), { recursive: true });
  }
  copyFileSync(
    join(ROOT, 'compose', 'neoforge', 'extra-mods.pins'),
    join(repo, 'compose', 'neoforge', 'extra-mods.pins'),
  );
  copyFileSync(SCRIPT_SRC, join(repo, 'deploy', 'nf-deploy.sh'));
  for (const lib of [
    'nf-human-lib.sh',
    'nf-extra-mods-lib.sh',
    'nf-rangers-lib.sh',
    'nf-blockowner-lib.sh',
  ]) {
    copyFileSync(resolve(DEPLOY, lib), join(repo, 'deploy', lib));
  }
  copyFileSync(join(ROOT, 'compose', 'nf-live.yml'), join(repo, 'compose', 'nf-live.yml'));
  if (opts.overlay ?? true) {
    copyFileSync(
      join(ROOT, 'compose', 'nf-live-blockowner.yml'),
      join(repo, 'compose', 'nf-live-blockowner.yml'),
    );
  }
  for (const f of SECRET_FILES) writeFileSync(join(repo, 'compose', 'secrets-nf', f), `${f}\n`);
  writeFileSync(join(repo, 'compose', 'neoforge', 'neoforge-entrypoint.sh'), '#!/bin/sh\n');
  writeFileSync(join(repo, 'mod.jar'), JAR_BYTES);
  for (const [name, body] of Object.entries(STUB_SCRIPTS)) {
    const path = join(repo, 'stubs', name);
    writeFileSync(path, `${body}\n`);
    chmodSync(path, 0o755);
  }
  writeFileSync(join(repo, 'calls.log'), '');
  return repo;
}

interface Opts {
  env?: Record<string, string | undefined>;
  args?: string[];
}

// Runs the script in the fixture with the stubs first on PATH. A key set to undefined is removed from the environment.
function run(repo: string, opts: Opts = {}) {
  const env: Record<string, string> = {
    PATH: `${join(repo, 'stubs')}${delimiter}${process.env.PATH ?? ''}`,
    STUB_LOG: join(repo, 'calls.log'),
    DOCKER_PS_ROWS: 'geldar-nf|velocity|127.0.0.1:46565->25565/tcp',
    COMPOSE_PS: UP_PS,
    NF_MOD_JAR_HOST: join(repo, 'mod.jar'),
    NF_MOD_SHA256: MOD_SHA,
    NF_SECRETS_DIR: join(repo, 'compose', 'secrets-nf'),
    NF_BLOCKOWNER: 'on',
  };
  for (const [key, value] of Object.entries(opts.env ?? {})) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return spawnSync(
    'sh',
    [join(repo, 'deploy', 'nf-deploy.sh'), ...(opts.args ?? ['plan', '--local'])],
    {
      cwd: repo,
      env: { ...process.env, ...env } as NodeJS.ProcessEnv,
      encoding: 'utf8',
    },
  );
}

const calls = (repo: string): string[] =>
  readFileSync(join(repo, 'calls.log'), 'utf8')
    .split('\n')
    .filter((l) => l !== '');
const BLOCKOWNER_CALL = /-f \S*compose\/nf-live-blockowner\.yml/;

describe('nf-deploy.sh block-owner lane (NF_BLOCKOWNER)', () => {
  it('off (unset) adds no block-owner overlay: compose is called with the base file only', () => {
    const repo = makeRepo();
    const res = run(repo, { env: { NF_BLOCKOWNER: undefined } });
    expect(res.status, res.stderr).toBe(0);
    const compose = calls(repo).filter((l) => l.startsWith('docker compose -p'));
    expect(compose).toHaveLength(1);
    expect(compose[0]).toMatch(
      /^docker compose -p geldar-nf -f \S*compose\/nf-live\.yml config --quiet$/,
    );
  });

  it('off (explicit) is the same as unset', () => {
    const repo = makeRepo();
    const res = run(repo, { env: { NF_BLOCKOWNER: 'off' } });
    expect(res.status, res.stderr).toBe(0);
    expect(calls(repo).some((l) => BLOCKOWNER_CALL.test(l))).toBe(false);
    expect(res.stdout).not.toMatch(/block-owner lane on/);
  });

  it('on adds the overlay to every project compose call, after the base file', () => {
    const repo = makeRepo();
    const res = run(repo);
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toMatch(/block-owner lane on/);
    const compose = calls(repo).filter((l) => l.startsWith('docker compose -p'));
    expect(compose.length).toBeGreaterThan(0);
    for (const line of compose) {
      expect(line).toMatch(BLOCKOWNER_CALL);
      expect(line).toMatch(/-f \S*compose\/nf-live\.yml/);
    }
  });

  it('an unknown value is refused before any project compose call', () => {
    const repo = makeRepo();
    const res = run(repo, { env: { NF_BLOCKOWNER: 'yes' } });
    expect(res.status).not.toBe(0);
    expect(res.stderr).toMatch(/NF_BLOCKOWNER must be on or off/);
    expect(calls(repo).some((l) => l.startsWith('docker compose -p'))).toBe(false);
  });

  it('on refuses when the overlay file is missing, before any project compose call', () => {
    const repo = makeRepo({ overlay: false });
    const res = run(repo);
    expect(res.status).not.toBe(0);
    expect(res.stderr).toMatch(/nf-live-blockowner\.yml is missing/);
    expect(calls(repo).some((l) => l.startsWith('docker compose -p'))).toBe(false);
  });
});

// The orphan check: a neoforge container of the project that runs with GELDAR_NEOFORGE_BLOCKOWNER=true refuses a plan or up
// with the flag off or unset, because the recreate would drop the overlay (the export goes off).
const NF_ENV_LANE =
  'PATH=/usr/bin\nGELDAR_NEOFORGE_EXPORT=true\nGELDAR_SHARD=nf\nGELDAR_NEOFORGE_BLOCKOWNER=true';
const NF_ENV_PLAIN = 'PATH=/usr/bin\nGELDAR_NEOFORGE_EXPORT=true\nGELDAR_SHARD=nf';
const NF_ID = 'a1b2c3d4e5f6';
const isRun = (line: string) => / (up|config) /.test(line) && line.startsWith('docker compose -p');

describe('nf-deploy.sh block-owner orphan check (NF_BLOCKOWNER off, neoforge running the overlay)', () => {
  it.each([
    ['off', 'off'],
    ['unset', undefined],
  ])('refuses plan with the overlay running and NF_BLOCKOWNER %s', (_label, value) => {
    const repo = makeRepo();
    const res = run(repo, {
      env: { NF_BLOCKOWNER: value, NF_IDS: NF_ID, NF_ENV: NF_ENV_LANE },
    });
    expect(res.status).not.toBe(0);
    expect(res.stderr).toMatch(/GELDAR_NEOFORGE_BLOCKOWNER=true/);
    expect(res.stderr).toMatch(/NF_BLOCKOWNER=on/);
    expect(calls(repo).some(isRun)).toBe(false);
  });

  it('refuses up with the overlay running and the flag off, before any compose up', () => {
    const repo = makeRepo();
    const res = run(repo, {
      env: { NF_BLOCKOWNER: 'off', NF_IDS: NF_ID, NF_ENV: NF_ENV_LANE },
      args: ['up', '--local'],
    });
    expect(res.status).not.toBe(0);
    expect(res.stderr).toMatch(/GELDAR_NEOFORGE_BLOCKOWNER=true/);
    expect(calls(repo).some((l) => / up -d /.test(l))).toBe(false);
  });

  it('allows the run with the flag on, and does not inspect the container (the check is off)', () => {
    const repo = makeRepo();
    const res = run(repo, { env: { NF_BLOCKOWNER: 'on', NF_IDS: NF_ID, NF_ENV: NF_ENV_LANE } });
    expect(res.status, res.stderr).toBe(0);
    expect(calls(repo).some((l) => l.startsWith('docker inspect'))).toBe(false);
  });

  it('allows the run with the flag off when the neoforge container lacks the overlay variable', () => {
    const repo = makeRepo();
    const res = run(repo, {
      env: { NF_BLOCKOWNER: 'off', NF_IDS: NF_ID, NF_ENV: NF_ENV_PLAIN },
    });
    expect(res.status, res.stderr).toBe(0);
    expect(calls(repo).some(isRun)).toBe(true);
  });

  it('allows the run with the flag off when no neoforge container exists', () => {
    const repo = makeRepo();
    const res = run(repo, { env: { NF_BLOCKOWNER: 'off', NF_IDS: '' } });
    expect(res.status, res.stderr).toBe(0);
    expect(calls(repo).some((l) => l.startsWith('docker inspect'))).toBe(false);
  });

  it('refuses when the container list fails (docker ps error), before any compose call', () => {
    const repo = makeRepo();
    const res = run(repo, {
      env: { NF_BLOCKOWNER: 'off', NF_IDS: NF_ID, NF_ENV: NF_ENV_LANE, FAIL_PS: '1' },
    });
    expect(res.status).not.toBe(0);
    expect(res.stderr).toMatch(/cannot list the geldar-nf containers \(block-owner check\)/);
    expect(calls(repo).some(isRun)).toBe(false);
  });

  it('refuses when docker inspect fails on the neoforge container, before any compose call', () => {
    const repo = makeRepo();
    const res = run(repo, {
      env: { NF_BLOCKOWNER: 'off', NF_IDS: NF_ID, NF_ENV: NF_ENV_LANE, FAIL_INSPECT: '1' },
    });
    expect(res.status).not.toBe(0);
    expect(res.stderr).toMatch(new RegExp(`cannot inspect the neoforge container ${NF_ID}`));
    expect(calls(repo).some(isRun)).toBe(false);
  });
});
