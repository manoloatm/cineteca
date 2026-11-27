'use strict';
/* =====================================================================
   CineTeca — catálogo TMDB + marcas + recomendaciones con IA
   Datos: localStorage (+ sincronización opcional con un repo privado de GitHub)
   ===================================================================== */

/* ---------- Utilidades ---------- */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const yearOf = m => (m?.release_date || '').slice(0, 4);
const today = () => new Date().toISOString().slice(0, 10);

function toast(msg, type = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.textContent = msg;
  $('#toasts').append(el);
  setTimeout(() => el.classList.add('out'), type === 'error' ? 4500 : 2400);
  setTimeout(() => el.remove(), type === 'error' ? 4900 : 2800);
}

/* ---------- Persistencia local ---------- */
const LS_SETTINGS = 'cineteca.settings', LS_MARKS = 'cineteca.marks', LS_GH = 'cineteca.github';
function readLS(k, def) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : def; } catch { return def; } }
function writeLS(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { toast('No se pudo guardar en el navegador: ' + e.message, 'error'); } }

const DEFAULT_SETTINGS = { tmdbKey: '', provider: 'anthropic', models: {}, keys: {}, ollamaUrl: 'http://localhost:11434', hideSeen: false, hideDisliked: true, updated: 0 };
const settings = Object.assign(structuredClone(DEFAULT_SETTINGS), readLS(LS_SETTINGS, {}));
settings.models ||= {}; settings.keys ||= {};
let marks = readLS(LS_MARKS, {});

function saveSettings(touch = true) { if (touch) settings.updated = Date.now(); writeLS(LS_SETTINGS, settings); if (touch) scheduleSync(); }
function saveMarks(touch = true) { writeLS(LS_MARKS, marks); if (touch) scheduleSync(); }

/* ---------- Proveedores de IA ---------- */
const PROVIDERS = {
  anthropic: { label: 'Claude (Anthropic)', defaultModel: 'claude-sonnet-5-5', presets: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'], keyUrl: 'https://console.anthropic.com/settings/keys' },
  openai: { label: 'ChatGPT (OpenAI)', defaultModel: 'gpt-5-mini', presets: ['gpt-5', 'gpt-5-mini', 'gpt-4.1', 'gpt-4o-mini'], keyUrl: 'https://platform.openai.com/api-keys' },
  gemini: { label: 'Gemini (Google)', defaultModel: 'gemini-2.5-flash', presets: ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'], keyUrl: 'https://aistudio.google.com/apikey' },
  openrouter: { label: 'OpenRouter (muchos modelos)', defaultModel: 'openai/gpt-5-mini', presets: ['anthropic/claude-sonnet-4.5', 'google/gemini-2.5-flash', 'openai/gpt-5-mini', 'deepseek/deepseek-chat', 'meta-llama/llama-3.3-70b-instruct', 'mistralai/mistral-large'], keyUrl: 'https://openrouter.ai/keys' },
  ollama: { label: 'Ollama (local, sin clave)', defaultModel: 'llama3.1', presets: ['llama3.1', 'qwen2.5', 'mistral', 'gemma2'], keyUrl: null },
};
const modelsCache = {};
const getModel = p => settings.models[p] || PROVIDERS[p].defaultModel;
const modelStatus = {};
/** Carga (una vez) la lista de modelos de la cuenta del usuario para ese proveedor. */
async function ensureModels(p, force = false) {
  if (!force && (modelsCache[p] || modelStatus[p] === 'loading')) return;
  if (p !== 'ollama' && p !== 'openrouter' && !(settings.keys[p] || '').trim()) {
    modelStatus[p] = 'Añade tu API key para ver todos los modelos de tu cuenta.';
    return;
  }
  modelStatus[p] = 'loading';
  try { await listModels(p); modelStatus[p] = ''; }
  catch (e) { modelStatus[p] = '⚠️ No se pudo cargar la lista: ' + e.message; }
}

/** Campo de modelo con autocompletar: filtra por las letras escritas (varias palabras = todas deben aparecer). */
function modelPicker(input, box, getP, onCommit) {
  let items = [], sel = -1, typed = false, committed = input.value;
  const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const close = () => { box.classList.remove('open'); box.innerHTML = ''; sel = -1; };
  const render = () => {
    const p = getP();
    const toks = (typed ? input.value : '').trim().toLowerCase().split(/\s+/).filter(Boolean);
    const loaded = modelsCache[p] || [];
    const all = [...new Set([...loaded, ...PROVIDERS[p].presets])];
    items = all.filter(id => toks.every(t => id.toLowerCase().includes(t)));
    if (toks.length) items.sort((a, b) => b.toLowerCase().startsWith(toks[0]) - a.toLowerCase().startsWith(toks[0]));
    const total = items.length;
    items = items.slice(0, 100);
    if (sel >= items.length) sel = items.length - 1;
    const re = toks.length ? new RegExp(toks.map(escRe).join('|'), 'gi') : null;
    const st = modelStatus[p];
    const head = st === 'loading' ? '<span class="spin sm"></span> Cargando los modelos de tu cuenta…'
      : st ? esc(st)
        : loaded.length ? (toks.length ? `${total} de ${all.length} modelos` : `${all.length} modelos · escribe para filtrar`) : '';
    const cur = getModel(p);
    box.innerHTML = (head ? `<div class="ac-head">${head}</div>` : '') + (items.length
      ? items.map((id, i) => `<div class="ac-item model ${i === sel ? 'sel' : ''}" data-i="${i}"><span class="mid">${re ? esc(id).replace(re, m => `<mark>${m}</mark>`) : esc(id)}</span>${id === cur ? '<b class="cur">✓</b>' : ''}${!loaded.includes(id) ? '<small>sugerido</small>' : ''}</div>`).join('')
      : `<div class="ac-empty">Ningún modelo contiene «${esc(input.value.trim())}». Si existe, pulsa Enter para usarlo igualmente.</div>`);
    box.classList.add('open');
    box.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
  };
  const commit = v => {
    v = v.trim();
    if (!v) { input.value = committed || getModel(getP()); return; }
    input.value = v;
    if (v !== committed) { committed = v; onCommit(v); }
  };
  const pick = id => { commit(id); close(); input.blur(); };

  input.addEventListener('focus', async () => {
    // Se vacía el campo para escribir desde cero; el modelo actual queda como texto de ayuda.
    committed = input.value || committed; typed = false; sel = -1;
    input.placeholder = committed || 'Escribe para buscar…';
    input.value = '';
    const p = getP();
    const pr = ensureModels(p);
    render();
    await pr;
    if (document.activeElement === input && getP() === p) render();
  });
  input.addEventListener('input', () => { typed = true; sel = -1; render(); });
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); if (!box.classList.contains('open')) render(); sel = Math.min(sel + 1, items.length - 1); render(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(sel - 1, 0); render(); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      if (sel >= 0 && items[sel]) pick(items[sel]);
      else if (typed && items.length === 1) pick(items[0]);
      else { commit(input.value); close(); input.blur(); }
    } else if (e.key === 'Escape') { e.stopPropagation(); input.value = committed; close(); input.blur(); }
  });
  box.addEventListener('mousedown', e => {
    const el = e.target.closest('.ac-item');
    if (el) { e.preventDefault(); pick(items[+el.dataset.i]); }
  });
  input.addEventListener('blur', () => setTimeout(() => {
    if (document.activeElement === input) return;
    commit(input.value);
    close();
  }, 150));
  return { refresh: () => { if (document.activeElement === input) render(); } };
}
const providerOptions = sel => Object.entries(PROVIDERS).map(([k, v]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${esc(v.label)}</option>`).join('');

/* ---------- TMDB ---------- */
const TMDB = 'https://api.themoviedb.org/3';
const IMG = 'https://image.tmdb.org/t/p/';
let GENRES = [];
const genreName = id => GENRES.find(g => g.id === id)?.name || '';

async function tmdb(path, params = {}, key = settings.tmdbKey) {
  key = (key || '').trim();
  if (!key) throw new Error('Falta la clave de TMDB (Ajustes).');
  const url = new URL(TMDB + path);
  const bearer = key.length > 40; // token v4 (JWT) vs clave v3
  if (!bearer) url.searchParams.set('api_key', key);
  url.searchParams.set('language', 'es-ES');
  for (const [k, v] of Object.entries(params)) if (v !== '' && v != null) url.searchParams.set(k, v);
  const r = await fetch(url, { headers: bearer ? { Authorization: `Bearer ${key}`, accept: 'application/json' } : { accept: 'application/json' } });
  if (!r.ok) {
    let msg = r.statusText;
    try { msg = (await r.json()).status_message || msg; } catch { }
    throw new Error(`TMDB ${r.status}: ${msg}`);
  }
  return r.json();
}

const movieCache = new Map();
function lite(m) {
  return {
    id: m.id, title: m.title || m.original_title, original_title: m.original_title,
    poster_path: m.poster_path, release_date: m.release_date,
    genre_ids: m.genre_ids || (m.genres || []).map(g => g.id),
    vote_average: m.vote_average, vote_count: m.vote_count, popularity: m.popularity,
  };
}
function remember(list) { list.forEach(m => movieCache.set(m.id, lite(m))); return list; }
const getMovie = id => movieCache.get(id) || marks[id] || null;

/* ---------- Marcas ---------- */
const ACTIONS = [
  { key: 'seen', icon: '👁', label: 'Vista' },
  { key: 'like', icon: '👍', label: 'Me gusta' },
  { key: 'dislike', icon: '👎', label: 'No me gusta' },
  { key: 'later', icon: '🔖', label: 'Ver después' },
];
function isOn(m, key) {
  if (!m) return false;
  if (key === 'seen') return !!m.seen;
  if (key === 'later') return !!m.later;
  return m.opinion === key;
}
const inList = (m, view) => isOn(m, view);
const hasAnyMark = m => m && (m.seen || m.later || m.opinion);
const activeMarks = () => Object.values(marks).filter(hasAnyMark);

function actsHTML(id, labels = false) {
  const m = marks[id];
  return ACTIONS.map(a => `<button class="act ${isOn(m, a.key) ? 'on' : ''}" data-act="${a.key}" data-id="${id}" title="${a.label}" aria-pressed="${isOn(m, a.key)}">${a.icon}${labels ? `<span>${a.label}</span>` : ''}</button>`).join('');
}
function refreshActs(id) {
  $$(`.acts[data-id="${id}"]`).forEach(el => { el.innerHTML = actsHTML(id, el.classList.contains('big')); });
}
function refreshAllActs() {
  $$('.acts[data-id]').forEach(el => { el.innerHTML = actsHTML(+el.dataset.id, el.classList.contains('big')); });
}

function toggleMark(id, key) {
  const mv = getMovie(id);
  if (!mv) return;
  // Nunca se borra el registro: se guarda con marcas a false para que la sincronización respete los cambios.
  const m = { ...(marks[id] || {}), ...lite(mv) };
  const on = !isOn(marks[id], key);
  let extra = '';
  if (key === 'seen') {
    m.seen = on;
    if (on && m.later) { m.later = false; extra = ' (quitada de «Ver después»)'; }
  } else if (key === 'later') m.later = on;
  else m.opinion = on ? key : null;
  m.updated = Date.now();
  marks[id] = m;
  saveMarks();
  updateCounts();
  refreshActs(id);
  const a = ACTIONS.find(x => x.key === key);
  toast(`${a.icon} ${on ? a.label : 'Quitado: ' + a.label} — ${m.title}${extra}`, 'ok');
  if (state.view !== 'discover' && !inList(m, state.view)) {
    $(`#grid .card[data-id="${id}"]`)?.remove();
    if (!$('#grid').children.length) showEmpty();
  }
}

