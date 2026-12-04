/**
 * Freezes everything wavework writes for Claude Code, file by file, for several configs. Added before the Codex
 * target (0.10.0) so that work cannot change a single byte of the Claude output unnoticed. Rendered files are stored
 * in full; verbatim files (copied byte for byte) by their sha256. Regenerate only for an intended Claude change:
 * UPDATE_GOLDEN=1 npm test.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { validateConfig } from '../src/config.mjs';
import { renderTargets, templateTargets } from '../src/targets.mjs';
import { loadHookDefs } from '../src/cli/sync.mjs';
import { mergeHooks } from '../src/cli/hooks.mjs';

const at = (...p) => fileURLToPath(new URL(`../${p.join('/')}`, import.meta.url));
const UPDATE = process.env.UPDATE_GOLDEN === '1';
const sha = (s) => createHash('sha256').update(s).digest('hex');

const CONFIGS = {
  minimal: { file: 'test/fixtures/minimal.wavework.json', repoName: undefined },
  'shipir-file-layout': { file: 'test/fixtures/shipir-file-layout.wavework.json', repoName: 'shipir' },
  'shipir-example': { file: 'examples/shipir.wavework.json', repoName: 'shipir' },
  full: { file: 'test/fixtures/full-claude.wavework.json', repoName: 'acme' },
  'no-dashboard': { file: 'test/fixtures/minimal.wavework.json', repoName: 'app', patch: { dashboard: { enabled: false } } },
};

function snapshot({ file, repoName, patch }) {
  const config = validateConfig({ ...JSON.parse(readFileSync(at(file), 'utf8')), ...patch });
  const verbatim = new Set(templateTargets(config).filter((t) => t.verbatim).map((t) => t.target));
  const files = {};
  for (const t of renderTargets(config, { repoName })) {
    files[t.target] = verbatim.has(t.target)
      ? { mode: t.mode.toString(8), sha256: sha(t.content) }
      : { mode: t.mode.toString(8), content: t.content };
  }
  const settings = mergeHooks({}, loadHookDefs(undefined, config), []).settings;
  return `${JSON.stringify({ files, settings }, null, 2)}\n`;
}

for (const [name, spec] of Object.entries(CONFIGS)) {
  test(`Claude output for the ${name} config is unchanged (test/golden/claude-output/${name}.json)`, () => {
    const file = at('test', 'golden', 'claude-output', `${name}.json`);
    const actual = snapshot(spec);
    if (UPDATE) writeFileSync(file, actual);
    const expected = JSON.parse(readFileSync(file, 'utf8'));
    const got = JSON.parse(actual);
    assert.deepEqual(Object.keys(got.files).sort(), Object.keys(expected.files).sort(), 'the set of written files changed');
    for (const [target, want] of Object.entries(expected.files)) {
      assert.deepEqual(got.files[target], want, `${target} changed (review; UPDATE_GOLDEN=1 only for an intended Claude change)`);
    }
    assert.deepEqual(got.settings, expected.settings, 'settings.json hooks changed');
  });
}
