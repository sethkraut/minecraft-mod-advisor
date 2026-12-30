// Compatibility logic. No DOM and no network: callers supply a `source` with
//   versions(projectId) -> Promise<Version[]>   every build of a project
//   version(versionId)  -> Promise<Version|null>
// where Version is the shape returned by Modrinth's v2 API.
// Loaded as a plain script by index.html and via require() by the tests.
(function (root) {
  'use strict';

  // Loaders in tie-break order, with the build types each can run.
  // Quilt can load most Fabric mods.
  const LOADERS = {
    fabric: ['fabric'],
    neoforge: ['neoforge'],
    forge: ['forge'],
    quilt: ['quilt', 'fabric'],
  };
  const CHANNEL = { release: 0, beta: 1, alpha: 2 };
  const MAX_STEPS = 3000; // bounds backtracking on pathological inputs
  const MAX_PLANS = 60;   // targets fully planned per ranking

  const isRelease = (game) => /^\d+(\.\d+)+$/.test(game);

  function compareGame(a, b) {
    const x = a.split('.').map(Number), y = b.split('.').map(Number);
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      const d = (x[i] || 0) - (y[i] || 0);
      if (d) return d;
    }
    return 0;
  }

  const targetKey = (t) => `${t.game}-${t.loader}`;
  const time = (v) => Date.parse(v.date_published);

  // Builds usable on a target, best first: native loader, then most stable, then newest.
  function buildsFor(versions, target) {
    const accepted = LOADERS[target.loader];
    const native = (v) => (v.loaders.includes(target.loader) ? 0 : 1);
    const channel = (v) => CHANNEL[v.version_type] ?? 2;
    return versions
      .filter((v) => v.game_versions.includes(target.game) && v.loaders.some((l) => accepted.includes(l)))
      .sort((a, b) => native(a) - native(b) || channel(a) - channel(b) || time(b) - time(a));
  }

  // Required dependencies as { id, pin }. `pin` is the exact build the author linked.
  async function requirements(version, source) {
    const out = [];
    for (const d of version.dependencies || []) {
      if (d.dependency_type !== 'required') continue;
      let id = d.project_id;
      if (!id && d.version_id) id = (await source.version(d.version_id))?.project_id;
      if (id && id !== version.project_id) out.push({ id, pin: d.version_id || null });
    }
    return out;
  }

  // Requirements that name only a file hosted elsewhere; they can't be resolved here.
  const externalFiles = (version) => (version.dependencies || [])
    .filter((d) => d.dependency_type === 'required' && !d.project_id && !d.version_id && d.file_name)
    .map((d) => d.file_name);

  const declaresIncompatible = (a, b) => (a.dependencies || []).some((d) =>
    d.dependency_type === 'incompatible' &&
    (d.version_id ? d.version_id === b.id : d.project_id === b.project_id));

  // Finds one build per project so that all roots and their dependencies coexist.
  // Returns { picks: Map(projectId -> Version) } or { reason }.
  async function solve(rootIds, target, source) {
    const builds = async (id) => buildsFor(await source.versions(id), target);
    let reason = null; // first obstacle met, i.e. the one blocking the preferred builds
    let steps = 0;
    const fail = (r) => { reason = reason || r; };

    // An author's linked dependency build is treated as a minimum, not an exact match:
    // most links simply name whatever was current when the mod was uploaded.
    async function tooOld(needs, dep) {
      if (!needs.pin || needs.pin === dep.id) return false;
      const pinned = (await builds(dep.project_id)).find((v) => v.id === needs.pin);
      return !!pinned && time(dep) < time(pinned);
    }

    async function clash(candidate, needs, chosen) {
      for (const { version: other, needs: otherNeeds } of chosen.values()) {
        if (declaresIncompatible(candidate, other) || declaresIncompatible(other, candidate)) {
          return { type: 'incompatible', id: candidate.project_id, other: other.project_id };
        }
        for (const [need, dep, owner] of [
          [needs.find((n) => n.id === other.project_id), other, candidate],
          [otherNeeds.find((n) => n.id === candidate.project_id), candidate, other],
        ]) {
          if (need && await tooOld(need, dep)) {
            return { type: 'needs-newer', id: owner.project_id, other: dep.project_id };
          }
        }
      }
      return null;
    }

    async function step(queue, chosen) {
      while (queue.length && chosen.has(queue[0])) queue = queue.slice(1);
      if (!queue.length) return chosen;
      const [id, ...rest] = queue;
      for (const version of await builds(id)) {
        if (++steps > MAX_STEPS) return null;
        const needs = await requirements(version, source);
        let missing = null;
        for (const n of needs) if (!(await builds(n.id)).length) { missing = n.id; break; }
        if (missing) { fail({ type: 'missing-dependency', id, other: missing }); continue; }
        const problem = await clash(version, needs, chosen);
        if (problem) { fail(problem); continue; }
        const next = new Map(chosen).set(id, { version, needs });
        const done = await step([...rest, ...needs.map((n) => n.id)], next);
        if (done) return done;
      }
      return null;
    }

    for (const id of rootIds) {
      if (!(await builds(id)).length) return { reason: { type: 'no-build', id } };
    }
    const done = await step(rootIds, new Map());
    if (!done) return { reason: reason || { type: 'no-combination', id: rootIds[rootIds.length - 1] } };
    return { picks: new Map([...done].map(([id, c]) => [id, c.version])) };
  }

  // Fits as many of `mods` ({ id, must }) as possible, must-haves first. A mod that
  // cannot join those already accepted is left out with the reason.
  async function plan(mods, target, source) {
    const ordered = [...mods.filter((m) => m.must), ...mods.filter((m) => !m.must)];
    const accepted = [];
    const leftOut = new Map();
    let picks = new Map();
    for (const m of ordered) {
      const r = await solve([...accepted, m.id], target, source);
      if (r.picks) { accepted.push(m.id); picks = r.picks; } else leftOut.set(m.id, r.reason);
    }
    const neededBy = new Map();
    for (const [id, version] of picks) {
      for (const n of await requirements(version, source)) {
        neededBy.set(n.id, [...(neededBy.get(n.id) || []), id]);
      }
    }
    const items = [...picks].map(([id, version]) => ({
      id, version,
      dependency: !accepted.includes(id),
      neededBy: neededBy.get(id) || [],
      external: externalFiles(version),
    }));
    const must = ordered.filter((m) => m.must && accepted.includes(m.id)).length;
    return { target, key: targetKey(target), items, leftOut, must, total: accepted.length };
  }

  const byScore = (a, b) => b.must - a.must || b.total - a.total ||
    compareGame(b.target.game, a.target.game) ||
    Object.keys(LOADERS).indexOf(a.target.loader) - Object.keys(LOADERS).indexOf(b.target.loader);

  // Keeps at most three plans per loader that leave out the same mods, so a run of
  // near-identical versions doesn't hide setups that make a different trade-off.
  function varied(plans) {
    const count = new Map();
    return plans.filter((p) => {
      if (!p.leftOut.size) return true;
      const k = [p.target.loader, ...[...p.leftOut.keys()].sort()].join(' ');
      count.set(k, (count.get(k) || 0) + 1);
      return count.get(k) <= 3;
    });
  }

  // Best Minecraft version + loader combinations, each with its full plan.
  async function rank(mods, source, { game = '', loader = '', limit = 8 } = {}) {
    if (!mods.length) return [];
    const lists = await Promise.all(mods.map((m) => source.versions(m.id)));
    // Count direct support first; it's cheap and an upper bound on what a plan can fit.
    const support = new Map();
    lists.forEach((versions, i) => {
      const seen = new Set();
      for (const v of versions) for (const g of v.game_versions) {
        if (game ? g !== game : !isRelease(g)) continue;
        for (const l of Object.keys(LOADERS)) {
          if ((!loader || l === loader) && LOADERS[l].some((x) => v.loaders.includes(x))) seen.add(`${g} ${l}`);
        }
      }
      for (const k of seen) {
        const [g, l] = k.split(' ');
        const s = support.get(k) || { target: { game: g, loader: l }, must: 0, total: 0 };
        s.total++;
        if (mods[i].must) s.must++;
        support.set(k, s);
      }
    });
    const bounds = [...support.values()].filter((s) => {
      // Quilt mirrors Fabric, so only offer it unasked when it fits more mods.
      if (loader || s.target.loader !== 'quilt') return true;
      const fabric = support.get(`${s.target.game} fabric`);
      return !fabric || s.total > fabric.total;
    }).sort(byScore);

    const plans = [];
    let shown = [];
    for (const bound of bounds) {
      if (plans.length >= MAX_PLANS) break;
      if (shown.length === limit && byScore(shown[limit - 1], bound) <= 0) break;
      plans.push(await plan(mods, bound.target, source));
      shown = varied(plans.sort(byScore)).slice(0, limit);
    }
    return shown;
  }

  const api = { LOADERS, isRelease, compareGame, targetKey, buildsFor, solve, plan, rank };
  if (typeof module !== 'undefined') module.exports = api; else root.Resolver = api;
})(globalThis);
