// ============================================================
//  Calendario de lanzamientos — lógica del frontend
// ============================================================

// Si la librería de Supabase no llega (CDN caído, sin red), sin este aviso
// la pantalla se quedaría en blanco: login y app empiezan ocultos.
if (!window.supabase) {
  document.body.insertAdjacentHTML('afterbegin',
    '<p class="empty-msg" role="alert">No se pudo cargar la aplicación. Revisa tu conexión y recarga la página.</p>');
  throw new Error('No se pudo cargar supabase-js');
}

const { createClient } = window.supabase;
const db = createClient(window.APP_CONFIG.SUPABASE_URL, window.APP_CONFIG.SUPABASE_ANON_KEY, {
  global: { fetch: createSessionFetch(window.APP_CONFIG.SUPABASE_ANON_KEY) },
});

// --- Constantes de presentación ---
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const DOW = ['lun', 'mar', 'mié', 'jue', 'vie', 'sáb', 'dom']; // semana de lunes a domingo
const ESTADOS_POSITIVOS = ['interesado', 'reservado', 'comprado'];

// Iconos (SVG en línea, heredan el color del botón vía currentColor)
const LABELS = { interesado: 'Me interesa', reservado: 'Reservado', comprado: 'Comprado', descartado: 'No me interesa' };
const svgIcon = (p) => `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
const ICONS = {
  interesado: svgIcon('<path d="M12 17.75l-6.172 3.245l1.179 -6.873l-5 -4.867l6.9 -1l3.086 -6.253l3.086 6.253l6.9 1l-5 4.867l1.179 6.873z"/>'),
  reservado: svgIcon('<path d="M9 4h6a2 2 0 0 1 2 2v14l-5 -3l-5 3v-14a2 2 0 0 1 2 -2"/>'),
  comprado: svgIcon('<path d="M5 12l5 5l10 -10"/>'),
  descartado: svgIcon('<path d="M18 6l-12 12"/><path d="M6 6l12 12"/>'),
};

// Juegos con este hype o más se destacan
const HOT_THRESHOLD = 30;
const FLAME = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 12c2 -2.96 0 -7 -1 -8c0 3.038 -1.773 4.741 -3 6c-1.226 1.26 -2 3.24 -2 5a6 6 0 1 0 12 0c0 -1.532 -1.056 -3.94 -2 -5c-1.786 3 -2.791 3 -4 2z"/></svg>';

// Regiones de IGDB (release_region) para las fechas de la ficha
const REGIONES = { 1: 'Europa', 2: 'Norteamérica', 3: 'Australia', 4: 'Nueva Zelanda', 5: 'Japón',
  6: 'China', 7: 'Asia', 8: 'Mundial', 9: 'Corea', 10: 'Brasil' };
// Géneros y modos de IGDB (vienen en inglés); lo que no esté aquí sale tal cual
const TRADUCCIONES = {
  Fighting: 'Lucha', Shooter: 'Disparos', Music: 'Música', Platform: 'Plataformas', Puzzle: 'Puzles',
  Racing: 'Conducción', 'Real Time Strategy (RTS)': 'Estrategia en tiempo real', 'Role-playing (RPG)': 'Rol',
  Simulator: 'Simulación', Sport: 'Deportes', Strategy: 'Estrategia', 'Turn-based strategy (TBS)': 'Estrategia por turnos',
  Tactical: 'Táctica', 'Quiz/Trivia': 'Preguntas', Adventure: 'Aventura', 'Visual Novel': 'Novela visual',
  'Card & Board Game': 'Cartas y tablero', 'Single player': 'Un jugador', Multiplayer: 'Multijugador',
  'Co-operative': 'Cooperativo', 'Split screen': 'Pantalla dividida', 'Massively Multiplayer Online (MMO)': 'MMO',
};

// Familia de plataforma -> clase de color para el chip
function platClass(name) {
  if (name.startsWith('PS')) return 'plat-ps';
  if (name.startsWith('Xbox')) return 'plat-xbox';
  if (name.startsWith('Switch')) return 'plat-nintendo';
  return 'plat-pc';
}

// --- Estado de la aplicación ---
const state = {
  section: 'calendar',       // 'calendar' | 'list' (Mi lista)
  date: new Date(),          // apunta a un día del mes mostrado
  view: 'agenda',            // 'agenda' | 'grid'
  scope: 'general',          // 'general' | 'mine'
};
let currentUserId = null;
let gamesById = new Map();    // igdbId -> juego del mes mostrado (de la API)
let trackedMap = new Map();   // igdbId -> { status, name, coverImageId }
let listGamesById = new Map(); // igdbId -> juego con todas sus fechas (Mi lista)
let listFetched = new Set();   // ids ya pedidos a /api/games en esta sesión
let loadedMonth = null;        // mes que hay en gamesById
let undoTimer = null;
let loadSeq = 0;               // descarta respuestas de meses que ya no se muestran
let trackedLoaded = false;     // tus estados se cargan una vez por sesión, no por mes
let detailsById = new Map();   // igdbId -> ficha de /api/game (resumen, géneros…)
let sheetId = null;            // juego cuya ficha está abierta
let boughtOpen = false;        // grupo "Comprado" de Mi lista desplegado
const saveQueues = new Map();  // igdbId -> último guardado pendiente de ese juego
let changeSeq = 0;             // cuenta los cambios de estado hechos aquí…
const lastChange = new Map();  // …igdbId -> número del último (ver loadTracked)

// Con "reducir movimiento" activado en el sistema, los saltos son instantáneos.
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const scrollMode = () => (reducedMotion.matches ? 'auto' : 'smooth');

// Rango de meses que acepta la API (ver MAX_YEARS_AWAY en api/calendar.js)
const YEARS_AWAY = 3;
const MIN_MONTH = new Date(new Date().getFullYear() - YEARS_AWAY, 0, 1);
const MAX_MONTH = new Date(new Date().getFullYear() + YEARS_AWAY, 11, 1);

// ============================================================
//  AUTENTICACIÓN
// ============================================================

async function init() {
  const { data: { session } } = await db.auth.getSession();
  if (session) {
    currentUserId = session.user.id;
    showApp();
  } else {
    show('login');
  }
}

document.getElementById('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = document.getElementById('email').value.trim();
  const password = document.getElementById('password').value;
  const errEl = document.getElementById('login-error');
  errEl.textContent = '';

  const { data, error } = await db.auth.signInWithPassword({ email, password });
  if (error) {
    errEl.textContent = 'No se pudo entrar. Revisa el email y la contraseña.';
    return;
  }
  e.target.reset(); // que no se queden escritos para cuando se cierre la sesión
  currentUserId = data.user.id;
  showApp();
});

// scope local: borra la sesión de este dispositivo aunque no haya red. (Con la
// versión 2.120.0 el valor por defecto, global, sin red no cierra nada.) Con el
// token caducado y sin red, supabase-js tarda unos 25 s en rendirse.
document.getElementById('logout').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  btn.textContent = 'Saliendo…';
  try {
    await db.auth.signOut({ scope: 'local' });
  } finally {
    btn.disabled = false;
    btn.textContent = 'Salir';
  }
  endSession();
});

// --- Modo noche ---
// El <head> ya pone data-theme antes de pintar. Aquí va el botón y seguir
// al sistema mientras no se haya elegido a mano.
const darkQuery = matchMedia('(prefers-color-scheme: dark)');
const themeBtn = document.getElementById('theme');
const THEME_ICONS = {
  dark: svgIcon('<path d="M12 3c.132 0 .263 0 .393 0a7.5 7.5 0 0 0 7.92 12.446a9 9 0 1 1 -8.313 -12.454z"/>'), // luna
  light: svgIcon('<circle cx="12" cy="12" r="4"/><path d="M3 12h1m8 -9v1m8 8h1m-9 8v1m-6.4 -15.4l.7 .7m12.1 -.7l-.7 .7m0 11.4l.7 .7m-12.1 -.7l-.7 .7"/>'), // sol
};

// El botón muestra el tema al que cambiarías
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]').content = theme === 'dark' ? '#1a1a18' : '#534ab7';
  const next = theme === 'dark' ? 'light' : 'dark';
  themeBtn.innerHTML = THEME_ICONS[next];
  themeBtn.setAttribute('aria-label', next === 'dark' ? 'Activar modo noche' : 'Activar modo claro');
}

themeBtn.addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  const system = darkQuery.matches ? 'dark' : 'light';
  // Elegir el mismo tema que el sistema olvida la elección: vuelve a seguirlo
  try {
    if (next === system) localStorage.removeItem('theme');
    else localStorage.setItem('theme', next);
  } catch { /* sin localStorage (modo privado): vale para esta visita */ }
  applyTheme(next);
});

darkQuery.addEventListener('change', (e) => {
  let saved = null;
  try { saved = localStorage.getItem('theme'); } catch { /* igual que arriba */ }
  if (!saved) applyTheme(e.matches ? 'dark' : 'light');
});

applyTheme(document.documentElement.dataset.theme);

// Si la sesión se cierra por otra vía (otra pestaña, refresh token caducado
// o revocado), volvemos al login en vez de fallar con errores de RLS.
db.auth.onAuthStateChange((event, session) => {
  if (event === 'SIGNED_OUT' || (!session && currentUserId)) endSession();
});

// Olvida todo lo del usuario y vuelve al login
function endSession() {
  currentUserId = null;
  loadSeq++; // una carga en vuelo ya no debe pintar nada
  gamesById = new Map();
  trackedMap = new Map();
  listGamesById = new Map();
  listFetched = new Set();
  loadedMonth = null;
  trackedLoaded = false;
  detailsById = new Map();
  lastChange.clear();
  closeSheet();
  show('login');
}

function show(which) {
  document.getElementById('login').classList.toggle('hidden', which !== 'login');
  document.getElementById('app').classList.toggle('hidden', which !== 'app');
}

function showApp() {
  show('app');
  if (state.section === 'list') loadList();
  else loadAll({ jump: true }); // al abrir, saltar al próximo lanzamiento
}

// ============================================================
//  CARGA DE DATOS
// ============================================================

function monthKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

// Mensaje de error con salida: el botón repite la carga (ver el clic en [data-retry])
const errorHTML = (text) =>
  `<div class="empty-msg"><p>${text}</p><button type="button" class="ghost" data-retry>Reintentar</button></div>`;

document.getElementById('content').addEventListener('click', (e) => {
  if (!e.target.closest('[data-retry]')) return;
  if (state.section === 'list') loadList();
  else loadAll();
});

// quiet: recarga con el mes ya en pantalla. No lo quita mientras llega el nuevo
// y, si falla, se queda.
async function loadAll({ jump = false, quiet = false } = {}) {
  // Si el usuario cambia de mes antes de que llegue la respuesta,
  // la petición antigua queda obsoleta y no debe pisar a la nueva.
  const seq = ++loadSeq;
  updateMonthNav();
  document.getElementById('month-picker').value = monthKey(state.date);
  const content = document.getElementById('content');
  if (!quiet) content.innerHTML = '<p class="empty-msg">Cargando…</p>';
  try {
    // trackedMap ya se mantiene al día con cada cambio local: solo hace
    // falta pedirlo a Supabase la primera vez de la sesión.
    const [calendar] = await Promise.all([
      fetchCalendar(monthKey(state.date)),
      trackedLoaded ? null : loadTracked(),
    ]);
    if (seq !== loadSeq) return;

    gamesById = new Map();
    for (const g of calendar.games) gamesById.set(g.igdbId, g);
    loadedMonth = monthKey(state.date);

    render();
    if (jump && state.view === 'agenda') scrollToNextRelease();
  } catch (err) {
    if (seq !== loadSeq) return;
    console.error(err);
    if (quiet) { showToast(STALE_MSG); return; }
    loadedMonth = null; // si no, "Hoy" creería que el mes ya está pintado
    content.innerHTML = errorHTML('No se pudo cargar el calendario.');
  }
}

async function fetchCalendar(month) {
  const res = await fetch(`/api/calendar?month=${month}`);
  if (!res.ok) throw new Error('API ' + res.status);
  return res.json();
}

const STALE_MSG = 'No se pudo actualizar: ves los datos de antes.';
const TRACKED_PAGE = 1000; // máximo de filas por petición en Supabase (max-rows)

async function loadTracked() {
  const userId = currentUserId;
  // Lo que se esté guardando, primero; y lo que cambies mientras llega la
  // respuesta manda sobre ella, que ya será vieja.
  await Promise.allSettled([...saveQueues.values()]);
  const since = changeSeq;

  // Gracias al RLS, esto solo devuelve TUS filas.
  const rows = [];
  for (let from = 0; ; from += TRACKED_PAGE) {
    const { data, error } = await db.from('tracked_games')
      .select('igdb_game_id, status, game_name, cover_image_id')
      .order('igdb_game_id')
      .range(from, from + TRACKED_PAGE - 1);
    if (userId !== currentUserId) return; // la sesión se cerró mientras tanto
    if (error) throw error;
    rows.push(...data);
    if (data.length < TRACKED_PAGE) break;
  }

  const fresh = new Map();
  for (const row of rows) {
    fresh.set(row.igdb_game_id, { status: row.status, name: row.game_name, coverImageId: row.cover_image_id });
  }
  for (const [id, seq] of lastChange) {
    if (seq <= since) continue;
    if (trackedMap.has(id)) fresh.set(id, trackedMap.get(id));
    else fresh.delete(id);
  }
  trackedMap = fresh;
  trackedLoaded = true;
}

// Mi lista: pide a /api/games los juegos seguidos que aún no tenemos
// (con todas sus fechas, sean del mes que sean) y pinta la lista.
// quiet: como en loadAll.
async function loadList({ quiet = false } = {}) {
  const seq = ++loadSeq;
  const content = document.getElementById('content');
  const showLoading = () => { if (!quiet) content.innerHTML = '<p class="empty-msg">Cargando…</p>'; };
  try {
    if (!trackedLoaded) {
      showLoading();
      await loadTracked();
    }
    const missing = myIds().filter((id) => !listFetched.has(id));
    if (missing.length) {
      showLoading();
      const chunks = [];
      for (let i = 0; i < missing.length; i += 200) chunks.push(missing.slice(i, i + 200));
      const results = await Promise.all(chunks.map(fetchGames));
      for (const g of results.flat()) listGamesById.set(g.igdbId, g);
      for (const id of missing) listFetched.add(id);
    }
    if (seq !== loadSeq) return;
    render();
  } catch (err) {
    if (seq !== loadSeq) return;
    console.error(err);
    if (quiet) { showToast(STALE_MSG); return; }
    content.innerHTML = errorHTML('No se pudo cargar tu lista.');
  }
}

async function fetchGames(ids) {
  const res = await fetch(`/api/games?ids=${ids.join(',')}`);
  if (!res.ok) throw new Error('API ' + res.status);
  return (await res.json()).games;
}

// ============================================================
//  FILTRADO (todo en el navegador)
// ============================================================

function statusOf(igdbId) {
  return trackedMap.get(igdbId)?.status ?? null;
}

// Ids de los juegos que sigo (cualquier estado menos descartado)
function myIds() {
  return [...trackedMap].filter(([, t]) => ESTADOS_POSITIVOS.includes(t.status)).map(([id]) => id);
}

// Busca un juego en lo cargado. Si no está en la caché (p. ej. IGDB lo
// movió a un mes aún no descargado), lo montamos con lo que guardaste.
function findGame(igdbId) {
  const g = listGamesById.get(igdbId) ?? gamesById.get(igdbId);
  if (g) return g;
  const t = trackedMap.get(igdbId);
  if (!t) return null;
  return { igdbId, name: t.name ?? 'Sin título', coverImageId: t.coverImageId ?? null, hypes: 0, url: null, releases: [] };
}

function visibleGames() {
  const all = [...gamesById.values()];

  if (state.scope === 'mine') {
    // Solo míos: los que tengo en un estado positivo este mes.
    return all.filter((g) => ESTADOS_POSITIVOS.includes(statusOf(g.igdbId)));
  }

  // General: todo menos los descartados.
  return all.filter((g) => statusOf(g.igdbId) !== 'descartado');
}

// ============================================================
//  RENDER
// ============================================================

function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Desplaza la página hasta la primera cabecera de día igual o posterior a hoy.
// Usa la altura real de la barra para no esconder el día tras ella.
function scrollToNextRelease() {
  scrollToDay(todayISO());
}

// Desplaza la Agenda hasta el primer día con lanzamientos igual o posterior
// a iso. Medimos la <section> del día y no su cabecera, que al ser sticky
// puede estar "pegada" arriba y dar una posición engañosa.
function scrollToDay(iso, behavior = scrollMode()) {
  let target = null;
  for (const h of document.querySelectorAll('#content .day-head[data-date]')) {
    if (h.dataset.date >= iso) { target = h.closest('.day') ?? h; break; }
  }
  if (!target) return; // no hay nada desde ese día: nos quedamos donde estamos
  // La barra se queda visible durante el salto, así su altura cuenta.
  showTopbar(800);
  const headerH = document.querySelector('.topbar')?.offsetHeight ?? 0;
  const y = target.getBoundingClientRect().top + window.scrollY - headerH - 8;
  window.scrollTo({ top: y, behavior });
}

function render() {
  // Repintar destruye los botones: si el foco estaba en uno de estado
  // (teclado), lo devolvemos al mismo botón de la tarjeta nueva.
  const focused = document.activeElement?.closest?.('#content button[data-action]');
  const focusKey = focused && { id: focused.dataset.id, action: focused.dataset.action };

  const content = document.getElementById('content');
  // Repintar pliega los <details>: recordamos cómo estaba "Comprado".
  const bought = content.querySelector('details[data-group="bought"]');
  if (bought) boughtOpen = bought.open;

  if (state.section === 'list') {
    content.innerHTML = renderList();
  } else if (loadedMonth === monthKey(state.date)) {
    // Si no coincide, el mes está cargando o falló: gamesById aún es el
    // anterior, así que dejamos en pantalla el mensaje de carga o de error.
    const games = visibleGames();
    content.innerHTML = games.length === 0
      ? '<p class="empty-msg">No hay juegos que mostrar con estos filtros.</p>'
      : state.view === 'agenda' ? renderAgenda(games) : renderGrid(games);
  }

  if (focusKey) {
    content.querySelector(`button[data-id="${focusKey.id}"][data-action="${focusKey.action}"]`)?.focus();
  }
  if (sheetId != null) renderSheet();
}

function renderAgenda(games) {
  const { exact, approx } = expandReleases(games);

  // Agrupar por fecha
  const byDate = new Map();
  for (const r of exact) {
    if (!byDate.has(r.dateISO)) byDate.set(r.dateISO, []);
    byDate.get(r.dateISO).push(r);
  }
  const fechas = [...byDate.keys()].sort();

  let html = '';
  for (const iso of fechas) {
    const d = new Date(iso + 'T00:00:00');
    const dow = DOW[(d.getDay() + 6) % 7];
    // Cada día en su <section>: así su cabecera (sticky) se queda arriba
    // mientras haya tarjetas de ese día y la empuja la del siguiente.
    html += `<section class="day"><div class="day-head" data-date="${iso}">${dow} · ${d.getDate()} ${MESES[d.getMonth()]}</div>`;
    html += '<div class="cards">';
    for (const r of byDate.get(iso)) html += cardHTML(r.game, r.platforms);
    html += '</div></section>';
  }

  if (approx.length) {
    html += `<section class="day"><div class="day-head">Sin fecha exacta</div><div class="cards">`;
    for (const r of approx) html += cardHTML(r.game, r.platforms, r.human);
    html += '</div></section>';
  }
  return html;
}

function cardHTML(game, platforms, humanLabel) {
  const s = statusOf(game.igdbId);
  // Todo lo que viene de IGDB se escapa: es una fuente externa editable.
  const cover = game.coverImageId
    ? `<img class="cover" loading="lazy" src="https://images.igdb.com/igdb/image/upload/t_cover_big/${encodeURIComponent(game.coverImageId)}.jpg" alt="">`
    : `<div class="cover placeholder">sin carátula</div>`;

  const plats = chipsHTML(platforms ?? game.releases[0]?.platforms);

  const label = humanLabel ? `<div class="date-approx">${escapeHtml(humanLabel)}</div>` : '';
  const hot = game.hypes >= HOT_THRESHOLD;
  const hypeBadge = `<div class="hype-badge${hot ? ' hot' : ''}">${FLAME} ${game.hypes}</div>`;
  const cardClass = (s && ESTADOS_POSITIVOS.includes(s) ? ` s-${s}` : '') + (hot ? ' hot' : '');

  return `
    <div class="card${cardClass}" data-game="${game.igdbId}">
      ${cover}
      <div class="name">${openButton(game)}</div>
      <div class="platforms">${plats}</div>
      ${label}
      ${hypeBadge}
      ${statusButtons(game)}
    </div>`;
}

// El nombre abre la ficha: es un botón para poder llegar con el teclado
// (con el ratón o el dedo vale pulsar en cualquier parte de la tarjeta).
function openButton(game) {
  return `<button type="button" class="open-sheet" data-open="${game.igdbId}">${escapeHtml(game.name)}</button>`;
}

function chipsHTML(platforms) {
  return (platforms ?? [])
    .map((p) => `<span class="chip ${platClass(p)}">${escapeHtml(p)}</span>`).join('');
}

// Botones de estado de un juego (tarjeta, fila de Mi lista y ficha; en la
// ficha hay sitio para el texto). Los estados son interruptores
// (aria-pressed); descartar es una acción.
function statusButtons(game, withText = false) {
  const s = statusOf(game.igdbId);
  const btn = (action, on, extra = '') => {
    const pressed = action === 'descartado' ? '' : ` aria-pressed="${on}"`;
    const text = withText ? `<span>${LABELS[action]}</span>` : '';
    return `<button data-id="${game.igdbId}" data-action="${action}"${pressed} aria-label="${LABELS[action]}" title="${LABELS[action]}" class="${on ? 'on-' + action : ''} ${extra}">${ICONS[action]}${text}</button>`;
  };
  return `
      <div class="actions${withText ? ' with-text' : ''}">
        ${btn('interesado', s === 'interesado')}
        ${btn('reservado', s === 'reservado')}
        ${btn('comprado', s === 'comprado')}
        ${btn('descartado', false, 'dismiss')}
      </div>`;
}

// ------------------------------------------------------------
//  Mi lista: tus juegos de todos los meses, agrupados por estado
// ------------------------------------------------------------

function renderList() {
  const games = myIds().map(findGame).filter(Boolean);
  if (games.length === 0) {
    return '<p class="empty-msg">Aún no sigues ningún juego. Márcalo con la estrella en el calendario y aparecerá aquí.</p>';
  }

  const g = listGroups(games, statusOf, todayISO());
  const group = (title, entries, collapsed = false, key = '') => {
    if (!entries.length) return '';
    const attr = key ? ` data-group="${key}"` : '';
    const head = `${escapeHtml(title)} <span class="count">${entries.length}</span>`;
    const rows = `<div class="rows">${entries.map(listRowHTML).join('')}</div>`;
    return collapsed
      ? `<details class="day"${attr}${boughtOpen ? ' open' : ''}><summary class="day-head">${head}</summary>${rows}</details>`
      : `<section class="day"${attr}><div class="day-head">${head}</div>${rows}</section>`;
  };

  return group('Me interesa · ya a la venta', g.released)
    + group('Me interesa · próximamente', g.upcoming, false, 'upcoming')
    + group('Reservado', g.reserved)
    + group('Comprado', g.bought, true, 'bought');
}

function listRowHTML({ game, dateISO, label, platforms }) {
  const s = statusOf(game.igdbId);
  const cover = game.coverImageId
    ? `<img class="row-cover" loading="lazy" src="https://images.igdb.com/igdb/image/upload/t_cover_small/${encodeURIComponent(game.coverImageId)}.jpg" alt="">`
    : '<div class="row-cover placeholder"></div>';
  let when = escapeHtml(label ?? 'Sin fecha');
  if (dateISO) {
    const d = new Date(dateISO + 'T00:00:00');
    when = `${d.getDate()} ${MESES[d.getMonth()].slice(0, 3)} ${d.getFullYear()}`;
  }
  return `
    <div class="row s-${s}" data-game="${game.igdbId}">
      ${cover}
      <div class="row-main">
        <div class="name">${openButton(game)}</div>
        <div class="row-meta"><span class="when">${when}</span>${chipsHTML(platforms)}</div>
      </div>
      ${statusButtons(game)}
    </div>`;
}

function renderGrid(games) {
  const { exact, approx } = expandReleases(games);

  // Mapa día-del-mes -> juegos
  const byDay = new Map();
  for (const r of exact) {
    const d = new Date(r.dateISO + 'T00:00:00');
    if (d.getMonth() !== state.date.getMonth()) continue;
    const day = d.getDate();
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(r.game);
  }

  const year = state.date.getFullYear();
  const month = state.date.getMonth();
  const firstDow = (new Date(year, month, 1).getDay() + 6) % 7; // lunes = 0
  const daysInMonth = new Date(year, month + 1, 0).getDate();

  const now = new Date();
  const todayDay = now.getFullYear() === year && now.getMonth() === month ? now.getDate() : null;

  let html = '<div class="grid">';
  for (const d of DOW) html += `<div class="dow">${d}</div>`;
  for (let i = 0; i < firstDow; i++) html += '<div class="cell empty"></div>';

  for (let day = 1; day <= daysInMonth; day++) {
    const list = byDay.get(day) ?? [];
    let mini = '';
    for (const g of list.slice(0, 3)) {
      if (g.hypes >= HOT_THRESHOLD) mini += `<span class="hot">${FLAME} ${escapeHtml(g.name)}</span>`;
      else mini += `<span>${escapeHtml(g.name)}</span>`;
    }
    const more = list.length > 3 ? `<span class="more">+${list.length - 3} más</span>` : '';
    const isToday = day === todayDay;
    const todayClass = isToday ? ' today' : '';
    const current = isToday ? ' aria-current="date"' : '';
    if (!list.length) {
      html += `<div class="cell${todayClass}"${current}><div class="num">${day}</div></div>`;
      continue;
    }
    // Los días con juegos son botones: llevan a ese día en la Agenda.
    // En móvil no caben nombres, así que se ve solo el número de juegos.
    const iso = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const hot = list.some((g) => g.hypes >= HOT_THRESHOLD);
    const label = `${day} de ${MESES[month]}: ${list.length} ${list.length === 1 ? 'juego' : 'juegos'}`;
    html += `<button type="button" class="cell has-games${todayClass}" data-goto="${iso}" aria-label="${label}"${current}>`
      + `<span class="num">${day}</span><span class="mini">${mini}</span>${more}`
      + `<span class="count${hot ? ' hot' : ''}">${hot ? FLAME : ''}${list.length}</span></button>`;
  }
  html += '</div>';

  if (approx.length) {
    html += `<p class="approx">${approx.length} juego(s) este mes sin fecha exacta (míralos en la vista de agenda).</p>`;
  }
  return html;
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Solo aceptamos enlaces http(s): evita cosas como "javascript:..." en el href.
function safeUrl(url) {
  return typeof url === 'string' && /^https?:\/\//i.test(url) ? url : null;
}

// ============================================================
//  MUTACIONES (clic en los botones de estado)
// ============================================================

document.getElementById('content').addEventListener('click', async (e) => {
  // Día de la vista Mes -> ese día en la Agenda
  const cell = e.target.closest('[data-goto]');
  if (cell) {
    state.view = 'agenda';
    setPressed('[data-view]', document.querySelector('[data-view="agenda"]'));
    render();
    scrollToDay(cell.dataset.goto, 'auto');
    return;
  }

  const btn = e.target.closest('button[data-action]');
  if (btn) { handleStatusClick(btn); return; }

  // Cualquier otro punto de una tarjeta o fila -> su ficha
  const item = e.target.closest('[data-game]');
  if (item) openSheet(Number(item.dataset.game));
});

// Botón de estado (en la tarjeta, en la fila de Mi lista o en la ficha)
async function handleStatusClick(btn) {
  const igdbId = Number(btn.dataset.id);
  const action = btn.dataset.action;
  const game = findGame(igdbId);
  if (!game) return;

  const prev = statusOf(igdbId);

  if (action === 'descartado') {
    if (sheetId === igdbId) closeSheet(); // descartado: la ficha ya no pinta nada
    const ok = await changeStatus(game, 'descartado');
    // Deshacer devuelve el juego al estado que tenía (p. ej. 'reservado'),
    // no solo lo "des-descarta".
    if (ok) showToast(`"${game.name}" descartado`, () => changeStatus(game, prev));
  } else {
    // Clic en el estado ya activo => lo quito
    await changeStatus(game, prev === action ? null : action);
  }
}

// ============================================================
//  FICHA DEL JUEGO (ventana flotante)
// ============================================================

const sheet = document.getElementById('game-sheet');

// Abre la ficha al instante con lo que ya tenemos y la completa después:
// los detalles (/api/game) y, si venimos del calendario, todas las
// fechas del juego (/api/games), no solo las de este mes.
function openSheet(igdbId) {
  if (!findGame(igdbId)) return;
  sheetId = igdbId;
  // Un error anterior no es un dato: al volver a abrirla se reintenta.
  if (detailsById.get(igdbId)?.error) detailsById.delete(igdbId);
  renderSheet();
  if (!sheet.open) {
    sheet.showModal();
    // showModal enfoca el primer botón (la ✕) y se le ve el anillo de foco:
    // enfocamos la ficha en sí. Con Tab se sigue llegando a la ✕.
    sheet.focus();
    document.documentElement.classList.add('sheet-open'); // sin scroll de fondo (iOS)
  }
  sheet.scrollTop = 0;

  if (!detailsById.has(igdbId)) {
    fetchDetails(igdbId)
      .then((d) => detailsById.set(igdbId, d))
      .catch((err) => { console.error(err); detailsById.set(igdbId, { error: true }); })
      .finally(() => { if (sheetId === igdbId) renderSheet(); });
  }
  if (!listFetched.has(igdbId)) {
    listFetched.add(igdbId);
    fetchGames([igdbId])
      .then(([g]) => {
        if (!g) return;
        listGamesById.set(igdbId, g);
        if (sheetId === igdbId) renderSheet();
      })
      .catch((err) => { console.error(err); listFetched.delete(igdbId); });
  }
}

async function fetchDetails(igdbId) {
  const res = await fetch(`/api/game?id=${igdbId}`);
  if (!res.ok) throw new Error('API ' + res.status);
  return res.json();
}

function closeSheet() {
  if (sheet.open) sheet.close(); // el evento "close" hace la limpieza
}

sheet.addEventListener('close', () => {
  sheetId = null;
  document.documentElement.classList.remove('sheet-open');
  document.querySelector('#sheet-body .trailer iframe')?.remove(); // si no, el vídeo sigue sonando
  if (lightbox.open) lightbox.close();
});

// ¿Cae fuera de la ficha? El <dialog> también es el target al tocar su margen
// interior, así que hay que mirar las coordenadas.
function outsideSheet(e) {
  const r = sheet.getBoundingClientRect();
  return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
}

// Tiene que empezar y acabar fuera: soltar ahí al seleccionar texto no la cierra.
let pressedOutside = false;
sheet.addEventListener('pointerdown', (e) => { pressedOutside = e.target === sheet && outsideSheet(e); });

sheet.addEventListener('click', (e) => {
  if (e.target.closest('#sheet-close')) { closeSheet(); return; }
  if (e.target === sheet) {
    if (pressedOutside && outsideSheet(e)) closeSheet();
    return;
  }
  // Captura: al visor. Con Ctrl/Cmd/Mayús se deja abrir en otra pestaña.
  const shot = e.target.closest('.shots a');
  if (shot && !(e.ctrlKey || e.metaKey || e.shiftKey)) {
    e.preventDefault();
    const all = [...sheet.querySelectorAll('.shots a')];
    openLightbox(all.map((a) => a.href), all.indexOf(shot));
    return;
  }
  const play = e.target.closest('button[data-trailer]');
  if (play) { playTrailer(play); return; }
  const btn = e.target.closest('button[data-action]');
  if (btn) handleStatusClick(btn);
});

// Cambia la miniatura por el reproductor (youtube-nocookie: sin cookies hasta darle a play)
function playTrailer(btn) {
  const iframe = document.createElement('iframe');
  iframe.src = `https://www.youtube-nocookie.com/embed/${btn.dataset.trailer}?autoplay=1&playsinline=1&rel=0`;
  iframe.title = 'Tráiler';
  iframe.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
  iframe.allowFullscreen = true;
  btn.replaceWith(iframe);
}

