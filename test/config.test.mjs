import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let home, proj, config;
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'sc-home-'));
  proj = mkdtempSync(join(tmpdir(), 'sc-proj-'));
  mkdirSync(join(proj, '.git'));
  process.env.SEECODE_HOME = home;
  config = await import('../skills/seecode/scripts/lib/config/config.mjs');
});

test('first run is detected, then never again', () => {
  assert.equal(config.status(proj).state, 'first-run');
  config.init(proj, 'global');
  assert.equal(config.status(proj).state, 'inherits-global');
  assert.deepEqual(JSON.parse(readFileSync(join(proj, '.seecode/config.json'), 'utf8')), { inherit: 'global' });
});

test('project settings override global, global overrides defaults', () => {
  config.init(proj, 'global');
  config.set(proj, 'fps', '24', { global: true });
  assert.equal(config.status(proj).settings.fps, 24);
  config.set(proj, 'fps', '12');
  const s = config.status(proj);
  assert.equal(s.state, 'project');
  assert.equal(s.settings.fps, 12);
  assert.equal(s.settings.skin, 'light');
});

test('list values and unknown keys', () => {
  config.init(proj, 'project');
  assert.deepEqual(config.set(proj, 'exportFormats', 'html,gif').settings.exportFormats, ['html', 'gif']);
  assert.throws(() => config.set(proj, 'colour', 'red'), /unknown setting/);
});

test('initializing below the global config preserves user settings', () => {
  process.env.SEECODE_HOME = join(home, '.seecode');
  const docs = join(home, 'docs');
  mkdirSync(docs);
  config.set(docs, 'watermark', 'false', { global: true });
  const file = join(home, '.seecode/config.json');
  const saved = readFileSync(file, 'utf8');

  for (const [cwd, mode] of [[docs, 'global'], [home, 'global'], [docs, 'project']]) {
    const result = config.init(cwd, mode);
    assert.equal(result.settings.watermark, false);
    assert.equal(result.state, 'inherits-global');
    assert.equal(readFileSync(file, 'utf8'), saved);
  }
});

test('a project symlink to the global directory cannot reset it on init', () => {
  config.set(proj, 'fps', '24', { global: true });
  symlinkSync(home, join(proj, '.seecode'), 'junction');
  assert.equal(config.init(proj, 'global').settings.fps, 24);
});
