// Builds Modrinth modpack (.mrpack) files: a zip holding modrinth.index.json, which
// lists the files for a launcher to download. No DOM and no network.
// Loaded as a plain script by index.html and via require() by the tests.
(function (root) {
  'use strict';

  const LOADER_KEYS = { fabric: 'fabric-loader', quilt: 'quilt-loader', forge: 'forge', neoforge: 'neoforge' };
  // Launcher manifests list loaders per game version, or share them: v1 manifests through
  // named version groups, v0 ones through this pseudo-version that suits every game version.
  const ANY_GAME = '${modrinth.gameVersion}';

  const primaryFile = (version) => version.files.find((f) => f.primary) || version.files[0];

  function compareNumbers(a, b) {
    const x = a.match(/\d+/g) || [], y = b.match(/\d+/g) || [];
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      const d = (x[i] || 0) - (y[i] || 0);
      if (d) return d;
    }
    return 0;
  }

  // Newest loader version for a Minecraft version, preferring finished releases.
  // Returns null when the manifest has none.
  function pickLoader(manifest, game) {
    const entry = manifest.gameVersions.find((g) => g.id === game);
    if (!entry) return null;
    const shared = entry.versionGroup
      ? manifest.versionGroups.find((g) => g.id === entry.versionGroup)
      : manifest.gameVersions.find((g) => g.id === ANY_GAME);
    const ids = (entry.loaders.length ? entry.loaders : shared?.loaders || [])
      .map((l) => (l.id.startsWith(`${game}-`) ? l.id.slice(game.length + 1) : l.id));
    const unfinished = (id) => /alpha|beta|pre|rc/i.test(id);
    return ids.sort((a, b) => unfinished(a) - unfinished(b) || compareNumbers(b, a))[0] || null;
  }

  // Which sides a mod runs on, or undefined when its author hasn't said.
  function env(project) {
    const known = ['required', 'optional', 'unsupported'];
    if (!known.includes(project?.client_side) || !known.includes(project?.server_side)) return undefined;
    return { client: project.client_side, server: project.server_side };
  }

  // The modrinth.index.json contents for a plan from Resolver.plan.
  function buildIndex(plan, loaderVersion, projectOf, name) {
    return {
      formatVersion: 1,
      game: 'minecraft',
      versionId: '1.0.0',
      name,
      files: plan.items.map(({ id, version }) => {
        const file = primaryFile(version);
        if (!file) throw new Error(`${projectOf(id)?.title || id} has no file to download, so the modpack can't include it.`);
        return {
          path: `mods/${file.filename.replace(/[\\/]/g, '_')}`,
          hashes: { sha1: file.hashes.sha1, sha512: file.hashes.sha512 },
          env: env(projectOf(id)),
          downloads: [file.url],
          fileSize: file.size,
        };
      }),
      dependencies: { minecraft: plan.target.game, [LOADER_KEYS[plan.target.loader]]: loaderVersion },
    };
  }

  function crc32(bytes) {
    let crc = ~0;
    for (const b of bytes) {
      crc ^= b;
      for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    return ~crc >>> 0;
  }

  // An uncompressed zip with a single file in it.
  function zipOne(name, text) {
    const encode = (s) => new TextEncoder().encode(s);
    const file = encode(name), data = encode(text), crc = crc32(data);
    const out = new Uint8Array(30 + file.length + data.length + 46 + file.length + 22);
    const view = new DataView(out.buffer);
    let at = 0;
    const u16 = (...ns) => ns.forEach((n) => { view.setUint16(at, n, true); at += 2; });
    const u32 = (...ns) => ns.forEach((n) => { view.setUint32(at, n, true); at += 4; });
    const raw = (b) => { out.set(b, at); at += b.length; };
    // Shared by both headers: version, UTF-8 flag, stored, 1980-01-01, crc, sizes, name length, no extra
    const meta = () => { u16(20, 0x800, 0, 0, 0x21); u32(crc, data.length, data.length); u16(file.length, 0); };

    u32(0x04034b50); meta(); raw(file); raw(data);
    const directory = at;
    u32(0x02014b50); u16(20); meta(); u16(0, 0, 0); u32(0, 0); raw(file);
    const size = at - directory;
    u32(0x06054b50); u16(0, 0, 1, 1); u32(size, directory); u16(0);
    return out;
  }

  const packBytes = (index) => zipOne('modrinth.index.json', JSON.stringify(index, null, 2));

  const api = { primaryFile, pickLoader, buildIndex, packBytes };
  if (typeof module !== 'undefined') module.exports = api; else root.Mrpack = api;
})(globalThis);
