const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { pickLoader, buildIndex, packBytes } = require('../mrpack.js');

const game = (id, ...loaders) => ({ id, stable: true, loaders: loaders.map((l) => ({ id: l })) });
const file = (filename, primary = true) => ({ filename, primary, url: `https://cdn.modrinth.com/${filename}`, size: 7, hashes: { sha1: 'a', sha512: 'b' } });
const plan = (...files) => ({ target: { game: '1.20.1', loader: 'fabric' }, items: [{ id: 'x', version: { files } }] });

test('picks the newest finished loader for the game version', () => {
  const m = { gameVersions: [game('1.21.1', '21.1.9', '21.1.100', '21.1.101-beta'), game('1.20.1', '1.20.1-47.1.5')] };
  assert.equal(pickLoader(m, '1.21.1'), '21.1.100');
  assert.equal(pickLoader(m, '1.20.1'), '47.1.5');
  assert.equal(pickLoader(m, '1.19'), null);
});

test('uses the loaders shared by every game version, but only for known ones', () => {
  const m = { gameVersions: [game('${modrinth.gameVersion}', '0.16.2', '0.16.14'), game('1.20.1')] };
  assert.equal(pickLoader(m, '1.20.1'), '0.16.14');
  assert.equal(pickLoader(m, '9.9'), null);
});

test('uses the loaders of the version group a game version belongs to', () => {
  const m = {
    gameVersions: [{ ...game('1.20.1'), versionGroup: 'v1' }, { ...game('26.4'), versionGroup: 'v2' }],
    versionGroups: [game('v1', '0.31.0-beta.6', '0.30.2'), game('v2', '0.31.0-beta.6')],
  };
  assert.equal(pickLoader(m, '1.20.1'), '0.30.2');
  assert.equal(pickLoader(m, '26.4'), '0.31.0-beta.6');
});

test('falls back to a beta loader when nothing else exists', () => {
  assert.equal(pickLoader({ gameVersions: [game('26.1', '26.1.0.1-beta', '26.1.0.2-beta')] }, '26.1'), '26.1.0.2-beta');
});

test('index lists the primary file, sides and loader', () => {
  const i = buildIndex(plan(file('src.jar', false), file('x.jar')), '0.16.14', () => ({ client_side: 'required', server_side: 'unsupported' }), 'My plan');
  assert.deepEqual(i.dependencies, { minecraft: '1.20.1', 'fabric-loader': '0.16.14' });
  assert.deepEqual(i.files, [{
    path: 'mods/x.jar', hashes: { sha1: 'a', sha512: 'b' }, env: { client: 'required', server: 'unsupported' },
    downloads: ['https://cdn.modrinth.com/x.jar'], fileSize: 7,
  }]);
});

test('sides are omitted when unknown, and filenames stay inside mods/', () => {
  const [f] = buildIndex(plan(file('../../x.jar')), '1', () => ({ client_side: 'unknown', server_side: 'required' }), 'n').files;
  assert.equal(f.env, undefined);
  assert.equal(f.path, 'mods/.._.._x.jar');
});

test('a mod without a file is an error, not a silent omission', () => {
  assert.throws(() => buildIndex(plan(), '1', () => ({ title: 'Thing' }), 'n'), /Thing has no file/);
});

test('zip checksum matches its contents', () => {
  const bytes = Buffer.from(packBytes({ name: 'Plän' }));
  const start = 30 + bytes.readUInt16LE(26);
  const data = bytes.subarray(start, start + bytes.readUInt32LE(18));
  assert.deepEqual(JSON.parse(data), { name: 'Plän' });
  assert.equal(bytes.readUInt32LE(14), zlib.crc32(data));
});