function updateCounts() {
  const c = { seen: 0, like: 0, dislike: 0, later: 0 };
  for (const m of Object.values(marks)) {
    if (m.seen) c.seen++;
    if (m.later) c.later++;
    if (m.opinion) c[m.opinion]++;
  }
  $$('[data-count]').forEach(el => { el.textContent = c[el.dataset.count]; });
}

/* ---------- Estado de la vista ---------- */
const PAGE_SIZE = 40;
const defaultFilters = () => ({ query: '', genres: [], yearFrom: '', yearTo: '', directors: [], actors: [], sort: 'popularity.desc' });
const state = { view: 'discover', page: 0, totalPages: 1, loading: false, pool: null, req: 0, filters: defaultFilters(), started: false };

function matchClient(m, { query = true } = {}) {
  const f = state.filters;
  if (query && f.query) {
    const q = norm(f.query);
    if (!norm(m.title).includes(q) && !norm(m.original_title).includes(q)) return false;
  }
  if (f.genres.length && !f.genres.every(g => (m.genre_ids || []).includes(g))) return false;
  const y = parseInt(yearOf(m));
  if (f.yearFrom && !(y >= +f.yearFrom)) return false;
  if (f.yearTo && !(y <= +f.yearTo)) return false;
  return true;
}
function passHide(m) {
  const mk = marks[m.id];
  if (settings.hideSeen && mk?.seen) return false;
  if (settings.hideDisliked && mk?.opinion === 'dislike') return false;
  return true;
}
function sortClient(arr) {
  const by = {
    'popularity.desc': (a, b) => (b.popularity || 0) - (a.popularity || 0),
    'vote_average.desc': (a, b) => ((b.vote_count || 0) >= 20) - ((a.vote_count || 0) >= 20) || (b.vote_average || 0) - (a.vote_average || 0),
    'primary_release_date.desc': (a, b) => (b.release_date || '').localeCompare(a.release_date || ''),
    'primary_release_date.asc': (a, b) => (a.release_date || '9999').localeCompare(b.release_date || '9999'),
    'title.asc': (a, b) => (a.title || '').localeCompare(b.title || '', 'es'),
    'added.desc': (a, b) => (b.updated || 0) - (a.updated || 0),
  };
  return [...arr].sort(by[state.filters.sort] || by['popularity.desc']);
}
function discoverParams(page) {
  const f = state.filters;
  const sort = f.sort === 'added.desc' ? 'popularity.desc' : f.sort;
  const p = { page, include_adult: false, sort_by: sort, with_genres: f.genres.join(',') };
  if (f.yearFrom) p['primary_release_date.gte'] = `${f.yearFrom}-01-01`;
  if (f.yearTo) p['primary_release_date.lte'] = `${f.yearTo}-12-31`;
  else if (sort === 'primary_release_date.desc') p['primary_release_date.lte'] = today();
  if (sort === 'vote_average.desc') p['vote_count.gte'] = 300;
  else if (sort.startsWith('primary_release_date')) p['vote_count.gte'] = 20;
  else if (sort === 'title.asc') p['vote_count.gte'] = 100;
  return p;
}

const creditCache = new Map();
function personCredits(id) {
  if (!creditCache.has(id)) {
    const pr = tmdb(`/person/${id}/movie_credits`).catch(e => { creditCache.delete(id); throw e; });
    creditCache.set(id, pr);
  }
  return creditCache.get(id);
}
/** Películas en las que participan TODAS las personas seleccionadas (directores como director, actores en el reparto). */
async function peoplePool() {
  const f = state.filters;
  const groups = [...f.directors.map(p => [p, 'crew']), ...f.actors.map(p => [p, 'cast'])];
  const res = await Promise.all(groups.map(([p, kind]) => personCredits(p.id).then(d => [kind, d])));
  let map = null;
  for (const [kind, d] of res) {
    const arr = kind === 'crew' ? d.crew.filter(c => c.job === 'Director') : d.cast;
    const m = new Map(arr.map(x => [x.id, x]));
    map = map ? new Map([...map].filter(([id]) => m.has(id))) : m;
  }
  return [...(map || new Map()).values()].filter(m => !m.adult);
}

/* ---------- Carga de resultados ---------- */
const grid = () => $('#grid');

