const test = require('node:test');
const assert = require('node:assert/strict');
const { rank, plan, compareGame } = require('../resolver.js');

let clock = 0;
const v = (id, games, loaders, dependencies = [], version_type = 'release') => ({
  id, project_id: id.split('@')[0], game_versions: games, loaders, dependencies, version_type,
  date_published: new Date(Date.UTC(2024, 0, 1) + ++clock * 864e5).toISOString(),
});
const needs = (project_id, version_id = null) => ({ project_id, version_id, dependency_type: 'required' });
const breaks = (project_id, version_id = null) => ({ project_id, version_id, dependency_type: 'incompatible' });
const source = (...all) => ({
  versions: async (id) => all.filter((x) => x.project_id === id),
  version: async (id) => all.find((x) => x.id === id) || null,
});
const must = (...ids) => ids.map((id) => ({ id, must: true }));
const F = { game: '1.20.1', loader: 'fabric' };
const picked = (p) => p.items.map((i) => i.version.id).sort();

test('Minecraft versions sort numerically, across numbering schemes', () => {
  assert.deepEqual(['1.9', '26.1', '1.21', '1.20.1', '1.21.10'].sort(compareGame),
    ['1.9', '1.20.1', '1.21', '1.21.10', '26.1']);
});

test('ranks the target every mod shares above newer partial ones', async () => {
  const s = source(v('a@1', ['1.20.1', '1.21.1'], ['fabric']), v('b@1', ['1.20.1'], ['fabric', 'forge']));
  const r = await rank(must('a', 'b'), s);
  assert.deepEqual(r.map((p) => [p.key, p.total]),
    [['1.20.1-fabric', 2], ['1.21.1-fabric', 1], ['1.20.1-forge', 1]]);
});

test('prefers stable builds, then newest', async () => {
  const s = source(v('a@1', ['1.20.1'], ['fabric']), v('a@2', ['1.20.1'], ['fabric']), v('a@3', ['1.20.1'], ['fabric'], [], 'beta'));
  assert.deepEqual(picked(await plan(must('a'), F, s)), ['a@2']);
});

test('adds transitive dependencies and records what needs them', async () => {
  const s = source(v('a@1', ['1.20.1'], ['fabric'], [needs('lib')]), v('lib@1', ['1.20.1'], ['fabric'], [needs('core')]), v('core@1', ['1.20.1'], ['fabric']));
  const p = await plan(must('a'), F, s);
  assert.deepEqual(picked(p), ['a@1', 'core@1', 'lib@1']);
  const core = p.items.find((i) => i.id === 'core');
  assert.equal(core.dependency, true);
  assert.deepEqual(core.neededBy, ['lib']);
});

test('dependency cycles terminate', async () => {
  const s = source(v('a@1', ['1.20.1'], ['fabric'], [needs('b')]), v('b@1', ['1.20.1'], ['fabric'], [needs('a')]));
  assert.deepEqual(picked(await plan(must('a'), F, s)), ['a@1', 'b@1']);
});

test('dependency given only by version id is looked up', async () => {
  const s = source(v('a@1', ['1.20.1'], ['fabric'], [needs(null, 'lib@1')]), v('lib@1', ['1.20.1'], ['fabric']));
  assert.deepEqual(picked(await plan(must('a'), F, s)), ['a@1', 'lib@1']);
});

test('missing dependency leaves the mod out and lowers the rank', async () => {
  const s = source(v('a@1', ['1.20.1', '1.21.1'], ['fabric'], [needs('lib')]), v('lib@1', ['1.20.1'], ['fabric']));
  const r = await rank(must('a'), s);
  assert.equal(r[0].key, '1.20.1-fabric');
  assert.deepEqual(r[1].leftOut.get('a'), { type: 'missing-dependency', id: 'a', other: 'lib' });
});

test('incompatibility declared by either side drops the nice-to-have', async () => {
  for (const [da, db] of [[[breaks('b')], []], [[], [breaks('a')]]]) {
    const s = source(v('a@1', ['1.20.1'], ['fabric'], da), v('b@1', ['1.20.1'], ['fabric'], db));
    const p = await plan([{ id: 'a', must: false }, { id: 'b', must: true }], F, s);
    assert.deepEqual(picked(p), ['b@1']);
    assert.equal(p.leftOut.get('a').type, 'incompatible');
  }
});

test('falls back to an older build to avoid a version-specific conflict', async () => {
  const s = source(v('b@1', ['1.20.1'], ['fabric']), v('b@2', ['1.20.1'], ['fabric']), v('a@1', ['1.20.1'], ['fabric'], [breaks('b', 'b@2')]));
  assert.deepEqual(picked(await plan(must('a', 'b'), F, s)), ['a@1', 'b@1']);
});

test('linked dependency build is a minimum: newer is fine, older is not', async () => {
  const lib1 = v('lib@1', ['1.20.1'], ['fabric']);
  const lib2 = v('lib@2', ['1.20.1'], ['fabric'], [], 'beta');
  const older = source(lib1, lib2, v('a@1', ['1.20.1'], ['fabric'], [needs('lib', 'lib@2')]));
  assert.deepEqual(picked(await plan(must('lib', 'a'), F, older)), ['a@1', 'lib@2']);
  const lib3 = v('lib@3', ['1.20.1'], ['fabric']);
  const newer = source(lib1, lib3, v('a@1', ['1.20.1'], ['fabric'], [needs('lib', 'lib@1')]));
  assert.deepEqual(picked(await plan(must('a'), F, newer)), ['a@1', 'lib@3']);
});

test('Quilt runs Fabric builds but is only offered when asked or better', async () => {
  const s = source(v('a@1', ['1.20.1'], ['fabric']));
  assert.deepEqual((await rank(must('a'), s)).map((p) => p.key), ['1.20.1-fabric']);
  assert.deepEqual((await rank(must('a'), s, { loader: 'quilt' })).map((p) => p.key), ['1.20.1-quilt']);
});

test('unsatisfiable conflicts between mods with many builds finish quickly', async () => {
  const all = [];
  for (const id of ['a', 'b', 'c', 'd']) for (let i = 0; i < 40; i++) all.push(v(`${id}@${i}`, ['1.20.1'], ['fabric'], id === 'd' ? [breaks('a')] : []));
  const p = await plan(must('a', 'b', 'c', 'd'), F, source(...all));
  assert.equal(p.total, 3);
  assert.equal(p.leftOut.get('d').type, 'incompatible');
});

test('near-identical versions do not crowd out a different trade-off', async () => {
  const recent = Array.from({ length: 12 }, (_, i) => `1.21.${i + 1}`);
  const s = source(v('a@1', [...recent, '1.20.1'], ['fabric', 'forge']), v('b@1', recent, ['fabric']), v('c@1', ['1.20.1'], ['forge']));
  const keys = (await rank(must('a', 'b', 'c'), s)).map((p) => p.key);
  assert.deepEqual(keys.slice(0, 4), ['1.21.12-fabric', '1.21.11-fabric', '1.21.10-fabric', '1.20.1-forge']);
});
