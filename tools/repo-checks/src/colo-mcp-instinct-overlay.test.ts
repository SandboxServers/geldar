/**
 * The instinct connection key overlay (compose/opt-in/colo-mcp-instinct.yml). The merge below follows compose's rules for
 * the keys the overlay sets: environment entries and service secrets are added to the base, top-level secrets are added.
 * The tests read only the compose files. No key value is read, written or printed.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const BASE = 'compose/colo.yml';
const OVERLAY = 'compose/opt-in/colo-mcp-instinct.yml';
const SECRET = 'mcp-instinct-key.txt';
const ENV = 'GELDAR_MCP_INSTINCT_KEY_FILE';

type SecretRef = string | { source: string; target?: string };
type Service = { environment?: Record<string, string | null>; secrets?: SecretRef[] };
type Doc = { services?: Record<string, Service>; secrets?: Record<string, { file?: string }> };

function read(path: string): Doc {
  // An emptied file parses to null, which reads as a document with nothing in it.
  return (parse(readFileSync(resolve(ROOT, path), 'utf8')) ?? {}) as Doc;
}

/** The geldar-mcp environment, service secret names and top-level secrets: the base, plus the overlay when selected. */
function mergedMcp(overlay: string | undefined) {
  const base = read(BASE);
  const extra = overlay === undefined ? {} : read(overlay);
  const service = base.services?.['geldar-mcp'] ?? {};
  const added = extra.services?.['geldar-mcp'] ?? {};
  const names = [...(service.secrets ?? []), ...(added.secrets ?? [])].map((ref) =>
    typeof ref === 'string' ? ref : ref.source,
  );
  return {
    environment: { ...service.environment, ...added.environment } as Record<
      string,
      string | null | undefined
    >,
    secrets: names,
    topSecrets: { ...base.secrets, ...extra.secrets } as Record<
      string,
      { file?: string } | undefined
    >,
  };
}

describe('compose/opt-in/colo-mcp-instinct.yml', () => {
  it('sets only geldar-mcp, with the key path variable, the secret mount and the top-level secret', () => {
    const overlay = read(OVERLAY);
    expect(Object.keys(overlay.services ?? {})).toEqual(['geldar-mcp']);
    expect(Object.keys(overlay.services?.['geldar-mcp']?.environment ?? {})).toEqual([ENV]);
    expect(overlay.services?.['geldar-mcp']?.secrets).toEqual([SECRET]);
    expect(Object.keys(overlay.secrets ?? {})).toEqual([SECRET]);
  });

  it('with the overlay selected, geldar-mcp reads the key from the mounted secret path', () => {
    const merged = mergedMcp(OVERLAY);
    expect(merged.environment[ENV]).toBe(`/run/secrets/${SECRET}`);
    expect(merged.secrets.filter((name) => name === SECRET)).toHaveLength(1);
    expect(merged.topSecrets[SECRET]?.file).toBe(`./secrets/${SECRET}`);
  });

  it('colo.yml alone has no key path variable, no secret mount and no declaration of the key secret', () => {
    const merged = mergedMcp(undefined);
    expect(merged.environment[ENV]).toBeUndefined();
    expect(merged.secrets).not.toContain(SECRET);
    expect(merged.topSecrets[SECRET]).toBeUndefined();
  });

  it('the key secret is a file under ./secrets, the same folder as the other file secrets', () => {
    const merged = mergedMcp(OVERLAY);
    const file = merged.topSecrets['mcp-token-pepper.txt']?.file;
    expect(file).toBe('./secrets/mcp-token-pepper.txt');
    expect(merged.topSecrets[SECRET]?.file?.startsWith('./secrets/')).toBe(true);
  });
});