async function loadResults(reset = true) {
  if (!settings.tmdbKey) { showSetup(); return; }
  if (!reset && state.loading) return;
  const my = reset ? ++state.req : state.req;
  if (reset) {
    state.page = 0; state.totalPages = 1; state.pool = null;
    grid().innerHTML = '';
    $('#resultInfo').textContent = '';
    if (scrollY > 300) scrollTo({ top: 0 });
  }
  if (state.page >= state.totalPages) return;
  state.loading = true;
  $('#loader').hidden = false;
  $('#empty').hidden = true;
  try {
    const f = state.filters;
    const next = state.page + 1;
    const hasPeople = f.directors.length || f.actors.length;
    let items, info = '';
    if (state.view !== 'discover') {
      let list = Object.values(marks).filter(m => inList(m, state.view));
      if (hasPeople) { const ids = new Set((await peoplePool()).map(m => m.id)); list = list.filter(m => ids.has(m.id)); }
      if (my !== state.req) return;
      items = sortClient(list.filter(m => matchClient(m)));
      state.totalPages = 1;
      info = `${items.length} película${items.length === 1 ? '' : 's'}`;
    } else if (hasPeople) {
      if (!state.pool) {
        const pool = await peoplePool();
        if (my !== state.req) return;
        state.pool = sortClient(pool.filter(m => matchClient(m) && passHide(m)));
      }
      items = state.pool.slice((next - 1) * PAGE_SIZE, next * PAGE_SIZE);
      state.totalPages = Math.max(1, Math.ceil(state.pool.length / PAGE_SIZE));
      info = `${state.pool.length} película${state.pool.length === 1 ? '' : 's'}`;
    } else if (f.query) {
      const d = await tmdb('/search/movie', { query: f.query, page: next, include_adult: false });
      if (my !== state.req) return;
      items = d.results.filter(m => matchClient(m, { query: false }) && passHide(m));
      state.totalPages = Math.min(d.total_pages || 1, 500);
      info = `${d.total_results.toLocaleString('es')} resultados`;
    } else {
      const d = await tmdb('/discover/movie', discoverParams(next));
      if (my !== state.req) return;
      items = d.results.filter(passHide);
      state.totalPages = Math.min(d.total_pages || 1, 500);
      info = `${d.total_results.toLocaleString('es')} películas`;
    }
    state.page = next;
    remember(items);
    grid().insertAdjacentHTML('beforeend', items.map(m => cardHTML(m)).join(''));
    $('#resultInfo').textContent = info;
    if (!grid().children.length && state.page >= state.totalPages) showEmpty();
  } catch (e) {
    if (my === state.req) { toast(e.message, 'error'); showEmpty(e.message); }
  } finally {
    if (my === state.req) {
      state.loading = false;
      $('#loader').hidden = true;
      requestAnimationFrame(checkSentinel);
    }
  }
}
function loadMore() { if (!state.loading && state.page > 0 && state.page < state.totalPages) loadResults(false); }
function checkSentinel() {
  const r = $('#sentinel').getBoundingClientRect();
  if (r.top < innerHeight + 600) loadMore();
}

function cardHTML(m) {
  const y = yearOf(m);
  const r = m.vote_average ? m.vote_average.toFixed(1) : '';
  const g = (m.genre_ids || []).slice(0, 2).map(genreName).filter(Boolean).join(' · ');
  return `<article class="card" data-id="${m.id}">
    <div class="poster" data-open="${m.id}">${m.poster_path ? `<img loading="lazy" src="${IMG}w342${m.poster_path}" alt="${esc(m.title)}">` : '<div class="noposter">🎬</div>'}${r && r !== '0.0' ? `<span class="rating">★ ${r}</span>` : ''}</div>
    <div class="info" data-open="${m.id}"><h3>${esc(m.title)}</h3><div class="meta">${y || '—'}${g ? ' · ' + esc(g) : ''}</div></div>
    <div class="acts" data-id="${m.id}">${actsHTML(m.id)}</div>
  </article>`;
}

function showEmpty(err) {
  const el = $('#empty');
  const msgs = {
    discover: ['🔍', 'No hay películas con estos filtros.'],
    seen: ['👁', 'Aún no has marcado ninguna película como vista. Pulsa 👁 en cualquier película.'],
    like: ['👍', 'Todavía no hay películas en «Me gustan». Pulsa 👍 en las que te encanten.'],
    dislike: ['👎', 'No has marcado ninguna como «No me gusta».'],
    later: ['🔖', 'Tu lista «Ver después» está vacía. Pulsa 🔖 para guardar películas.'],
  };
  const [ico, txt] = msgs[state.view];
  const filtered = hasFilters();
  el.innerHTML = err ? `<span class="big-ico">⚠️</span>${esc(err)}`
    : `<span class="big-ico">${ico}</span>${filtered && state.view !== 'discover' ? 'Ninguna película de esta lista coincide con los filtros.' : txt}`;
  el.hidden = false;
}

/* ---------- Filtros UI ---------- */
const hasFilters = () => { const f = state.filters; return !!(f.query || f.genres.length || f.yearFrom || f.yearTo || f.directors.length || f.actors.length); };
const DECADES = [2020, 2010, 2000, 1990, 1980, 1970, 1960, 1950];

function renderGenreChips() {
  $('#genreChips').innerHTML = GENRES.map(g => `<button class="chip ${state.filters.genres.includes(g.id) ? 'on' : ''}" data-gid="${g.id}">${esc(g.name)}</button>`).join('');
}
function syncFilterUI() {
  const f = state.filters;
  renderGenreChips();
  $('#yearFrom').value = f.yearFrom;
  $('#yearTo').value = f.yearTo;
  $('#sort').value = f.sort;
  $$('#sort option[data-list-only]').forEach(o => { o.hidden = state.view === 'discover'; });
  $('#decadeChips').innerHTML = [...DECADES.map(d => [d, d + 9, `${String(d).slice(2)}s`]), [1870, 1949, 'Clásicos']]
    .map(([a, b, l]) => `<button class="chip ${+f.yearFrom === a && +f.yearTo === b ? 'on' : ''}" data-dec="${a}-${b}">${l}</button>`).join('');
  const pchip = (p, role) => `<button class="chip rm" data-rm="${role}:${p.id}">${esc(p.name)} <b>✕</b></button>`;
  $('#directorChips').innerHTML = f.directors.map(p => pchip(p, 'director')).join('');
  $('#actorChips').innerHTML = f.actors.map(p => pchip(p, 'actor')).join('');
  $('#hideSeen').checked = !!settings.hideSeen;
  $('#hideDisliked').checked = !!settings.hideDisliked;
  $('#showSection').hidden = state.view !== 'discover';

  const chips = [];
  if (f.query) chips.push(`<button class="chip rm" data-rm="query:">🔎 «${esc(f.query)}» <b>✕</b></button>`);
  f.genres.forEach(id => chips.push(`<button class="chip rm" data-rm="genre:${id}">${esc(genreName(id))} <b>✕</b></button>`));
  if (f.yearFrom || f.yearTo) chips.push(`<button class="chip rm" data-rm="years:">📅 ${f.yearFrom || '…'}–${f.yearTo || '…'} <b>✕</b></button>`);
  f.directors.forEach(p => chips.push(`<button class="chip rm" data-rm="director:${p.id}">🎬 ${esc(p.name)} <b>✕</b></button>`));
  f.actors.forEach(p => chips.push(`<button class="chip rm" data-rm="actor:${p.id}">🎭 ${esc(p.name)} <b>✕</b></button>`));
  if (chips.length > 1) chips.push(`<button class="link small" data-rm="all:">Quitar todo</button>`);
  $('#activeChips').innerHTML = chips.join('');
  const n = f.genres.length + f.directors.length + f.actors.length + (f.yearFrom || f.yearTo ? 1 : 0);
  $('#filterCount').hidden = !n;
  $('#filterCount').textContent = n;
}
function applyFilters() { syncFilterUI(); loadResults(true); }

function removeFilter(spec) {
  const [type, val] = spec.split(':');
  const f = state.filters;
  if (type === 'query') { f.query = ''; $('#searchInput').value = ''; }
  else if (type === 'genre') f.genres = f.genres.filter(g => g !== +val);
  else if (type === 'years') { f.yearFrom = ''; f.yearTo = ''; }
  else if (type === 'director') f.directors = f.directors.filter(p => p.id !== +val);
  else if (type === 'actor') f.actors = f.actors.filter(p => p.id !== +val);
  else if (type === 'all') { const s = f.sort; state.filters = defaultFilters(); state.filters.sort = s; $('#searchInput').value = ''; }
  applyFilters();
}
function addPerson(role, p) {
  const list = role === 'director' ? state.filters.directors : state.filters.actors;
  if (!list.some(x => x.id === p.id)) list.push({ id: p.id, name: p.name });
  applyFilters();
}
function addGenre(id) {
  if (!state.filters.genres.includes(id)) state.filters.genres.push(id);
  applyFilters();
}
function setView(view) {
  state.view = view;
  $$('.tab').forEach(t => t.classList.toggle('active', t.dataset.view === view));
  const f = state.filters;
  if (view === 'discover' && f.sort === 'added.desc') f.sort = 'popularity.desc';
  if (view !== 'discover' && f.sort === 'popularity.desc') f.sort = 'added.desc';
  applyFilters();
}

