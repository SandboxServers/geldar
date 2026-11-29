import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalSheetJson, STANDARD_SHEET } from '@geldar/psyche';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { repoRoot } from '../config.ts';
import { parsePlayerConfig } from './player-config.ts';

// Owner decision A: the 23 adopted Colo lives carry STANDARD_SHEET inline on their sovereign.players entries in
// shards/colo-mind.yaml. The real file is parsed, so removing one entry's character_sheet fails here.
const FILE = join(repoRoot(), 'shards', 'colo-mind.yaml');

const ADOPTED = [
  'ag_jason_01',
  'ag_kimberly_01',
  'ag_tommy_01',
  'ag_zack_01',
  'ag_billy_01',
  'ag_trini_01',
  'ag_picard_01',
  'ag_riker_01',
  'ag_data_01',
  'ag_troi_01',
  'ag_laforge_01',
  'ag_worf_01',
  'ag_bcrusher_01',
  'ag_wcrusher_01',
  'ag_lewis_01',
  'ag_clark_01',
  'ag_chapman_01',
  'ag_macdonald_01',
  'ag_leonardo_01',
  'ag_zeopink_01',
  'ag_zeoyellow_01',
  'ag_zeoblue_01',
  'ag_zeogreen_01',
];

interface Entry {
  player_id: string;
  life_id: string;
  character_sheet?: unknown;
}

const doc = parse(readFileSync(FILE, 'utf8')) as { sovereign: { players: Entry[] } };
const entries = doc.sovereign.players;
const silent = () => undefined;

/** The adoption hash as players.ts computes it: lower-case hex SHA-256 of psyche's canonical sheet JSON. */
function adoptionHash(sheet: unknown): string {
  return createHash('sha256')
    .update(canonicalSheetJson(sheet as typeof STANDARD_SHEET), 'utf8')
    .digest('hex');
}

describe('shards/colo-mind.yaml sovereign character sheets (owner decision A)', () => {
  it('lists exactly the 23 adopted lives with a character_sheet, no others', () => {
    const withSheet = entries
      .filter((entry) => entry.character_sheet !== undefined)
      .map((entry) => entry.life_id)
      .sort();
    expect(withSheet).toEqual([...ADOPTED].sort());
  });

  it.each(ADOPTED)('%s parses to source config with a sheet equal to STANDARD_SHEET', (lifeId) => {
    const playerId = lifeId.replaceAll('_', '-');
    const character = parsePlayerConfig(doc, playerId, silent).character;
    expect(character).toBeDefined();
    expect(character?.source).toBe('config');
    expect(character?.sheet).toEqual(STANDARD_SHEET);
  });

  it.each(ADOPTED)('%s has the same adoption hash as STANDARD_SHEET', (lifeId) => {
    const entry = entries.find((item) => item.life_id === lifeId);
    expect(entry).toBeDefined();
    expect(adoptionHash(entry?.character_sheet)).toBe(adoptionHash(STANDARD_SHEET));
  });

  it('gives every other sovereign.players life no character_sheet and source standard', () => {
    const others = entries.filter((entry) => !ADOPTED.includes(entry.life_id));
    expect(others.length).toBeGreaterThan(0);
    for (const entry of others) {
      expect(entry.character_sheet, entry.life_id).toBeUndefined();
      const character = parsePlayerConfig(doc, entry.player_id, silent).character;
      expect(character?.source, entry.life_id).toBe('standard');
    }
  });
});
