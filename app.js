(function () {
  'use strict';
  const { rank, compareGame, isRelease, targetKey } = globalThis.Resolver;
  const { primaryFile, pickLoader, buildIndex, packBytes } = globalThis.Mrpack;
  const API = 'https://api.modrinth.com/v2';
  const LOADER_API = 'https://launcher-meta.modrinth.com';
  const LOADER_PATHS = { fabric: 'fabric/v0', quilt: 'quilt/v1', forge: 'forge/v0', neoforge: 'neo/v0' };
  const STORE = 'mod-advisor';
  const LOADER_NAMES = { fabric: 'Fabric', neoforge: 'NeoForge', forge: 'Forge', quilt: 'Quilt' };
  const $ = (id) => document.getElementById(id);

  // Builds an element. Children are inserted as text or nodes, never as markup.
  function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children.filter((c) => c != null));
    return node;
  }

  // ---- Modrinth ----

  const get = (path, params = {}) => {
    const query = new URLSearchParams(Object.entries(params)
      .map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
    return getJson(`${API}${path}?${query}`);
  };
  async function getJson(url) {
    let res;
    try { res = await fetch(url); } catch {
      throw new Error("Couldn't reach Modrinth. Check your connection and try again.");
    }
    if (res.status === 404) return null;
    if (res.status === 429) throw new Error('Modrinth is limiting requests. Wait a minute and try again.');
    if (!res.ok) throw new Error(`Modrinth returned an error (${res.status}). Try again shortly.`);
    return res.json();
  }

  // Remembers successful lookups for the life of the page; failures can be retried.
  function memo(load) {
    const cache = new Map();
    return (id) => {
      if (!cache.has(id)) {
        const p = load(id);
        p.catch(() => cache.delete(id));
        cache.set(id, p);
      }
      return cache.get(id);
    };
  }
  const source = {
    versions: memo(async (id) => (await get(`/project/${encodeURIComponent(id)}/version`, { include_changelog: 'false' })) || []),
    version: memo((id) => get(`/version/${encodeURIComponent(id)}`)),
  };
  const loaderManifest = memo((loader) => getJson(`${LOADER_API}/${LOADER_PATHS[loader]}/manifest.json`));

  const projects = new Map(); // id -> { id, slug, title, description, icon_url, client_side, server_side }
  const remember = (p) => projects.set(p.id, p);
  async function loadProjects(ids) {
    const missing = [...new Set(ids)].filter((id) => !projects.has(id));
    for (let i = 0; i < missing.length; i += 100) {
      for (const p of (await get('/projects', { ids: missing.slice(i, i + 100) })) || []) remember(p);
    }
  }
  const title = (id) => projects.get(id)?.title || id;
  const page = (id) => `https://modrinth.com/project/${encodeURIComponent(projects.get(id)?.slug || id)}`;

  // ---- State: kept in localStorage, and shareable through the URL hash ----

  const state = { mods: [], game: '', loader: '', target: '' };

  function encode() {
    const p = new URLSearchParams();
    p.set('mods', state.mods.map((m) => m.id + (m.must ? '' : '~')).join(','));
    for (const k of ['game', 'loader', 'target']) if (state[k]) p.set(k, state[k]);
    return p.toString();
  }
  function decode(text) {
    const p = new URLSearchParams(text);
    const seen = new Set();
    state.mods = (p.get('mods') || '').split(',')
      .map((s) => ({ id: s.replace(/~$/, ''), must: !s.endsWith('~') }))
      .filter((m) => /^[\w-]+$/.test(m.id) && !seen.has(m.id) && seen.add(m.id));
    state.game = p.get('game') || '';
    state.loader = LOADER_NAMES[p.get('loader')] ? p.get('loader') : '';
    state.target = p.get('target') || '';
  }
  function save() {
    try { localStorage.setItem(STORE, encode()); } catch { /* storage unavailable */ }
    // An opened share link stops applying once the plan is edited.
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  }

  function changed() { save(); renderMine(); renderResults(); refresh(); }

  // ---- Search ----

  let hits = [];
  let searchRun = 0;
  async function search() {
    const run = ++searchRun;
    const query = $('search').value.trim();
    const facets = [['project_type:mod']];
    if (state.game) facets.push([`versions:${state.game}`]);
    if (state.loader) facets.push(globalThis.Resolver.LOADERS[state.loader].map((l) => `categories:${l}`));
    note('search-note', 'Searching…');
    try {
      const found = await get('/search', { query, facets, limit: '15', index: query ? 'relevance' : 'downloads' });
      if (run !== searchRun) return;
      hits = (found?.hits || []).map((h) => ({ ...h, id: h.project_id }));
      hits.forEach(remember);
      const filter = [state.game, LOADER_NAMES[state.loader]].filter(Boolean).join(' ');
      note('search-note', !hits.length ? `No mods match${filter ? ` for ${filter}` : ''}. Try another spelling.`
        : `${query ? 'Best matches' : 'Most downloaded'}${filter ? ` for ${filter}` : ''}`);
      renderResults();
    } catch (e) {
      if (run === searchRun) note('search-note', e.message, search);
    }
  }

  // Shows a status line; with `retry` it is an error offering another attempt.
  function note(id, text, retry) {
    $(id).className = retry ? 'note error' : 'note';
    $(id).replaceChildren(text, ...(retry ? [' ', el('button', { type: 'button', onclick: retry }, 'Try again')] : []));
  }

  // ---- Lists ----

  function modRow(id, ...controls) {
    const p = projects.get(id) || {};
    const icon = p.icon_url ? el('img', { src: p.icon_url, alt: '', loading: 'lazy' }) : el('div', { className: 'blank' });
    return el('li', {}, icon, el('div', { className: 'text' },
      el('a', { href: page(id), target: '_blank', rel: 'noopener' }, title(id)),
      el('span', {}, p.description || '')), ...controls);
  }

  function renderResults() {
    $('results').replaceChildren(...hits.map(({ id }) => {
      const has = state.mods.some((m) => m.id === id);
      const button = el('button', { type: 'button', disabled: has, onclick: () => {
        state.mods.push({ id, must: true });
        changed();
      } }, has ? 'Added' : 'Add');
      button.setAttribute('aria-label', `${has ? 'Added' : 'Add'} ${title(id)}`);
      return modRow(id, button);
    }));
  }

  function renderMine() {
    $('share').hidden = $('clear').hidden = !state.mods.length;
    $('mine').replaceChildren(...state.mods.map((m) => {
      const want = el('select', { onchange: () => { m.must = want.value === 'must'; changed(); } },
        el('option', { value: 'must' }, 'Must have'), el('option', { value: 'nice' }, 'Nice to have'));
      want.value = m.must ? 'must' : 'nice';
      want.setAttribute('aria-label', `Priority of ${title(m.id)}`);
      const remove = el('button', { type: 'button', title: 'Remove', onclick: () => {
        state.mods = state.mods.filter((x) => x !== m);
        changed();
      } }, '✕');
      remove.setAttribute('aria-label', `Remove ${title(m.id)}`);
      return modRow(m.id, want, remove);
    }));
  }

  // ---- Compatibility ----

  function explain(r) {
    const a = title(r.id), b = title(r.other);
    switch (r.type) {
      case 'no-build': return `${a} has no build for this version and loader.`;
      case 'missing-dependency': return `${a} needs ${b}, which has no build for this version and loader.`;
      case 'incompatible': return `${a} and ${b} are declared incompatible.`;
      case 'needs-newer': return `${a} needs a newer build of ${b} than the rest of the set allows.`;
      default: return `No combination of builds fits ${a} in with the rest.`;
    }
  }
  const SHORT = { 'no-build': 'No build', 'missing-dependency': 'Missing library', incompatible: 'Conflict' };
  const targetName = (t) => `${t.game} ${LOADER_NAMES[t.loader]}`;

  let plans = [];
  let refreshRun = 0;
  async function refresh() {
    const run = ++refreshRun;
    const stale = () => run !== refreshRun;
    if (!state.mods.length) {
      plans = [];
      note('fit-note', 'Add a mod to see where it runs.');
      renderGames([]);
      return renderPlans();
    }
    note('fit-note', 'Checking versions and dependencies…');
    $('matrix').classList.add('busy');
    $('plan').classList.add('busy');
    const mods = state.mods.map((m) => ({ ...m }));
    try {
      await loadProjects(mods.map((m) => m.id));
      if (stale()) return;
      renderMine();
      const lists = await Promise.all(mods.map((m) => source.versions(m.id)));
      if (stale()) return;
      renderGames(lists.flat().flatMap((v) => v.game_versions));
      const found = await rank(mods, source, { game: state.game, loader: state.loader });
      await loadProjects(found.flatMap((p) => [...p.items.map((i) => i.id),
        ...[...p.leftOut.values()].flatMap((r) => [r.id, r.other].filter(Boolean))]));
      if (stale()) return;
      plans = found;
      if (!plans.length) note('fit-note', 'None of your mods have a build for this choice. Set Minecraft or Loader to Any.');
      else if (plans[0].total === mods.length) note('fit-note', `All ${mods.length} of your mods can run together on ${targetName(plans[0].target)}. Pick a column to see its files.`);
      else note('fit-note', `No setup runs all ${mods.length}. The best fits ${plans[0].total}, on ${targetName(plans[0].target)}. Pick a column to see its files.`);
      renderPlans();
    } catch (e) {
      if (stale()) return;
      plans = [];
      renderPlans();
      note('fit-note', e.message, refresh);
    }
  }

  function renderGames(all) {
    const games = new Set(all.filter(isRelease));
    if (state.game) games.add(state.game);
    $('game').replaceChildren(el('option', { value: '' }, 'Any'),
      ...[...games].sort((a, b) => (isRelease(a) && isRelease(b) ? compareGame(b, a) : 0)).map((g) => el('option', { value: g }, g)));
    $('game').value = state.game;
    $('loader').value = state.loader;
  }

  const current = () => plans.find((p) => p.key === state.target) || plans[0];

  function renderPlans() {
    $('matrix').classList.remove('busy');
    $('plan').classList.remove('busy');
    const chosen = current();
    $('plan').hidden = !chosen;
    if (!chosen) return $('matrix').replaceChildren();

    const on = (p) => (p === chosen ? ' on' : '');
    const head = el('tr', {}, el('td'), ...plans.map((p) => {
      const button = el('button', { type: 'button', onclick: () => {
        state.target = p.key;
        save();
        renderPlans();
        $('matrix').querySelector('[aria-pressed=true]').focus();
      } }, el('b', {}, p.target.game), LOADER_NAMES[p.target.loader], el('br'), `${p.total} of ${state.mods.length}`);
      button.setAttribute('aria-pressed', p === chosen);
      return el('th', { scope: 'col' }, button);
    }));
    const rows = state.mods.map((m) => el('tr', {}, el('th', { scope: 'row' }, title(m.id)), ...plans.map((p) => {
      const why = p.leftOut.get(m.id);
      return why ? el('td', { className: `no${on(p)}`, title: explain(why) }, SHORT[why.type] || "Doesn't fit")
        : el('td', { className: on(p).trim() }, 'Works');
    })));
    $('matrix').replaceChildren(el('thead', {}, head), el('tbody', {}, ...rows));

    $('h-plan').textContent = `Install list for ${targetName(chosen.target)}`;
    $('left-out').replaceChildren(...(chosen.leftOut.size ? [el('p', {}, 'Left out'),
      el('ul', {}, ...[...chosen.leftOut].map(([id, r]) => el('li', {}, r.id === id || r.other === id ? explain(r) : `${title(id)}: ${explain(r)}`)))] : []));
    $('files').hidden = $('copy').hidden = $('pack').hidden = $('pack-note').hidden = !chosen.items.length;
    note('pack-note', PACK_HELP);
    $('files').tBodies[0].replaceChildren(...sorted(chosen).map((i) => {
      const file = primaryFile(i.version);
      return el('tr', {},
        el('td', {}, el('a', { href: page(i.id), target: '_blank', rel: 'noopener' }, title(i.id))),
        el('td', {}, i.version.version_number, ...notes(i, chosen.target).map((n) => el('div', { className: 'tag' }, n))),
        el('td', {}, i.dependency ? `Needed by ${i.neededBy.map(title).join(', ')}` : 'Your pick'),
        el('td', {}, file ? el('a', { href: file.url }, file.filename) : 'No file listed'));
    }));
  }

  const sorted = (plan) => [...plan.items].sort((a, b) => a.dependency - b.dependency || title(a.id).localeCompare(title(b.id)));
  function notes(item, target) {
    const v = item.version;
    return [
      v.version_type !== 'release' && `${v.version_type === 'beta' ? 'Beta' : 'Alpha'} build`,
      !v.loaders.includes(target.loader) && `${LOADER_NAMES[v.loaders.find((l) => LOADER_NAMES[l])]} build, usually works on ${LOADER_NAMES[target.loader]}`,
      ...item.external.map((f) => `Also needs ${f}, not on Modrinth`),
    ].filter(Boolean);
  }

  function installList(plan) {
    const lines = sorted(plan).map((i) => {
      const extra = notes(i, plan.target);
      return `- ${title(i.id)} ${i.version.version_number}${extra.length ? ` (${extra.join('; ')})` : ''}: ${primaryFile(i.version)?.url || page(i.id)}`;
    });
    return `Minecraft ${targetName(plan.target)}\n\n${lines.join('\n')}\n`;
  }

  const PACK_HELP = 'The modpack is a .mrpack file. Import it in Prism Launcher or the Modrinth App to install the whole set, loader included.';

  async function downloadPack() {
    const plan = current();
    const stale = () => plan !== current();
    note('pack-note', 'Building modpack…');
    try {
      const manifest = await loaderManifest(plan.target.loader);
      if (stale()) return;
      const loader = manifest && pickLoader(manifest, plan.target.game);
      if (!loader) throw new Error(`Couldn't find a ${LOADER_NAMES[plan.target.loader]} version for Minecraft ${plan.target.game}.`);
      const index = buildIndex(plan, loader, (id) => projects.get(id), `Mod plan ${targetName(plan.target)}`);
      const url = URL.createObjectURL(new Blob([packBytes(index)], { type: 'application/x-modrinth-modpack+zip' }));
      el('a', { href: url, download: `mod-plan-${plan.key}.mrpack` }).click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      const extra = plan.items.flatMap((i) => i.external);
      note('pack-note', `Downloaded with ${LOADER_NAMES[plan.target.loader]} ${loader} and ${index.files.length} mods. ${
        extra.length ? `Add ${extra.join(', ')} yourself; it isn't on Modrinth.` : 'Import it in Prism Launcher or the Modrinth App.'}`);
    } catch (e) {
      if (!stale()) note('pack-note', e.message, downloadPack);
    }
  }

  async function copy(button, text) {
    const label = button.dataset.label ||= button.textContent;
    try {
      await navigator.clipboard.writeText(text);
      button.textContent = 'Copied';
      setTimeout(() => { button.textContent = label; }, 1500);
    } catch {
      prompt('Copy this:', text);
    }
  }

  // ---- Wiring ----

  let typing;
  $('search').addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(search, 250); });
  for (const k of ['game', 'loader']) {
    $(k).addEventListener('change', () => { state[k] = $(k).value; state.target = ''; save(); refresh(); search(); });
  }
  $('clear').addEventListener('click', () => {
    if (!confirm('Remove all mods from your plan?')) return;
    state.mods = [];
    state.target = '';
    changed();
  });
  $('share').addEventListener('click', () => {
    const chosen = current();
    if (chosen) state.target = targetKey(chosen.target);
    copy($('share'), `${location.href.split('#')[0]}#${encode()}`);
  });
  $('copy').addEventListener('click', () => copy($('copy'), installList(current())));
  $('pack').addEventListener('click', downloadPack);
  addEventListener('hashchange', start);

  function start() {
    let saved = '';
    try { saved = localStorage.getItem(STORE) || ''; } catch { /* storage unavailable */ }
    decode(location.hash.slice(1) || saved);
    renderMine();
    search();
    refresh();
  }
  start();
})();