/* ---------- Autocompletado ---------- */
function autocomplete(input, box, { search, onPick, minLen = 2 }) {
  let items = [], sel = -1, t, seq = 0;
  const close = () => { box.classList.remove('open'); box.innerHTML = ''; items = []; sel = -1; };
  const render = () => {
    box.innerHTML = items.length
      ? items.map((it, i) => `<div class="ac-item ${i === sel ? 'sel' : ''}" data-i="${i}">${it.img ? `<img src="${it.img}" alt="" loading="lazy">` : `<div class="ac-ph">${it.icon || '🎬'}</div>`}<div><div>${esc(it.label)}</div>${it.sub ? `<small>${esc(it.sub)}</small>` : ''}</div></div>`).join('')
      : '<div class="ac-empty">Sin resultados</div>';
    box.classList.add('open');
  };
  const pick = it => { input.value = ''; close(); onPick(it); };
  input.addEventListener('input', () => {
    clearTimeout(t);
    const q = input.value.trim();
    if (q.length < minLen) return close();
    t = setTimeout(async () => {
      const my = ++seq;
      try { const r = await search(q); if (my !== seq || input.value.trim() !== q) return; items = r; sel = -1; render(); }
      catch (e) { toast(e.message, 'error'); }
    }, 250);
  });
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' && items.length) { sel = (sel + 1) % items.length; render(); e.preventDefault(); }
    else if (e.key === 'ArrowUp' && items.length) { sel = (sel - 1 + items.length) % items.length; render(); e.preventDefault(); }
    else if (e.key === 'Enter' && sel >= 0 && items[sel]) { e.preventDefault(); pick(items[sel]); }
    else if (e.key === 'Escape') close();
  });
  box.addEventListener('mousedown', e => {
    const el = e.target.closest('.ac-item');
    if (el) { e.preventDefault(); pick(items[+el.dataset.i]); }
  });
  input.addEventListener('blur', () => setTimeout(close, 150));
  return { close, pickFirst: () => { if (items[0]) { pick(items[0]); return true; } return false; } };
}

const DEPT = { Acting: 'Interpretación', Directing: 'Dirección', Writing: 'Guion', Production: 'Producción', Sound: 'Sonido', Camera: 'Fotografía', Editing: 'Montaje' };
async function searchPeople(q, dept) {
  const d = await tmdb('/search/person', { query: q, include_adult: false });
  return d.results
    .sort((a, b) => (b.known_for_department === dept) - (a.known_for_department === dept) || (b.popularity || 0) - (a.popularity || 0))
    .slice(0, 8)
    .map(p => ({
      id: p.id, name: p.name, label: p.name,
      img: p.profile_path ? `${IMG}w92${p.profile_path}` : null, icon: '👤',
      sub: [DEPT[p.known_for_department] || p.known_for_department, (p.known_for || []).map(k => k.title || k.name).slice(0, 2).join(', ')].filter(Boolean).join(' · '),
    }));
}
async function searchMovies(q) {
  const d = await tmdb('/search/movie', { query: q, include_adult: false });
  remember(d.results);
  return d.results.slice(0, 7).map(m => ({ id: m.id, label: `${m.title}${yearOf(m) ? ` (${yearOf(m)})` : ''}`, sub: m.original_title !== m.title ? m.original_title : '', img: m.poster_path ? `${IMG}w92${m.poster_path}` : null }));
}
function searchGenres(q) {
  const n = norm(q);
  return GENRES.filter(g => norm(g.name).includes(n)).map(g => ({ id: g.id, label: g.name, icon: '🏷️' }));
}

/* ---------- Ficha de película ---------- */
async function openDetail(id) {
  openModal('detailModal');
  const box = $('#detailBody');
  box.innerHTML = '<div class="loader"><span class="spin"></span> Cargando…</div>';
  try {
    const d = await tmdb(`/movie/${id}`, { append_to_response: 'credits,videos,watch/providers,recommendations', include_video_language: 'es,en,null' });
    if (!d.overview) { try { d.overview = (await tmdb(`/movie/${id}`, { language: 'en-US' })).overview; } catch { } }
    const l = lite(d);
    movieCache.set(id, l);
    if (marks[id]) { marks[id] = { ...marks[id], ...l }; saveMarks(false); }
    const dirs = (d.credits?.crew || []).filter(c => c.job === 'Director');
    const writers = (d.credits?.crew || []).filter(c => c.department === 'Writing').slice(0, 3);
    const cast = (d.credits?.cast || []).slice(0, 14);
    const vids = d.videos?.results || [];
    const tr = vids.find(v => v.site === 'YouTube' && v.type === 'Trailer' && v.iso_639_1 === 'es') || vids.find(v => v.site === 'YouTube' && v.type === 'Trailer') || vids.find(v => v.site === 'YouTube');
    const wp = d['watch/providers']?.results?.ES;
    const recs = remember((d.recommendations?.results || []).slice(0, 12));
    const y = yearOf(d);
    const rt = d.runtime ? `${Math.floor(d.runtime / 60)} h ${d.runtime % 60} min` : '';
    const prov = wp ? [['flatrate', 'Suscripción'], ['free', 'Gratis'], ['rent', 'Alquiler'], ['buy', 'Compra']]
      .filter(([k]) => wp[k]?.length)
      .map(([k, lbl]) => `<div class="prov-group"><small>${lbl}</small>${wp[k].map(p => `<img src="${IMG}w92${p.logo_path}" alt="${esc(p.provider_name)}" title="${esc(p.provider_name)}">`).join('')}</div>`).join('') : '';
    const plink = (p, role) => `<button class="plink" data-pid="${p.id}" data-pname="${esc(p.name)}" data-role="${role}">${esc(p.name)}</button>`;

    box.innerHTML = `
      <div class="hero" style="${d.backdrop_path ? `--bd:url('${IMG}w1280${d.backdrop_path}')` : ''}">
        ${d.poster_path ? `<img class="hero-poster" src="${IMG}w500${d.poster_path}" alt="">` : '<div class="hero-poster noposter">🎬</div>'}
        <div class="hero-info">
          <h2>${esc(d.title)} ${y ? `<span class="muted">(${y})</span>` : ''}</h2>
          ${d.original_title && d.original_title !== d.title ? `<div class="orig">${esc(d.original_title)}</div>` : ''}
          <div class="meta-row">
            ${d.vote_average ? `<span class="score">★ ${d.vote_average.toFixed(1)}</span><span class="muted">(${(d.vote_count || 0).toLocaleString('es')} votos)</span>` : ''}
            ${rt ? `<span>· ${rt}</span>` : ''}
          </div>
          <div class="meta-row">${(d.genres || []).map(g => `<button class="pill" data-genre="${g.id}" title="Filtrar por ${esc(g.name)}">${esc(g.name)}</button>`).join('')}</div>
          ${d.tagline ? `<p class="tagline">«${esc(d.tagline)}»</p>` : ''}
          <div class="acts big" data-id="${id}">${actsHTML(id, true)}</div>
        </div>
      </div>
      <div class="detail-body">
        <p>${esc(d.overview || 'Sin sinopsis disponible.')}</p>
        ${dirs.length ? `<div><strong>Dirección:</strong> ${dirs.map(p => plink(p, 'director')).join(', ')}</div>` : ''}
        ${writers.length ? `<div class="muted small">Guion: ${writers.map(p => esc(p.name)).join(', ')}</div>` : ''}
        ${cast.length ? `<h4>Reparto</h4><div class="cast">${cast.map(c => `
          <button class="cast-item plink-card" data-pid="${c.id}" data-pname="${esc(c.name)}" data-role="actor" title="Ver películas de ${esc(c.name)}">
            ${c.profile_path ? `<img src="${IMG}w185${c.profile_path}" alt="" loading="lazy">` : '<div class="ph">👤</div>'}
            <strong>${esc(c.name)}</strong><span>${esc(c.character || '')}</span></button>`).join('')}</div>` : ''}
        ${prov ? `<h4>Dónde verla en España</h4><div class="providers">${prov}</div><p class="muted small">Datos de JustWatch vía TMDB.</p>` : ''}
        <div class="links">
          ${tr ? `<a class="btn" href="https://www.youtube.com/watch?v=${encodeURIComponent(tr.key)}" target="_blank" rel="noopener">▶ Ver tráiler</a>` : ''}
          <a class="btn" href="https://www.themoviedb.org/movie/${id}" target="_blank" rel="noopener">Ver en TMDB</a>
          ${d.imdb_id ? `<a class="btn" href="https://www.imdb.com/title/${encodeURIComponent(d.imdb_id)}/" target="_blank" rel="noopener">IMDb</a>` : ''}
        </div>
        ${recs.length ? `<h4>Si te gusta, prueba también</h4><div class="grid mini">${recs.map(m => cardHTML(m)).join('')}</div>` : ''}
      </div>`;
    box.closest('.modal').scrollTop = 0;
  } catch (e) {
    box.innerHTML = `<div class="pad"><p class="error">${esc(e.message)}</p></div>`;
  }
}

/* ---------- Modales ---------- */
function openModal(id) { $('#' + id).classList.add('open'); document.body.style.overflow = 'hidden'; }
function closeModal(id) {
  $('#' + id).classList.remove('open');
  if (!$$('.modal.open').length) document.body.style.overflow = '';
  if (id === 'settingsModal') onSettingsClosed();
}