// ---- Visor de capturas (otro <dialog>, encima de la ficha) ----
// Escape cierra solo el de arriba: primero el visor y luego la ficha.

const lightbox = document.getElementById('lightbox');
const lightboxImg = document.getElementById('lightbox-img');
let lbUrls = [];
let lbIndex = 0;

function openLightbox(urls, index) {
  lbUrls = urls;
  lightbox.classList.toggle('single', urls.length < 2); // sin flechas si solo hay una
  showShot(index);
  lightbox.showModal();
  lightbox.focus(); // igual que la ficha: sin anillo de foco en la ✕ al abrir
}

// Da la vuelta al llegar a un extremo
function showShot(index) {
  lbIndex = (index + lbUrls.length) % lbUrls.length;
  lightboxImg.src = lbUrls[lbIndex];
  lightboxImg.alt = `Captura ${lbIndex + 1} de ${lbUrls.length}`;
  document.getElementById('lightbox-count').textContent = `${lbIndex + 1} / ${lbUrls.length}`;
}

lightbox.addEventListener('click', (e) => {
  const action = e.target.closest('[data-lb]')?.dataset.lb;
  if (action === 'prev') showShot(lbIndex - 1);
  else if (action === 'next') showShot(lbIndex + 1);
  // La ✕ o cualquier punto fuera de la imagen
  else if (action === 'close' || e.target === lightbox) lightbox.close();
});

