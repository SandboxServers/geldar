/**
 * The scratch subject shard of `shard nats-auth phase0 --scratch --subject-shard <scratch-name>` (the item-2 harness).
 * The subjects of the generated table use the scratch name; the seed user and the phase0 compose file are unchanged.
 * Each refused use writes nothing. It skips when pwsh is not on PATH. The flagless output is in nats-auth-generator.test.ts.
 */
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  GENERATOR_TIMEOUT_MS,
  hasPwsh,
  PHASE0_USERS,
  parseEntries,
  type Rendered,
  renderGenerator,
} from './nats-auth-fixtures.ts';

const SUBJECT = 'scratch-item2';
const FLAGS = ['--scratch', '--subject-shard', SUBJECT];

describe.skipIf(!hasPwsh)('geldar.ps1 NATS auth: scratch subject shard', () => {
  let scratch: Rendered | undefined;

  beforeAll(() => {
    scratch = renderGenerator('phase0', { flags: FLAGS });
  }, GENERATOR_TIMEOUT_MS * 2);

  afterAll(() => {
    if (scratch) rmSync(scratch.dir, { recursive: true, force: true });
  });

  it('runs the generator with the flag without error', () => {
    expect(scratch?.status, `exit ${scratch?.status}: ${scratch?.stderr}`).toBe(0);
  });

  it('puts the scratch subject shard on the body subscribe list', () => {
    const body = parseEntries(scratch?.conf ?? '').find((e) => e.user === 'body');
    expect(body?.sub.includes(`geldar.${SUBJECT}.body.>`)).toBe(true);
    expect(body?.pub.includes(`geldar.${SUBJECT}.>`)).toBe(true);
  });

  it('writes no phase0 subject anywhere in the config', () => {
    expect((scratch?.conf ?? '').includes('geldar.phase0')).toBe(false);
  });

  it('keeps the seed user, with its password file, and the phase0 user list', () => {
    const names = parseEntries(scratch?.conf ?? '').map((e) => e.user);
    expect(names).toEqual(PHASE0_USERS);
    expect(existsSync(join(scratch?.dir ?? '', 'compose', 'secrets', 'nats-seed.txt'))).toBe(true);
  });

  // Each refused use must stop before anything is written: no server config in the secrets folder.
  it.each([
    ['phase0 without --scratch', 'phase0', ['--subject-shard', SUBJECT]],
    ['phase0 with --local', 'phase0', ['--local', '--subject-shard', SUBJECT]],
    ['a name without the scratch- prefix', 'phase0', ['--scratch', '--subject-shard', 'item2']],
    ['an upper-case name', 'phase0', ['--scratch', '--subject-shard', 'scratch-Item2']],
    ['a name with a slash', 'phase0', ['--scratch', '--subject-shard', 'scratch-a/b']],
    ['the name phase0', 'phase0', ['--scratch', '--subject-shard', 'phase0']],
    ['no name after the flag', 'phase0', ['--scratch', '--subject-shard']],
    ['another flag as the name', 'phase0', ['--scratch', '--subject-shard', '--rcon-host']],
    ['a repeated flag', 'phase0', [...FLAGS, '--subject-shard', 'scratch-other']],
    ['another shard (colo)', 'colo', FLAGS],
  ])(
    'refuses %s, and writes nothing',
    (_label, shard, flags) => {
      const r = renderGenerator(shard, { flags });
      try {
        expect(r.status).not.toBe(0);
        expect(r.stderr.includes('--subject-shard')).toBe(true);
        expect(existsSync(join(r.dir, 'compose', 'secrets', 'nats-auth.conf'))).toBe(false);
      } finally {
        rmSync(r.dir, { recursive: true, force: true });
      }
    },
    GENERATOR_TIMEOUT_MS,
  );
});