/* ---------- IA ---------- */
async function jsonOrThrow(r) {
  const txt = await r.text();
  let d = null;
  try { d = JSON.parse(txt); } catch { }
  if (!r.ok) {
    const msg = d?.error?.message || (typeof d?.error === 'string' ? d.error : '') || d?.message || txt.slice(0, 200) || r.statusText;
    throw new Error(`Error ${r.status}: ${msg}`);
  }
  return d;
}
const anthropicHeaders = key => ({ 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' });

async function callAI(system, user) {
  const p = settings.provider, model = getModel(p), key = (settings.keys[p] || '').trim();
  if (p !== 'ollama' && !key) throw new Error(`Falta la API key de ${PROVIDERS[p].label}. Añádela en Ajustes ⚙️.`);
  if (p === 'anthropic') {
    const d = await jsonOrThrow(await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', headers: anthropicHeaders(key),
      body: JSON.stringify({ model, max_tokens: 1500, system, messages: [{ role: 'user', content: user }] }),
    }));
    return (d.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
  }
  if (p === 'gemini') {
    const d = await jsonOrThrow(await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: user }] }], generationConfig: { responseMimeType: 'application/json' } }),
    }));
    return (d.candidates?.[0]?.content?.parts || []).map(x => x.text || '').join('');
  }
  // OpenAI, OpenRouter y Ollama comparten el formato chat/completions
  const url = p === 'openai' ? 'https://api.openai.com/v1/chat/completions'
    : p === 'openrouter' ? 'https://openrouter.ai/api/v1/chat/completions'
      : `${settings.ollamaUrl.replace(/\/$/, '')}/v1/chat/completions`;
  const headers = { 'content-type': 'application/json' };
  if (key) headers.Authorization = `Bearer ${key}`;
  if (p === 'openrouter') headers['X-Title'] = 'CineTeca';
  const d = await jsonOrThrow(await fetch(url, {
    method: 'POST', headers,
    body: JSON.stringify({ model, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }),
  }));
  return d.choices?.[0]?.message?.content || '';
}