lightbox.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowLeft') showShot(lbIndex - 1);
  else if (e.key === 'ArrowRight') showShot(lbIndex + 1);
});

// Deslizar el dedo en el móvil: a la izquierda, siguiente; a la derecha, anterior
let touchX = null;
lightbox.addEventListener('touchstart', (e) => { touchX = e.touches[0].clientX; }, { passive: true });
lightbox.addEventListener('touchend', (e) => {
  if (touchX === null) return;
  const dx = e.changedTouches[0].clientX - touchX;
  touchX = null;
  if (Math.abs(dx) > 50) showShot(lbIndex + (dx < 0 ? 1 : -1));
});

lightbox.addEventListener('close', () => lightboxImg.removeAttribute('src'));

// Rueda del ratón sobre las capturas: mueve la tira en horizontal.
// Si el gesto ya es horizontal (trackpad) o la tira está en un extremo,
// no hacemos nada y la ficha sigue haciendo scroll vertical normal.
sheet.addEventListener('wheel', (e) => {
  const shots = e.target.closest('.shots');
  if (!shots || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
  const atStart = shots.scrollLeft <= 0;
  const atEnd = shots.scrollLeft + shots.clientWidth >= shots.scrollWidth - 1;
  if ((e.deltaY < 0 && atStart) || (e.deltaY > 0 && atEnd)) return;
  e.preventDefault();
  // scrollBy (no scrollLeft) para que el scroll-snap avance a la siguiente captura
  shots.scrollBy({ left: e.deltaY, behavior: scrollMode() });
}, { passive: false });

function renderSheet() {
  const game = findGame(sheetId);
  if (!game) { closeSheet(); return; }
  // Repintar destruye los botones: devolvemos el foco al mismo
  const focused = document.activeElement?.closest?.('#sheet-body button[data-action]');
  const body = document.getElementById('sheet-body');
  const html = sheetHTML(game, detailsById.get(sheetId));
  // Si el tráiler se está viendo, lo dejamos en su sitio y cambiamos lo de
  // alrededor: sacar un iframe del DOM (aunque sea para volver a meterlo)
  // lo recarga y el vídeo vuelve al principio.
  const playing = body.querySelector('.trailer iframe')?.parentElement;
  const tmp = document.createElement('div');
  tmp.innerHTML = html;
  const slot = tmp.querySelector(':scope > .trailer');
  if (playing && slot && slot.dataset.video === playing.dataset.video) {
    const nodes = [...tmp.childNodes];
    const i = nodes.indexOf(slot);
    [...body.childNodes].forEach((n) => { if (n !== playing) n.remove(); });
    playing.before(...nodes.slice(0, i));
    playing.after(...nodes.slice(i + 1));
  } else {
    body.innerHTML = html;
  }
  if (focused) body.querySelector(`button[data-action="${focused.dataset.action}"]`)?.focus();
}

function sheetHTML(game, details) {
  const s = statusOf(game.igdbId);
  const img = (size, id) => `https://images.igdb.com/igdb/image/upload/${size}/${encodeURIComponent(id)}.jpg`;
  const ok = details && !details.error;

  // Cabecera: lo que ya sabemos sin esperar a la red
  const cover = game.coverImageId
    ? `<img class="sheet-cover" src="${img('t_cover_big', game.coverImageId)}" alt="">`
    : '<div class="sheet-cover placeholder">sin carátula</div>';
  const hot = game.hypes >= HOT_THRESHOLD;
  const meta = [`<span class="hype-badge${hot ? ' hot' : ''}">${FLAME} ${game.hypes}</span>`];
  if (ok && details.rating != null) meta.push(`<span class="rating" title="Nota en IGDB">${details.rating}/100</span>`);
  if (ESTADOS_POSITIVOS.includes(s)) meta.push(`<span class="status-tag s-${s}">${LABELS[s]}</span>`);
  const companies = ok ? [...details.developers, ...details.publishers].map(escapeHtml).join(' · ') : '';

  let html = `
    <div class="sheet-head">
      ${cover}
      <div class="sheet-title-box">
        <h2 id="sheet-title">${escapeHtml(game.name)}</h2>
        ${companies ? `<div class="companies">${companies}</div>` : ''}
        <div class="sheet-meta">${meta.join('')}</div>
      </div>
    </div>
    ${statusButtons(game, true)}`;

  // Todas las fechas conocidas, con sus plataformas y regiones
  const releases = sortReleases(game.releases);
  if (releases.length) {
    html += '<h3>Lanzamiento</h3><ul class="sheet-dates">';
    for (const r of releases) {
      let when = escapeHtml(r.human ?? 'Sin fecha');
      if (r.precise && r.date) {
        const d = new Date(r.date + 'T00:00:00');
        when = `${d.getDate()} ${MESES[d.getMonth()]} ${d.getFullYear()}`;
      }
      const regions = (r.regions ?? []).map((id) => escapeHtml(REGIONES[id] ?? `región ${id}`)).join(', ');
      html += `<li><span class="when">${when}</span>${chipsHTML(r.platforms)}${regions ? `<span class="regions">${regions}</span>` : ''}</li>`;
    }
    html += '</ul>';
  }

  // Lo que llega de /api/game
  if (!details) {
    html += '<p class="sheet-note">Cargando detalles…</p>';
  } else if (details.error) {
    html += '<p class="sheet-note">No se pudieron cargar más datos de este juego.</p>';
  } else {
    // Duración según los jugadores de IGDB (solo juegos ya publicados).
    // Las fichas cacheadas antes de añadirla no traen el campo.
    const ttb = details.timeToBeat;
    if (ttb) {
      const parts = [['normally', 'normal'], ['hastily', 'rápido'], ['completely', 'al 100 %']]
        .filter(([k]) => ttb[k] != null)
        .map(([k, label]) => `<span><strong>${ttb[k]} h</strong> ${label}</span>`);
      const count = Number(ttb.count) || 0; // las fichas ya cacheadas traen el dato sin convertir
      const votes = count === 1 ? '1 jugador' : `${count} jugadores`;
      html += `<h3>Duración</h3><div class="ttb">${parts.join('')}<span class="ttb-count">según ${votes} en IGDB</span></div>`;
    }
    const tags = [...details.genres, ...details.modes];
    if (tags.length) {
      html += `<div class="sheet-tags">${tags.map((t) => `<span class="chip">${escapeHtml(TRADUCCIONES[t] ?? t)}</span>`).join('')}</div>`;
    }
    if (details.summary) html += `<p class="sheet-summary">${escapeHtml(details.summary)}</p>`;
    // Solo la miniatura: el reproductor de YouTube pesa y se carga al pulsar
    if (details.trailer) {
      const v = encodeURIComponent(details.trailer);
      html += `<div class="trailer" data-video="${v}">
        <button type="button" data-trailer="${v}" aria-label="Reproducir tráiler">
          <img loading="lazy" src="https://i.ytimg.com/vi/${v}/hqdefault.jpg" alt="">
          <span class="play-icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="28" height="28"><path d="M8 5v14l11-7z" fill="currentColor"/></svg></span>
        </button>
      </div>`;
    }
    if (details.screenshots.length) {
      html += '<div class="shots">' + details.screenshots.map((id) =>
        `<a href="${img('t_1080p', id)}" target="_blank" rel="noopener noreferrer"><img loading="lazy" src="${img('t_screenshot_med', id)}" alt="Captura de ${escapeHtml(game.name)}"></a>`
      ).join('') + '</div>';
    }
  }

  const links = [];
  if (ok && details.trailer) {
    // Por si el vídeo no deja incrustarse
    links.push(`<a href="https://www.youtube.com/watch?v=${encodeURIComponent(details.trailer)}" target="_blank" rel="noopener noreferrer">Abrir en YouTube</a>`);
  }
  const url = safeUrl(game.url);
  if (url) links.push(`<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">Ver en IGDB</a>`);
  if (links.length) html += `<div class="sheet-links">${links.join('')}</div>`;
  return html;
}

// Cambia el estado de un juego (null = sin estado). Es optimista de verdad:
// pinta al instante y guarda después. Si el guardado falla, vuelve atrás
// y avisa. Devuelve true si se guardó.
async function changeStatus(game, status) {
  const prev = statusOf(game.igdbId);
  setLocalStatus(game, status);
  render();

  // Los guardados de un mismo juego van de uno en uno: con dos clics rápidos,
  // si llegaran desordenados, la base de datos se quedaría con el penúltimo.
  const write = () => (status ? saveStatus(game, status) : deleteStatus(game));
  const pending = (saveQueues.get(game.igdbId) ?? Promise.resolve()).then(write, write);
  saveQueues.set(game.igdbId, pending);

  const { error } = await pending;
  if (!error) return true;

  console.error('Error al guardar estado:', error);
  // Solo revertimos si nadie ha vuelto a cambiar el juego mientras tanto.
  if (statusOf(game.igdbId) === status) {
    setLocalStatus(game, prev);
    render();
  }
  showToast('No se pudo guardar el cambio. Inténtalo de nuevo.');
  return false;
}

function setLocalStatus(game, status) {
  lastChange.set(game.igdbId, ++changeSeq);
  if (status) trackedMap.set(game.igdbId, { status, name: game.name, coverImageId: game.coverImageId });
  else trackedMap.delete(game.igdbId);
}

function saveStatus(game, status) {
  return db.from('tracked_games').upsert({
    user_id: currentUserId,
    igdb_game_id: game.igdbId,
    status,
    game_name: game.name,
    cover_image_id: game.coverImageId,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'user_id,igdb_game_id' });
}

function deleteStatus(game) {
  return db.from('tracked_games')
    .delete()
    .eq('user_id', currentUserId)
    .eq('igdb_game_id', game.igdbId);
}

// ============================================================
//  AVISOS (deshacer tras descartar, errores al guardar)
// ============================================================

// Muestra un aviso temporal. Si se pasa onUndo, aparece el botón "Deshacer".
function showToast(text, onUndo) {
  const toast = document.getElementById('undo');
  const btn = document.getElementById('undo-btn');
  // Un <dialog> modal tapa todo lo que queda fuera de él: si la ficha está
  // abierta, el aviso va dentro.
  (sheet.open ? sheet : document.body).append(toast);
  btn.classList.toggle('hidden', !onUndo);
  btn.onclick = onUndo
    ? () => { toast.classList.add('hidden'); onUndo(); }
    : null;
  toast.classList.remove('hidden');
  // El texto, ya visible: si no, los lectores de pantalla pueden no anunciarlo.
  document.getElementById('undo-text').textContent = text;
  clearTimeout(undoTimer);
  undoTimer = setTimeout(() => toast.classList.add('hidden'), 6000);
}

// ============================================================
//  CONTROLES DE LA CABECERA
// ============================================================

// Cambia de mes sin salirse del rango que acepta la API.
function goToMonth(date) {
  const d = new Date(date.getFullYear(), date.getMonth(), 1);
  state.date = d < MIN_MONTH ? MIN_MONTH : d > MAX_MONTH ? MAX_MONTH : d;
  loadAll();
}

// Desactiva las flechas en los extremos del rango.
function updateMonthNav() {
  const y = state.date.getFullYear();
  const m = state.date.getMonth();
  document.getElementById('prev-month').disabled =
    y === MIN_MONTH.getFullYear() && m === MIN_MONTH.getMonth();
  document.getElementById('next-month').disabled =
    y === MAX_MONTH.getFullYear() && m === MAX_MONTH.getMonth();
}

document.getElementById('prev-month').addEventListener('click', () => {
  goToMonth(new Date(state.date.getFullYear(), state.date.getMonth() - 1, 1));
});
document.getElementById('next-month').addEventListener('click', () => {
  goToMonth(new Date(state.date.getFullYear(), state.date.getMonth() + 1, 1));
});

// Salto directo a cualquier mes con el selector
// En iOS la rueda del selector dispara "change" con cada giro, así que allí
// esperamos a que se cierre (al pulsar "Aceptar" el campo pierde el foco).
// En el resto, "change" solo llega al confirmar.
const IS_IOS = /iP(hone|ad|od)/.test(navigator.platform) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); // iPadOS
{
  const picker = document.getElementById('month-picker');
  picker.addEventListener(IS_IOS ? 'blur' : 'change', () => {
    const current = monthKey(state.date);
    // "Restablecer" lo vacía; donde no hay selector de mes (Firefox y Safari de
    // escritorio) es un campo de texto y puede llegar cualquier cosa.
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(picker.value)) { picker.value = current; return; }
    // Al teclear el año, cada cifra dispara "change" ("0002", "0020"…): lo que
    // quede fuera del rango es un año a medio escribir.
    if (picker.value < monthKey(MIN_MONTH) || picker.value > monthKey(MAX_MONTH)) {
      if (IS_IOS) picker.value = current;
      return;
    }
    if (picker.value === current) return;
    const [y, m] = picker.value.split('-').map(Number);
    goToMonth(new Date(y, m - 1, 1));
  });
  // Si se deja a medias, vuelve a enseñar el mes que se está viendo
  if (!IS_IOS) picker.addEventListener('blur', () => { picker.value = monthKey(state.date); });
}

