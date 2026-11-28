import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { hasPwsh, parseEntries, renderGenerator } from './nats-auth-fixtures.ts';

// The NeoForge block-owner responder's NATS grants on geldar-nf (P4-4, deploy/nats-auth-nf.ps1): the neoforge user answers
// geldar.nf.blockowner.query (a SUBSCRIBE) and publishes geldar.nf.blockowner.changed (a PUBLISH; four tokens, so the
// geldar.nf.* grant does not cover it). Nobody else may subscribe the query, and nobody but neoforge may publish the changed
// subject: a Body that could publish it could forge an ownership change.

const QUERY = 'geldar.nf.blockowner.query';
const CHANGED = 'geldar.nf.blockowner.changed';
const OTHERS = ['body', 'human', 'mcp', 'sink', 'deploy', 'ranger', 'seed', 'velocity'];

/** Whether a user's publish allow list admits a subject and its publish deny list does not (NATS wildcards: * and a final >). */
function publishAllowed(entry: { pub: string[]; deny: string[] } | undefined, subject: string) {
  if (!entry) return false;
  const match = (pattern: string) => {
    const p = pattern.split('.');
    const s = subject.split('.');
    for (let i = 0; i < p.length; i++) {
      if (p[i] === '>') return i === p.length - 1 && s.length > i;
      if (i >= s.length) return false;
      if (p[i] !== '*' && p[i] !== s[i]) return false;
    }
    return p.length === s.length;
  };
  return entry.pub.some(match) && !entry.deny.some(match);
}

/** The subscribe deny list of a generated entry (its raw conf line). */
function subDenyOf(raw: string): string[] {
  const list = /subscribe: \{ allow: \[[^\]]*\], deny: \[([^\]]*)\]/.exec(raw)?.[1] ?? '';
  return [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1] ?? '');
}

/** Whether a user may subscribe to a subject: its subscribe allow list admits it and its subscribe deny list does not. */
function subscribeAllowed(entry: { sub: string[]; raw: string } | undefined, subject: string) {
  if (!entry) return false;
  return publishAllowed({ pub: entry.sub, deny: subDenyOf(entry.raw) }, subject);
}

describe.skipIf(!hasPwsh)('NF NATS grants for the NeoForge block-owner responder', () => {
  const users: Record<
    string,
    { user: string; raw: string; pub: string[]; deny: string[]; sub: string[] }
  > = {};
  // Filled once for the whole describe, so a filtered run (-t) still judges the grants. An empty map would make every deny
  // case pass vacuously (publishAllowed(undefined) is false), so the fill itself asserts every user is present.
  beforeAll(() => {
    const r = renderGenerator('nf', { flags: ['--live', '--local'], checkout: true });
    try {
      expect(r.status, r.stderr).toBe(0);
      const conf = readFileSync(join(r.dir, 'compose', 'secrets-nf', 'nats-auth.conf'), 'utf8');
      for (const e of parseEntries(conf)) users[e.user] = e;
    } finally {
      rmSync(r.dir, { recursive: true, force: true });
    }
    expect(Object.keys(users)).toEqual(expect.arrayContaining(['neoforge', ...OTHERS]));
  }, 120_000);

  it('lets the neoforge user subscribe the block-owner query', () => {
    expect(subscribeAllowed(users.neoforge, QUERY)).toBe(true);
  });

  it('lets the neoforge user publish the block-owner changed subject', () => {
    expect(publishAllowed(users.neoforge, CHANGED)).toBe(true);
  });

  it('gives no other user a subscribe on the block-owner query', () => {
    for (const user of OTHERS) {
      expect(subscribeAllowed(users[user], QUERY), user).toBe(false);
    }
  });

  it('gives no user but neoforge a publish on the block-owner changed subject (the ranger Bodies may not forge it)', () => {
    expect(publishAllowed(users.ranger, CHANGED)).toBe(false);
    for (const user of OTHERS) {
      expect(publishAllowed(users[user], CHANGED), user).toBe(false);
    }
  });

  it('still lets the rangers publish the query they ask', () => {
    expect(publishAllowed(users.ranger, QUERY)).toBe(true);
  });
});