async function listModels(p) {
  const key = (settings.keys[p] || '').trim();
  let ids = [];
  if (p === 'anthropic') {
    const d = await jsonOrThrow(await fetch('https://api.anthropic.com/v1/models?limit=100', { headers: anthropicHeaders(key) }));
    ids = d.data.map(m => m.id);
  } else if (p === 'openai') {
    const d = await jsonOrThrow(await fetch('https://api.openai.com/v1/models', { headers: { Authorization: `Bearer ${key}` } }));
    ids = d.data.map(m => m.id).filter(id => /^(gpt|o\d|chatgpt)/.test(id) && !/(audio|realtime|transcribe|tts|image|search|embedding|instruct)/.test(id)).sort().reverse();
  } else if (p === 'gemini') {
    const d = await jsonOrThrow(await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': key } }));
    ids = d.models.filter(m => (m.supportedGenerationMethods || []).includes('generateContent')).map(m => m.name.replace(/^models\//, '')).filter(id => id.startsWith('gemini'));
  } else if (p === 'openrouter') {
    const d = await jsonOrThrow(await fetch('https://openrouter.ai/api/v1/models'));
    ids = d.data.map(m => m.id).sort();
  } else if (p === 'ollama') {
    const d = await jsonOrThrow(await fetch(`${settings.ollamaUrl.replace(/\/$/, '')}/api/tags`));
    ids = d.models.map(m => m.name);
  }
  modelsCache[p] = ids;
  return ids;
}

function parseJSON(text) {
  const t = String(text || '').replace(/```(?:json)?/gi, '').trim();
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a < 0 || b < a) throw new Error('La IA no devolvió una respuesta válida. Prueba otra vez u otro modelo.');
  return JSON.parse(t.slice(a, b + 1));
}

/* ---------- Recomendador ---------- */
const MOODS = [['😄', 'Estoy de buen humor'], ['😢', 'Estoy de bajón'], ['😴', 'Cansado, algo ligero'], ['😂', 'Quiero reírme'], ['😱', 'Quiero pasar miedo'], ['💓', 'Algo romántico'], ['🤯', 'Que me vuele la cabeza'], ['🧠', 'Algo para pensar'], ['⚡', 'Adrenalina'], ['🥹', 'Nostálgico'], ['👨‍👩‍👧', 'Para ver en familia'], ['🍿', 'Plan con amigos'], ['😭', 'Quiero llorar'], ['🌙', 'Algo tranquilo para la noche']];
const reco = { moods: new Set(), genres: new Set(), history: [] };

const SYSTEM_PROMPT = `Eres un cinéfilo experto y un recomendador personal de películas. Recomiendas UNA sola película real, que exista y se pueda encontrar en TMDB. Te adaptas al estado de ánimo y a los gustos del usuario a partir de su historial. Respondes SIEMPRE y ÚNICAMENTE con un objeto JSON válido, sin texto adicional ni bloques de código.`;

function buildPrompt(o) {
  const all = activeMarks().sort((a, b) => (b.updated || 0) - (a.updated || 0));
  const fmt = m => `- ${m.title}${m.original_title && m.original_title !== m.title ? ` / ${m.original_title}` : ''} (${yearOf(m) || 's.f.'})`;
  const cap = (arr, n) => arr.slice(0, n).map(fmt).join('\n');
  const liked = all.filter(m => m.opinion === 'like');
  const seen = all.filter(m => m.seen);
  const disliked = all.filter(m => m.opinion === 'dislike');
  const later = all.filter(m => m.later && !m.seen);
  const parts = [];

  if (o.useLiked && liked.length) parts.push(`PELÍCULAS QUE ME GUSTAN (referencia principal de mis gustos):\n${cap(liked, 150)}`);
  if (o.useSeen && seen.length) {
    const rest = o.useLiked ? seen.filter(m => m.opinion !== 'like') : seen;
    if (rest.length) parts.push(`OTRAS PELÍCULAS QUE HE VISTO:\n${cap(rest, 250)}`);
  }
  if (disliked.length) parts.push(`NO ME GUSTARON (no las recomiendes y evita películas muy parecidas):\n${cap(disliked, 80)}`);
  if (o.useLater && later.length) parts.push(`EN MI LISTA «VER DESPUÉS» (buenas candidatas si encajan con lo que pido):\n${cap(later, 100)}`);
  if (!liked.length && !seen.length) parts.push('Todavía no tengo historial: guíate solo por lo que te pido.');

  if (o.type === 'new') {
    if (!o.useSeen && seen.length) parts.push(`YA VISTAS (solo para que NO las recomiendes):\n${cap(seen, 300)}`);
    parts.push('CONDICIÓN: tiene que ser una película que NO haya visto (que no aparezca en mis vistas).');
  } else if (o.type === 'seen') {
    parts.push(`CONDICIÓN: tiene que ser una película que YA he visto, para volver a verla. Elige UNA de esta lista:\n${cap(seen, 300)}`);
  } else {
    parts.push('CONDICIÓN: puede ser una que ya haya visto o una nueva, lo que mejor encaje.');
  }

  const mood = [o.mood, ...o.moods].filter(Boolean).join('. ');
  parts.push(`LO QUE ME APETECE / CÓMO ME SIENTO: ${mood || 'Sin preferencia concreta, sorpréndeme.'}`);
  if (o.genres.length) parts.push(`GÉNEROS QUE ME APETECEN: ${o.genres.join(', ')}`);
  if (reco.history.length) parts.push(`NO REPITAS ninguna de estas, ya me las has recomendado:\n${reco.history.map(h => `- ${h.title} (${h.year || ''})`).join('\n')}`);

  parts.push(`Responde solo con este JSON:
{"title": "título en España si existe", "original_title": "título original", "year": 2004, "director": "nombre", "reason": "2-4 frases en español, cercanas, explicando por qué encaja con cómo me siento y con mis gustos (cita alguna película concreta de mi historial si aplica)", "already_seen": false}`);
  return parts.join('\n\n');
}

function readRecoOpts() {
  return {
    mood: $('#recoMood').value.trim(),
    moods: [...reco.moods],
    genres: [...reco.genres].map(genreName).filter(Boolean),
    type: $('input[name=recoType]:checked').value,
    useLiked: $('#recoUseLiked').checked,
    useSeen: $('#recoUseSeen').checked,
    useLater: $('#recoUseLater').checked,
  };
}

async function findOnTmdb(r) {
  const tries = [[r.original_title || r.title, r.year], [r.title, r.year], [r.original_title || r.title, ''], [r.title, '']];
  const done = new Set();
  for (const [q, y] of tries) {
    if (!q || done.has(q + y)) continue;
    done.add(q + y);
    const d = await tmdb('/search/movie', { query: q, year: y || '' });
    if (d.results.length) return d.results.find(m => yearOf(m) === String(r.year)) || d.results[0];
  }
  return null;
}

async function recommend() {
  const o = readRecoOpts();
  const seenCount = activeMarks().filter(m => m.seen).length;
  if (o.type === 'seen' && !seenCount) { toast('Primero marca alguna película como vista 👁', 'error'); return; }
  const btn = $('#recoGo');
  btn.disabled = true;
  const out = $('#recoResult');
  out.innerHTML = `<div class="reco-thinking"><span class="spin"></span> Pensando con ${esc(getModel(settings.provider))}…</div>`;
  try {
    let rec, mv;
    for (let attempt = 0; attempt < 3; attempt++) {
      rec = parseJSON(await callAI(SYSTEM_PROMPT, buildPrompt(o)));
      if (!rec.title) throw new Error('La IA no indicó ninguna película.');
      mv = await findOnTmdb(rec);
      const clash = mv && ((o.type === 'new' && marks[mv.id]?.seen) || (o.type === 'seen' && !marks[mv.id]?.seen) || reco.history.some(h => h.id === mv.id));
      if (!clash) break;
      reco.history.push({ id: mv.id, title: rec.title, year: rec.year, hidden: true });
      out.innerHTML = `<div class="reco-thinking"><span class="spin"></span> Buscando otra opción mejor…</div>`;
    }
    if (mv) remember([mv]);
    reco.history.push({ id: mv?.id, title: mv?.title || rec.title, year: rec.year, poster: mv?.poster_path });
    renderReco(rec, mv);
  } catch (e) {
    out.innerHTML = `<div class="warn">⚠️ ${esc(e.message)}</div>`;
  } finally {
    btn.disabled = false;
    btn.textContent = '✨ Recomiéndame otra';
  }
}

function renderReco(rec, mv) {
  const seen = mv && marks[mv.id]?.seen;
  const y = mv ? yearOf(mv) : rec.year;
  $('#recoResult').innerHTML = `
    <div class="reco-card">
      ${mv ? `<div class="poster" data-open="${mv.id}">${mv.poster_path ? `<img src="${IMG}w342${mv.poster_path}" alt="">` : '<div class="noposter">🎬</div>'}</div>` : ''}
      <div>
        <span class="tag ${seen ? 'seen' : ''}">${seen ? '👁 Ya la has visto' : '✨ Nueva para ti'}</span>
        <h3>${esc(mv?.title || rec.title)} ${y ? `<span class="muted">(${esc(y)})</span>` : ''}</h3>
        <div class="muted small">${rec.director ? `Dirección: ${esc(rec.director)}` : ''}${mv?.vote_average ? ` · ★ ${mv.vote_average.toFixed(1)}` : ''}</div>
        <p class="why">${esc(rec.reason || '')}</p>
        ${mv ? `<div class="acts big" data-id="${mv.id}">${actsHTML(mv.id, true)}</div>` : '<p class="muted small">No la he encontrado en TMDB.</p>'}
        <div class="reco-btns">
          ${mv ? `<button class="btn" data-open="${mv.id}">📄 Ver ficha</button>` : ''}
          <button class="btn primary" id="recoAnother">🔄 Otra</button>
        </div>
        <p class="muted small">Recomendado por ${esc(PROVIDERS[settings.provider].label)} · ${esc(getModel(settings.provider))}</p>
      </div>
    </div>`;
  $('#recoAnother').onclick = recommend;
  renderRecoHistory();
}
function renderRecoHistory() {
  const h = reco.history.filter(x => !x.hidden).slice(0, -1);
  $('#recoHistory').innerHTML = h.length ? `<h4>Antes te recomendé</h4><div class="chips">${h.reverse().map(x => x.id ? `<button class="chip" data-open="${x.id}">${esc(x.title)}</button>` : `<span class="chip">${esc(x.title)}</span>`).join('')}</div>` : '';
}

function renderRecoModelUI() {
  const p = settings.provider;
  $('#recoProvider').innerHTML = providerOptions(p);
  $('#recoModel').value = getModel(p);
  const missing = p !== 'ollama' && !settings.keys[p];
  $('#recoKeyWarn').hidden = !missing;
  $('#recoKeyWarn').innerHTML = missing ? `Falta tu API key de ${esc(PROVIDERS[p].label)}. <button class="link" id="recoGoSettings">Añadirla en Ajustes</button>` : '';
  if (missing) $('#recoGoSettings').onclick = () => openSettings();
  else ensureModels(p); // precarga la lista en segundo plano
}
function renderRecoChips() {
  $('#moodChips').innerHTML = MOODS.map(([i, t]) => `<button class="chip ${reco.moods.has(t) ? 'on' : ''}" data-mood="${esc(t)}">${i} ${esc(t)}</button>`).join('');
  $('#recoGenreChips').innerHTML = GENRES.map(g => `<button class="chip ${reco.genres.has(g.id) ? 'on' : ''}" data-rgid="${g.id}">${esc(g.name)}</button>`).join('');
}
function openReco() { renderRecoModelUI(); renderRecoChips(); openModal('recoModal'); }

/* ---------- Ajustes ---------- */
let tmdbKeyAtOpen = '';
function openSettings() {
  tmdbKeyAtOpen = settings.tmdbKey;
  $('#setTmdb').value = settings.tmdbKey;
  $('#setProvider').innerHTML = providerOptions(settings.provider);
  renderProviderFields();
  openModal('settingsModal');
}
function renderProviderFields() {
  const p = $('#setProvider').value, P = PROVIDERS[p];
  $('#providerFields').innerHTML = `
    ${p === 'ollama'
      ? `<label class="lbl" for="setOllamaUrl">URL de Ollama</label><input class="input" id="setOllamaUrl" value="${esc(settings.ollamaUrl)}">
         <p class="muted small">Ollama funciona en tu propio PC (no desde el móvil). Arráncalo con la variable <code>OLLAMA_ORIGINS=*</code> para que esta web pueda usarlo.</p>`
      : `<label class="lbl" for="setKey">API key de ${esc(P.label)}</label><input class="input" id="setKey" type="password" autocomplete="off" value="${esc(settings.keys[p] || '')}">
         <p class="muted small">Consíguela en <a href="${P.keyUrl}" target="_blank" rel="noopener">${P.keyUrl.replace('https://', '')}</a>.</p>`}
    <label class="lbl" for="setModel">Modelo</label>
    <div class="row">
      <div class="ac-wrap grow"><input class="input" id="setModel" autocomplete="off" spellcheck="false" placeholder="Escribe para buscar…" value="${esc(getModel(p))}"><div class="ac" id="setModelAc"></div></div>
      <button class="btn" id="loadModels" type="button" title="Volver a cargar la lista de modelos">↻</button>
    </div>
    <p class="muted small" id="modelsInfo">Pulsa en el campo y escribe letras del modelo (p. ej. «sonnet», «flash», «gpt 5 mini») para filtrar.</p>`;
  $('#setKey')?.addEventListener('change', e => { settings.keys[p] = e.target.value.trim(); saveSettings(); delete modelsCache[p]; delete modelStatus[p]; });
  $('#setOllamaUrl')?.addEventListener('change', e => { settings.ollamaUrl = e.target.value.trim() || DEFAULT_SETTINGS.ollamaUrl; saveSettings(); delete modelsCache[p]; delete modelStatus[p]; });
  modelPicker($('#setModel'), $('#setModelAc'), () => p, v => { settings.models[p] = v; saveSettings(); });
  $('#loadModels').onclick = async () => {
    const info = $('#modelsInfo');
    info.textContent = 'Cargando modelos…';
    await ensureModels(p, true);
    info.textContent = modelStatus[p] || `${(modelsCache[p] || []).length} modelos disponibles en tu cuenta.`;
    $('#setModel').focus();
  };
}
function onSettingsClosed() {
  if (settings.tmdbKey !== tmdbKeyAtOpen) start();
}

/* ---------- Exportar / importar ---------- */
function buildDoc() {
  return { app: 'CineTeca', version: 1, exported: new Date().toISOString(), settings, marks };
}
function exportData() {
  const blob = new Blob([JSON.stringify({ app: 'CineTeca', version: 1, exported: new Date().toISOString(), marks }, null, 1)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `cineteca-${today()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
async function importData(file) {
  try {
    const doc = JSON.parse(await file.text());
    const incoming = doc.marks || {};
    let n = 0;
    for (const [id, m] of Object.entries(incoming)) {
      if (!marks[id] || (m.updated || 0) > (marks[id].updated || 0)) { marks[id] = m; n++; }
    }
    saveMarks(); updateCounts(); refreshAllActs();
    if (state.view !== 'discover') loadResults(true);
    toast(`Importadas ${n} películas`, 'ok');
  } catch (e) { toast('Archivo no válido: ' + e.message, 'error'); }
}

/* =====================================================================
   Sincronización con GitHub (archivo JSON en un repo privado)
   ===================================================================== */
const gh = Object.assign({ token: '', repo: '', path: 'cineteca-data.json', last: 0 }, readLS(LS_GH, {}));
const saveGh = () => writeLS(LS_GH, gh);
const ghReady = () => !!(gh.token && gh.repo && gh.path);
let syncTimer = null, syncing = false, pendingSync = false;

function scheduleSync() {
  if (!ghReady()) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => { syncTimer = null; syncNow({ silent: true }); }, 1500);
}
function setSyncState(s, msg = '') {
  const b = $('#btnSync');
  b.classList.remove('sync-ok', 'sync-busy', 'sync-err');
  if (s) b.classList.add('sync-' + s);
  b.title = s === 'ok' ? 'Sincronizado con GitHub' : s === 'busy' ? 'Sincronizando…' : s === 'err' ? 'Error de sincronización: ' + msg : 'Sincronización desactivada';
  const st = $('#ghStatus');
  if (st) st.textContent = s === 'ok' ? `✅ Sincronizado (${new Date(gh.last).toLocaleString('es')})` : s === 'busy' ? '⟳ Sincronizando…' : s === 'err' ? '⚠️ ' + msg : ghReady() ? '' : 'Sin conectar.';
}

function ghFetch(path, opts = {}) {
  return fetch('https://api.github.com' + path, {
    cache: 'no-store', ...opts,
    headers: { Authorization: `Bearer ${gh.token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(opts.headers || {}) },
  });
}
async function ghErr(r) { try { return `GitHub ${r.status}: ${(await r.json()).message}`; } catch { return `GitHub ${r.status}`; } }
const b64e = s => { const bytes = new TextEncoder().encode(s); let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(bin); };
const b64d = b => new TextDecoder().decode(Uint8Array.from(atob(b.replace(/\s/g, '')), c => c.charCodeAt(0)));
const contentsPath = () => `/repos/${gh.repo}/contents/${gh.path.split('/').map(encodeURIComponent).join('/')}`;

async function ghPull() {
  const r = await ghFetch(contentsPath());
  if (r.status === 404) {
    const rr = await ghFetch(`/repos/${gh.repo}`);
    if (!rr.ok) throw new Error(`No encuentro el repositorio «${gh.repo}» o el token no tiene acceso.`);
    return { doc: null, sha: null };
  }
  if (!r.ok) throw new Error(await ghErr(r));
  const j = await r.json();
  let text;
  if (j.content && j.encoding === 'base64') text = b64d(j.content);
  else text = await (await ghFetch(contentsPath(), { headers: { Accept: 'application/vnd.github.raw+json' } })).text(); // archivos > 1 MB
  return { doc: text ? JSON.parse(text) : null, sha: j.sha };
}

function mergeSettings(rs) {
  if (!rs) return settings;
  const remoteNewer = (rs.updated || 0) > (settings.updated || 0);
  const [nw, old] = remoteNewer ? [rs, settings] : [settings, rs];
  const nonEmpty = o => Object.fromEntries(Object.entries(o || {}).filter(([, v]) => v));
  return {
    ...DEFAULT_SETTINGS, ...old, ...nw,
    keys: { ...(old.keys || {}), ...nonEmpty(nw.keys) },
    models: { ...(old.models || {}), ...nonEmpty(nw.models) },
    tmdbKey: nw.tmdbKey || old.tmdbKey || '',
    updated: Math.max(rs.updated || 0, settings.updated || 0),
  };
}
const canon = o => JSON.stringify(o, Object.keys(o).sort());

async function syncNow({ silent = false } = {}) {
  if (!ghReady()) return false;
  if (syncing) { pendingSync = true; return false; }
  syncing = true;
  setSyncState('busy');
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const { doc, sha } = await ghPull();
      const prevTmdb = settings.tmdbKey;
      const rm = doc?.marks || {};
      let changedLocal = false, needPush = !doc;

      for (const [id, m] of Object.entries(rm)) {
        const l = marks[id];
        if (!l || (m.updated || 0) > (l.updated || 0)) { marks[id] = m; changedLocal = true; }
      }
      for (const [id, l] of Object.entries(marks)) {
        const m = rm[id];
        if (!m || (l.updated || 0) > (m.updated || 0)) needPush = true;
      }
      const merged = mergeSettings(doc?.settings);
      if (canon(merged) !== canon(settings)) { Object.assign(settings, merged); changedLocal = true; }
      if (!doc?.settings || canon(merged) !== canon({ ...DEFAULT_SETTINGS, ...doc.settings })) needPush = true;

      if (changedLocal) { saveSettings(false); saveMarks(false); onRemoteChange(prevTmdb); }
      if (!needPush) break;

      const r = await ghFetch(contentsPath(), {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: `CineTeca: sincronización ${new Date().toISOString()}`, content: b64e(JSON.stringify(buildDoc())), ...(sha ? { sha } : {}) }),
      });
      if ((r.status === 409 || r.status === 422) && attempt < 2) continue; // otro dispositivo escribió a la vez: reintentar
      if (!r.ok) throw new Error(await ghErr(r));
      break;
    }
    gh.last = Date.now();
    saveGh();
    setSyncState('ok');
    return true;
  } catch (e) {
    setSyncState('err', e.message);
    if (!silent) toast('Sincronización: ' + e.message, 'error');
    return false;
  } finally {
    syncing = false;
    if (pendingSync) { pendingSync = false; syncNow({ silent: true }); }
  }
}
function onRemoteChange(prevTmdb) {
  updateCounts();
  refreshAllActs();
  syncFilterUI();
  if (!state.started) return; // el arranque inicial ya llamará a start()
  if (settings.tmdbKey && settings.tmdbKey !== prevTmdb) start();
  else if (state.view !== 'discover') loadResults(true);
}

function openSync() {
  $('#ghToken').value = gh.token;
  $('#ghRepo').value = gh.repo;
  $('#ghPath').value = gh.path;
  setSyncState(ghReady() ? (gh.last ? 'ok' : '') : '');
  openModal('syncModal');
}
async function ghConnect() {
  gh.token = $('#ghToken').value.trim();
  gh.path = $('#ghPath').value.trim() || 'cineteca-data.json';
  let repo = $('#ghRepo').value.trim().replace(/^https:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/$/, '');
  if (!gh.token) { toast('Pega tu token de GitHub', 'error'); return; }
  try {
    if (!repo.includes('/')) {
      const r = await ghFetch('/user');
      if (!r.ok) throw new Error(await ghErr(r));
      repo = `${(await r.json()).login}/${repo || 'cineteca-data'}`;
    }
  } catch (e) { setSyncState('err', e.message); toast(e.message, 'error'); return; }
  gh.repo = repo;
  $('#ghRepo').value = repo;
  saveGh();
  if (await syncNow()) toast('☁️ Sincronización activada', 'ok');
}
function ghDisconnect() {
  Object.assign(gh, { token: '', repo: '', last: 0 });
  saveGh();
  $('#ghToken').value = '';
  setSyncState('');
  toast('Este dispositivo ya no sincroniza (tus datos siguen en GitHub).');
}

/* =====================================================================
   Arranque y eventos
   ===================================================================== */
function showSetup(msg) {
  $('#setup').hidden = false;
  $('#grid').hidden = true;
  $('.toolbar').hidden = true;
  if (msg) $('#setupMsg').innerHTML = `<span class="error">${esc(msg)}</span>`;
}
function hideSetup() { $('#setup').hidden = true; $('#grid').hidden = false; $('.toolbar').hidden = false; }

async function start() {
  if (!settings.tmdbKey) { showSetup(); return; }
  hideSetup();
  try {
    GENRES = (await tmdb('/genre/movie/list')).genres;
  } catch (e) {
    if (/TMDB 401/.test(e.message)) { showSetup('La clave de TMDB no es válida. Revísala.'); return; }
    toast(e.message, 'error');
  }
  state.started = true;
  applyFilters();
}

function bind() {
  // Pestañas
  $('#tabs').addEventListener('click', e => { const t = e.target.closest('.tab'); if (t) setView(t.dataset.view); });

  // Clicks globales (marcas, abrir ficha, quitar filtros, personas…)
  document.addEventListener('click', e => {
    const act = e.target.closest('.act');
    if (act) { e.stopPropagation(); toggleMark(+act.dataset.id, act.dataset.act); return; }
    const pl = e.target.closest('[data-pid]');
    if (pl) {
      closeModal('detailModal'); closeModal('recoModal');
      if (state.view !== 'discover') setView('discover');
      addPerson(pl.dataset.role, { id: +pl.dataset.pid, name: pl.dataset.pname });
      toast(`Mostrando películas de ${pl.dataset.pname}`);
      return;
    }
    const gp = e.target.closest('[data-genre]');
    if (gp) { closeModal('detailModal'); if (state.view !== 'discover') setView('discover'); addGenre(+gp.dataset.genre); return; }
    const op = e.target.closest('[data-open]');
    if (op) { openDetail(+op.dataset.open); return; }
    const rm = e.target.closest('[data-rm]');
    if (rm) { removeFilter(rm.dataset.rm); return; }
    if (e.target.closest('[data-close]')) { closeModal(e.target.closest('.modal').id); return; }
    if (e.target.classList.contains('modal')) closeModal(e.target.id);
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') { const open = $$('.modal.open').pop(); if (open) closeModal(open.id); else closeFilters(); }
  });

  // Filtros
  $('#genreChips').addEventListener('click', e => {
    const c = e.target.closest('[data-gid]'); if (!c) return;
    const id = +c.dataset.gid, g = state.filters.genres;
    state.filters.genres = g.includes(id) ? g.filter(x => x !== id) : [...g, id];
    applyFilters();
  });
  $('#decadeChips').addEventListener('click', e => {
    const c = e.target.closest('[data-dec]'); if (!c) return;
    const [a, b] = c.dataset.dec.split('-');
    const f = state.filters;
    if (f.yearFrom === a && f.yearTo === b) { f.yearFrom = ''; f.yearTo = ''; } else { f.yearFrom = a; f.yearTo = b; }
    applyFilters();
  });
  const yearChange = () => {
    let a = $('#yearFrom').value.trim(), b = $('#yearTo').value.trim();
    if (a && b && +a > +b) [a, b] = [b, a];
    state.filters.yearFrom = a; state.filters.yearTo = b;
    applyFilters();
  };
  $('#yearFrom').addEventListener('change', yearChange);
  $('#yearTo').addEventListener('change', yearChange);
  $('#sort').addEventListener('change', e => { state.filters.sort = e.target.value; applyFilters(); });
  $('#hideSeen').addEventListener('change', e => { settings.hideSeen = e.target.checked; saveSettings(); loadResults(true); });
  $('#hideDisliked').addEventListener('change', e => { settings.hideDisliked = e.target.checked; saveSettings(); loadResults(true); });
  $('#clearFilters').addEventListener('click', () => removeFilter('all:'));
  autocomplete($('#directorInput'), $('#directorAc'), { search: q => searchPeople(q, 'Directing'), onPick: p => addPerson('director', p) });
  autocomplete($('#actorInput'), $('#actorAc'), { search: q => searchPeople(q, 'Acting'), onPick: p => addPerson('actor', p) });

  // Filtros en móvil (panel lateral)
  $('#btnFilters').addEventListener('click', () => { $('#filters').classList.add('open'); $('#filtersBackdrop').classList.add('open'); });
  $('#closeFilters').addEventListener('click', closeFilters);
  $('#filtersBackdrop').addEventListener('click', closeFilters);

  // Buscador principal
  const mode = $('#searchMode'), input = $('#searchInput');
  const placeholders = { title: 'Busca una película…', actor: 'Busca un actor o actriz…', director: 'Busca un director…', genre: 'Busca un género…' };
  mode.addEventListener('change', () => { input.placeholder = placeholders[mode.value]; input.value = ''; mainAc.close(); input.focus(); });
  const mainAc = autocomplete(input, $('#searchAc'), {
    minLen: 1,
    search: q => {
      const m = mode.value;
      if (m === 'genre') return searchGenres(q);
      if (q.length < 2) return [];
      return m === 'title' ? searchMovies(q) : searchPeople(q, m === 'director' ? 'Directing' : 'Acting');
    },
    onPick: it => {
      const m = mode.value;
      if (m === 'title') openDetail(it.id);
      else if (m === 'genre') { if (state.view !== 'discover') setView('discover'); addGenre(it.id); }
      else { if (state.view !== 'discover') setView('discover'); addPerson(m, it); }
    },
  });
  input.addEventListener('keydown', e => {
    if (e.key !== 'Enter' || e.defaultPrevented) return;
    e.preventDefault();
    if (mode.value === 'title') {
      state.filters.query = input.value.trim();
      mainAc.close();
      input.blur();
      applyFilters();
    } else if (!mainAc.pickFirst()) toast('Escribe y elige una opción de la lista');
  });
  input.addEventListener('search', () => { if (mode.value === 'title' && !input.value && state.filters.query) { state.filters.query = ''; applyFilters(); } });

  // Scroll infinito
  new IntersectionObserver(es => { if (es[0].isIntersecting) loadMore(); }, { rootMargin: '600px' }).observe($('#sentinel'));

  // Setup
  $('#setupSave').addEventListener('click', async () => {
    const key = $('#setupKey').value.trim();
    if (!key) return;
    try { await tmdb('/configuration', {}, key); }
    catch (e) { $('#setupMsg').innerHTML = `<span class="error">${esc(e.message)}</span>`; return; }
    settings.tmdbKey = key; saveSettings(); start();
  });
  $('#setupKey').addEventListener('keydown', e => { if (e.key === 'Enter') $('#setupSave').click(); });
  $('#setupSync').addEventListener('click', openSync);

  // Recomendador
  $('#btnReco').addEventListener('click', openReco);
  $('#recoGo').addEventListener('click', recommend);
  $('#recoProvider').addEventListener('change', e => { settings.provider = e.target.value; saveSettings(); renderRecoModelUI(); });
  modelPicker($('#recoModel'), $('#recoModelAc'), () => settings.provider, v => { settings.models[settings.provider] = v; saveSettings(); toast('🤖 Modelo: ' + v, 'ok'); });
  $('#moodChips').addEventListener('click', e => {
    const c = e.target.closest('[data-mood]'); if (!c) return;
    const t = c.dataset.mood;
    reco.moods.has(t) ? reco.moods.delete(t) : reco.moods.add(t);
    c.classList.toggle('on');
  });
  $('#recoGenreChips').addEventListener('click', e => {
    const c = e.target.closest('[data-rgid]'); if (!c) return;
    const id = +c.dataset.rgid;
    reco.genres.has(id) ? reco.genres.delete(id) : reco.genres.add(id);
    c.classList.toggle('on');
  });

  // Ajustes
  $('#btnSettings').addEventListener('click', openSettings);
  $('#setTmdb').addEventListener('change', e => { settings.tmdbKey = e.target.value.trim(); saveSettings(); });
  $('#setProvider').addEventListener('change', e => { settings.provider = e.target.value; saveSettings(); renderProviderFields(); });
  $('#exportData').addEventListener('click', exportData);
  $('#importData').addEventListener('change', e => { if (e.target.files[0]) importData(e.target.files[0]); e.target.value = ''; });
  $('#wipeData').addEventListener('click', () => {
    if (!confirm('¿Borrar todas tus marcas (vistas, me gustan, no me gustan y ver después)? Si tienes la sincronización activa, también se borrarán en tus otros dispositivos.')) return;
    const now = Date.now();
    for (const m of Object.values(marks)) Object.assign(m, { seen: false, later: false, opinion: null, updated: now });
    saveMarks(); updateCounts(); refreshAllActs(); loadResults(true);
    toast('Marcas borradas');
  });

  // Sincronización
  $('#btnSync').addEventListener('click', openSync);
  $('#ghConnect').addEventListener('click', ghConnect);
  $('#ghSyncNow').addEventListener('click', () => ghReady() ? syncNow() : toast('Primero conecta tu GitHub', 'error'));
  $('#ghDisconnect').addEventListener('click', ghDisconnect);
  document.addEventListener('visibilitychange', () => {
    if (!ghReady()) return;
    if (document.visibilityState === 'hidden' && syncTimer) { clearTimeout(syncTimer); syncTimer = null; syncNow({ silent: true }); }
    if (document.visibilityState === 'visible' && Date.now() - gh.last > 30000) syncNow({ silent: true });
  });
}
function closeFilters() { $('#filters').classList.remove('open'); $('#filtersBackdrop').classList.remove('open'); }

(async function init() {
  bind();
  updateCounts();
  setSyncState(ghReady() ? '' : '');
  if (ghReady()) await syncNow({ silent: true });
  start();
})();