// Mi lista: saltar al primer juego de "Me interesa · próximamente".
function scrollToUpcoming() {
  const target = document.querySelector('#content [data-group="upcoming"]');
  if (!target) return; // no hay ninguno próximo: nos quedamos donde estamos
  showTopbar(800);
  const headerH = document.querySelector('.topbar')?.offsetHeight ?? 0;
  const y = target.getBoundingClientRect().top + window.scrollY - headerH - 8;
  window.scrollTo({ top: y, behavior: scrollMode() });
}

// Volver al mes actual y saltar al próximo lanzamiento. Si ya está
// cargado, basta con desplazarse: no hace falta volver a pedirlo.
// En Mi lista, salta a los próximos juegos.
document.getElementById('today').addEventListener('click', () => {
  if (state.section === 'list') { scrollToUpcoming(); return; }
  const now = new Date();
  if (monthKey(state.date) === monthKey(now) && loadedMonth === monthKey(now)) {
    if (state.view === 'agenda') scrollToNextRelease();
    else window.scrollTo({ top: 0, behavior: scrollMode() }); // la vista Mes cabe casi entera
    return;
  }
  state.date = now;
  loadAll({ jump: true });
});

// Marca el botón elegido de un grupo (visual y para lectores de pantalla)
function setPressed(selector, chosen) {
  document.querySelectorAll(selector).forEach((x) => {
    x.classList.toggle('active', x === chosen);
    x.setAttribute('aria-pressed', String(x === chosen));
  });
}

