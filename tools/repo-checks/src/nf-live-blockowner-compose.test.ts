// The block-owner overlay (compose/nf-live-blockowner.yml, opt-in, project geldar-nf). The structural checks read the YAML and
// always run. The render checks run only where docker compose is present: the overlay renders with the base file, only the
// neoforge environment changes, and no other service, port, network or volume does.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { dockerComposeProbe, toolAvailable } from '../../../deploy/test/tool-probe.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const BASE_PATH = `${ROOT}compose/nf-live.yml`;
const OVERLAY_PATH = `${ROOT}compose/nf-live-blockowner.yml`;
const OVERLAY_TEXT = readFileSync(OVERLAY_PATH, 'utf8');
// biome-ignore lint/suspicious/noExplicitAny: the parsed compose file is untyped YAML
type Doc = Record<string, any>;
const overlay = parse(OVERLAY_TEXT, { merge: true }) as Doc;
const base = parse(readFileSync(BASE_PATH, 'utf8'), { merge: true }) as Doc;
const DOCKER = toolAvailable(dockerComposeProbe());

const EXPECTED_ENV = {
  GELDAR_NEOFORGE_EXPORT: 'true',
  GELDAR_SHARD: 'nf',
  GELDAR_NEOFORGE_BLOCKOWNER: 'true',
};

describe('nf-live-blockowner overlay: structure', () => {
  it('names the project geldar-nf and changes only the neoforge service', () => {
    expect(overlay.name).toBe('geldar-nf');
    expect(Object.keys(overlay.services)).toEqual(['neoforge']);
    expect(Object.keys(overlay)).not.toContain('networks');
    expect(Object.keys(overlay)).not.toContain('volumes');
    expect(Object.keys(overlay)).not.toContain('secrets');
  });

  it('sets exactly the three env values on neoforge, and no other key', () => {
    expect(overlay.services.neoforge).toEqual({ environment: EXPECTED_ENV });
  });

  it('publishes no port and adds no service that the base does not have', () => {
    expect(OVERLAY_TEXT).not.toMatch(/^\s+ports:/m);
    for (const name of Object.keys(overlay.services)) {
      expect(Object.keys(base.services)).toContain(name);
    }
  });

  it('stays under the 500-line soft cap', () => {
    expect(OVERLAY_TEXT.split('\n').length).toBeLessThan(500);
  });
});

describe.skipIf(!DOCKER)('nf-live-blockowner overlay: render', () => {
  let dir = '';
  const compose = (files: string[], extra: string[] = []) =>
    spawnSync(
      'docker',
      ['compose', '-p', 'geldar-nf', ...files.flatMap((f) => ['-f', f]), ...extra],
      {
        cwd: join(ROOT, 'compose'),
        encoding: 'utf8',
        env: { ...process.env, NF_SECRETS_DIR: dir },
      },
    );

  beforeAll(() => {
    // Dummy secret files: every name either file declares, so both files render (compose reads the secret paths).
    dir = mkdtempSync(join(tmpdir(), 'nf-blockowner-secrets-'));
    mkdirSync(dir, { recursive: true });
    const names = new Set<string>();
    for (const doc of [base, overlay]) {
      for (const s of Object.values(doc.secrets ?? {}) as Doc[])
        names.add(String(s.file).split('/').pop() ?? '');
    }
    for (const n of names) writeFileSync(join(dir, n), 'dummy\n');
  });

  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it('renders the overlay together with the base file', () => {
    const res = compose([BASE_PATH, OVERLAY_PATH], ['config', '--quiet']);
    expect(res.stderr).not.toMatch(/invalid|error/i);
    expect(res.status).toBe(0);
  });

  it('renders neoforge with the three env values and every other service exactly as without the overlay', () => {
    const alone = compose([BASE_PATH], ['config', '--format', 'json']);
    const both = compose([BASE_PATH, OVERLAY_PATH], ['config', '--format', 'json']);
    expect(alone.status).toBe(0);
    expect(both.status).toBe(0);
    const a = JSON.parse(alone.stdout);
    const b = JSON.parse(both.stdout);
    expect(Object.keys(b.services).sort()).toEqual(Object.keys(a.services).sort());
    for (const name of Object.keys(a.services)) {
      if (name === 'neoforge') continue;
      expect(b.services[name], name).toEqual(a.services[name]);
    }
    expect(b.services.neoforge.environment).toMatchObject(EXPECTED_ENV);
    expect(b.services.neoforge.ports).toEqual(a.services.neoforge.ports);
    expect(b.services.neoforge.networks).toEqual(a.services.neoforge.networks);
    expect(b.volumes).toEqual(a.volumes);
    expect(b.networks).toEqual(a.networks);
  });
});