// Pinta el mes elegido si ya está cargado; si no (cambió antes y su carga
// sigue en curso o falló), lo pide.
function showCalendar() {
  if (loadedMonth === monthKey(state.date)) {
    loadSeq++; // descarta una carga de la lista que siga en vuelo
    render();
  } else {
    loadAll();
  }
}

// Calendario <-> Mi lista. En la lista se ocultan los controles del
// calendario (CSS: body[data-section="list"] .calendar-only).
document.querySelectorAll('[data-section]').forEach((b) => {
  b.addEventListener('click', () => {
    if (state.section === b.dataset.section) return;
    state.section = b.dataset.section;
    document.body.dataset.section = state.section;
    setPressed('[data-section]', b);
    document.getElementById('today').setAttribute('aria-label',
      state.section === 'list' ? 'Ir a los próximos juegos' : 'Ir al mes actual');
    window.scrollTo(0, 0);
    if (state.section === 'list') loadList();
    else showCalendar();
  });
});

document.querySelectorAll('[data-view]').forEach((b) => {
  b.addEventListener('click', () => {
    state.view = b.dataset.view;
    setPressed('[data-view]', b);
    showCalendar();
  });
});

document.querySelectorAll('[data-scope]').forEach((b) => {
  b.addEventListener('click', () => {
    state.scope = b.dataset.scope;
    setPressed('[data-scope]', b);
    showCalendar();
  });
});

// La PWA puede pasar días abierta: al volver tras un rato largo recargamos,
// para ver lo cambiado desde otro dispositivo y las fechas nuevas.
const AWAY_MS = 60 * 60 * 1000; // 1 hora
let hiddenAt = Date.now(); // puede abrirse ya en segundo plano
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hiddenAt = Date.now(); return; }
  if (!currentUserId || Date.now() - hiddenAt < AWAY_MS) return;
  trackedLoaded = false;
  listFetched = new Set();
  // Con algo en pantalla, se actualiza por detrás: el móvil suele despertar sin red
  const painted = !document.querySelector('#content > .empty-msg');
  if (state.section === 'list') loadList({ quiet: painted });
  else loadAll({ quiet: painted && loadedMonth === monthKey(state.date) });
});

// El selector solo ofrece los meses que acepta la API
{
  const picker = document.getElementById('month-picker');
  picker.min = monthKey(MIN_MONTH);
  picker.max = monthKey(MAX_MONTH);
}

// Altura real de la barra (cambia según el ancho) para que las cabeceras
// sticky se peguen justo debajo.
{
  const topbar = document.querySelector('.topbar');
  new ResizeObserver(() => {
    document.documentElement.style.setProperty('--topbar-h', `${topbar.offsetHeight}px`);
  }).observe(topbar);
}

// Móvil: la barra se esconde al bajar y vuelve al subir (CSS:
// body.topbar-hidden). Cerca del principio, o con el foco dentro (p. ej.
// el selector de mes abierto), se queda visible.
let topbarHoldUntil = 0;

// Muestra la barra y no deja esconderla durante holdMs (saltos programados).
function showTopbar(holdMs = 0) {
  document.body.classList.remove('topbar-hidden');
  topbarHoldUntil = Date.now() + holdMs;
}

{
  const topbar = document.querySelector('.topbar');
  const mobile = matchMedia('(max-width: 600px)');
  let lastY = window.scrollY;
  let ticking = false;

  const update = () => {
    ticking = false;
    const y = window.scrollY;
    const delta = y - lastY;
    if (!mobile.matches || y < topbar.offsetHeight || topbar.contains(document.activeElement)) {
      document.body.classList.remove('topbar-hidden');
    } else if (delta > 6) {
      if (Date.now() >= topbarHoldUntil) document.body.classList.add('topbar-hidden');
    } else if (delta < -6) {
      document.body.classList.remove('topbar-hidden');
    } else {
      return; // movimiento pequeño (rebote de iOS): no tocamos lastY
    }
    lastY = y;
  };

  window.addEventListener('scroll', () => {
    if (!ticking) { ticking = true; requestAnimationFrame(update); }
  }, { passive: true });
}

// Arrancar
init();
