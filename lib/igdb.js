import { supabase } from './supabase.js';
import { getIgdbToken, IGDB_TIMEOUT_MS } from './igdbToken.js';
import { PLATFORMS, monthWindow, buildCacheRows, groupByGame, buildGameDetails, staleReleaseIds } from './transform.js';

const PLATFORM_IDS = Object.keys(PLATFORMS).join(',');

// Suelo de hype al traer datos: elimina de raíz la morralla de 0 hype.
const HYPE_FLOOR = 1;
// Tipos de juego (game_type de IGDB) que entran aunque no tengan hype:
// DLC, Expansion, Standalone Expansion, Season y Update. Se añaden a IGDB
// poco antes de salir, así que casi nunca llegan a acumular hype.
const NO_HYPE_TYPES = '1,2,4,7,14';

// Frescura de la caché de un mes y de las fechas de un juego seguido.
const TTL_MS = 12 * 60 * 60 * 1000; // 12 horas
// Frescura de la ficha de un juego (resumen, géneros…: cambian poco).
const DETAILS_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 días

const IGDB_URL = 'https://api.igdb.com/v4/release_dates';
const IGDB_GAMES_URL = 'https://api.igdb.com/v4/games';
const IGDB_TTB_URL = 'https://api.igdb.com/v4/game_time_to_beats';
const PAGE = 500; // máximo de filas por petición en IGDB
const DB_PAGE = 1000; // máximo de filas por petición en Supabase (max-rows)
const ID_BATCH = 200; // ids por petición con .in(...) (mantiene la URL corta)

// Columnas de una fecha en caché + datos del juego (embebido por la FK
// release_dates -> games_cache).
const RELEASE_SELECT =
  'igdb_release_id, igdb_game_id, release_date, date_precision, platform, region, human, games_cache(name, cover_image_id, hypes, url)';

// ------------------------------------------------------------
//  Helpers
// ------------------------------------------------------------

// supabase-js no lanza excepciones: devuelve { error }. Lo convertimos
// en throw para que un fallo de escritura corte el proceso a tiempo.
function check({ error }, what) {
  if (error) throw new Error(`Supabase (${what}): ${error.message}`);
}

// POST a IGDB. Un 401 con un token que aún no caducaba significa que lo han
// revocado: pedimos otro y reintentamos una sola vez.
async function igdbPost(url, body) {
  const post = (token) => fetch(url, {
    method: 'POST',
    headers: {
      'Client-ID': process.env.TWITCH_CLIENT_ID,
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    },
    body,
    signal: AbortSignal.timeout(IGDB_TIMEOUT_MS),
  });

  let res = await post(await getIgdbToken());
  if (res.status === 401) res = await post(await getIgdbToken({ forceRefresh: true }));
  if (!res.ok) {
    throw new Error(`IGDB ${res.status}: ${await res.text()}`);
  }
  return res.json();
}

// ------------------------------------------------------------
//  1) Traer fechas de lanzamiento desde IGDB (con paginación)
// ------------------------------------------------------------

async function fetchReleasesFromIgdb(where) {
  const all = [];
  let offset = 0;

  // Llamadas secuenciales: cada round-trip tarda bastante más de 250 ms,
  // así que nunca rozamos el límite de 4 peticiones/segundo de IGDB.
  // Ordenamos por id (único) para que la paginación con offset sea estable;
  // el orden por hype se aplica después, al agrupar.
  while (true) {
    const page = await igdbPost(IGDB_URL, `
      fields id, date, human, platform, release_region,
             game.id, game.name, game.cover.image_id,
             game.hypes, game.url;
      where ${where};
      sort id asc;
      limit ${PAGE};
      offset ${offset};
    `);
    all.push(...page);

    // Si la página vino llena (500), asumimos que hay más y seguimos.
    if (page.length < PAGE) break;
    offset += PAGE;
  }

  return all;
}

function fetchMonthFromIgdb(start, end) {
  return fetchReleasesFromIgdb(`date >= ${start} & date < ${end}
      & platform = (${PLATFORM_IDS})
      & (game.hypes >= ${HYPE_FLOOR} | game.game_type = (${NO_HYPE_TYPES}))`);
}

// ------------------------------------------------------------
//  2) Guardar en Supabase
//     Upsert de lo nuevo + borrado de lo que ya no viene en la
//     respuesta (fechas viejas que IGDB reemplazó por otras, como
//     un retraso o un adelanto de lanzamiento).
// ------------------------------------------------------------

async function upsertRows({ games, releases }) {
  if (games.length) {
    // updated_at solo tiene default en el INSERT: en un upsert que actualiza
    // hay que mandarlo para que refleje la última descarga.
    const updatedAt = new Date().toISOString();
    check(
      await supabase
        .from('games_cache')
        .upsert(games.map((g) => ({ ...g, updated_at: updatedAt })), { onConflict: 'igdb_game_id' }),
      'upsert games_cache'
    );
  }
  if (releases.length) {
    check(await supabase.from('release_dates').upsert(releases, { onConflict: 'igdb_release_id' }), 'upsert release_dates');
  }
}

async function deleteReleases(ids) {
  for (let i = 0; i < ids.length; i += ID_BATCH) {
    check(
      await supabase
        .from('release_dates')
        .delete()
        .in('igdb_release_id', ids.slice(i, i + ID_BATCH)),
      'limpieza release_dates'
    );
  }
}

// Clave de cache_meta con la última comprobación de un juego (ver refreshGames).
const gameKey = (id) => `game:${id}`;

async function forgetGameChecks(gameIds) {
  for (let i = 0; i < gameIds.length; i += ID_BATCH) {
    check(
      await supabase
        .from('cache_meta')
        .delete()
        .in('cache_key', gameIds.slice(i, i + ID_BATCH).map(gameKey)),
      'limpieza cache_meta'
    );
  }
}

async function storeMonth(month, start, end, { games, releases }) {
  // Las escrituras no van en una transacción. Si una falla, check() lanza y
  // NO llegamos ni al borrado ni a marcar el mes como fresco: lo ya escrito
  // se queda, no se pierde nada y el mes se reintenta en la próxima visita.
  await upsertRows({ games, releases });

  // Limpieza: cualquier release_date que cayera en la ventana de este mes
  // y no esté entre los ids que acabamos de recibir, ya no es válido
  // (IGDB lo movió a otra fecha o lo retiró). Lo borramos.
  // Si IGDB devolvió el mes vacío no borramos nada: es mucho más probable
  // una respuesta anómala que un mes que de repente se queda sin juegos.
  // Calculamos los ids obsoletos aquí y los borramos por lotes, en vez de
  // mandar un "NOT IN (todos los ids frescos)" que podría desbordar la URL.
  if (releases.length) {
    const freshIds = new Set(releases.map((r) => r.igdb_release_id));
    const cached = await readMonthFromCache(start, end, 'igdb_release_id, igdb_game_id');
    const gone = cached.filter((r) => !freshIds.has(r.igdb_release_id));
    // Que falte en este mes no dice dónde está ahora: puede haberse retrasado o
    // haberse quedado sin hype. Marcamos esos juegos como no comprobados ANTES de
    // borrar, para que "Mi lista" pida sus fechas otra vez y no salga "Sin fecha".
    await forgetGameChecks([...new Set(gone.map((r) => r.igdb_game_id))]);
    await deleteReleases(gone.map((r) => r.igdb_release_id));
  }

  // Marcamos el mes como descargado (incluso si vino vacío, para no
  // volver a pegarle a IGDB dentro del TTL).
  const fetchedAt = new Date().toISOString();
  check(
    await supabase
      .from('cache_meta')
      .upsert({ cache_key: month, fetched_at: fetchedAt }, { onConflict: 'cache_key' }),
    'upsert cache_meta'
  );
  return fetchedAt;
}

// ------------------------------------------------------------
//  3) Leer un mes desde la caché
// ------------------------------------------------------------

async function readMonthFromCache(start, end, columns = RELEASE_SELECT) {
  const startDate = new Date(start * 1000).toISOString().slice(0, 10);
  const endDate = new Date(end * 1000).toISOString().slice(0, 10);

  // Supabase corta cada respuesta en DB_PAGE filas, así que paginamos
  // (ordenando por la PK para que las páginas no se solapen).
  const all = [];
  for (let from = 0; ; from += DB_PAGE) {
    const { data, error } = await supabase
      .from('release_dates')
      .select(columns)
      .gte('release_date', startDate)
      .lt('release_date', endDate)
      .order('igdb_release_id')
      .range(from, from + DB_PAGE - 1);

    if (error) throw error;
    all.push(...(data ?? []));
    if (!data || data.length < DB_PAGE) break;
  }
  return all;
}

// Hora de la última descarga del mes, o null si nunca se descargó.
async function monthFetchedAt(month) {
  const { data, error } = await supabase
    .from('cache_meta')
    .select('fetched_at')
    .eq('cache_key', month)
    .maybeSingle();

  if (error) throw error;
  return data?.fetched_at ?? null;
}

function isFresh(fetchedAt, ttl = TTL_MS) {
  return fetchedAt != null && Date.now() - new Date(fetchedAt).getTime() < ttl;
}

// ------------------------------------------------------------
//  4) Juegos concretos (para "Mi lista"), con todas sus fechas
// ------------------------------------------------------------

// Lee todas las filas de release_dates de estos juegos (columns: qué columnas).
async function readGamesFromCache(ids, columns = RELEASE_SELECT) {
  const all = [];
  for (let i = 0; i < ids.length; i += ID_BATCH) {
    const batch = ids.slice(i, i + ID_BATCH);
    for (let from = 0; ; from += DB_PAGE) {
      const { data, error } = await supabase
        .from('release_dates')
        .select(columns)
        .in('igdb_game_id', batch)
        .order('igdb_release_id')
        .range(from, from + DB_PAGE - 1);

      if (error) throw error;
      all.push(...(data ?? []));
      if (!data || data.length < DB_PAGE) break;
    }
  }
  return all;
}

// Actualiza las fechas de los juegos que llevan más de TTL_MS sin comprobarse:
// sin esto, un retraso no se vería hasta que alguien abriera el mes antiguo.
// La última comprobación se apunta en cache_meta con la clave "game:<id>".
// Como en las fichas, solo se atienden juegos ya conocidos: así el endpoint
// público no sirve para descargar de IGDB cualquier id.
async function refreshGames(ids) {
  const [{ data: known, error: knownError }, { data: checked, error: checkedError }] = await Promise.all([
    supabase.from('games_cache').select('igdb_game_id').in('igdb_game_id', ids),
    supabase.from('cache_meta').select('cache_key, fetched_at').in('cache_key', ids.map(gameKey)),
  ]);
  if (knownError) throw knownError;
  if (checkedError) throw checkedError;

  const checkedAt = new Map(checked.map((c) => [c.cache_key, c.fetched_at]));
  const stale = known
    .map((g) => g.igdb_game_id)
    .filter((id) => !isFresh(checkedAt.get(gameKey(id))));
  if (!stale.length) return;

  // Sin filtro de hype: si lo sigues te interesa aunque ya no llegue al suelo.
  const rows = await fetchReleasesFromIgdb(`game = (${stale.join(',')}) & platform = (${PLATFORM_IDS})`);
  const fresh = buildCacheRows(rows);
  await upsertRows(fresh);

  const cached = await readGamesFromCache(stale, 'igdb_release_id, igdb_game_id');
  await deleteReleases(staleReleaseIds(cached, fresh.releases));

  const fetchedAt = new Date().toISOString();
  check(
    await supabase
      .from('cache_meta')
      .upsert(stale.map((id) => ({ cache_key: gameKey(id), fetched_at: fetchedAt })), { onConflict: 'cache_key' }),
    'upsert cache_meta'
  );
}

export async function getGamesByIds(ids) {
  try {
    await refreshGames(ids);
  } catch (err) {
    // Igual que con los meses: mejor fechas algo viejas que ninguna.
    console.error('No se pudieron refrescar los juegos; sirvo la caché:', err);
  }
  // Un juego que no esté en caché simplemente no aparece: el navegador usa lo
  // que guardó.
  return groupByGame(null, await readGamesFromCache(ids)).games;
}

// ------------------------------------------------------------
//  5) Ficha de un juego (resumen, géneros, compañías, capturas…)
//     Se pide bajo demanda al abrir la ficha y se guarda en game_details.
// ------------------------------------------------------------

// data es null si IGDB no devuelve el juego. ttbFailed: no se pudo saber la
// duración, que no es lo mismo que no tenerla.
async function fetchDetailsFromIgdb(id) {
  let ttbFailed = false;
  // Dos peticiones a la vez: no rozan el límite de 4 por segundo
  const [games, ttbs] = await Promise.all([
    igdbPost(IGDB_GAMES_URL, `
      fields summary, genres.name, game_modes.name,
             involved_companies.company.name, involved_companies.developer,
             involved_companies.publisher, screenshots.image_id,
             videos.video_id, videos.name, aggregated_rating, total_rating;
      where id = ${id};
    `),
    // La duración es opcional: si falla, la ficha sale sin ella.
    igdbPost(IGDB_TTB_URL, `
      fields hastily, normally, completely, count;
      where game_id = ${id};
    `).catch((err) => {
      console.error('IGDB falló al pedir la duración:', err);
      ttbFailed = true;
      return [];
    }),
  ]);
  return { data: games[0] ? buildGameDetails(games[0], ttbs[0]) : null, ttbFailed };
}

// Devuelve los detalles, o null si el juego no está en la caché. Solo
// atendemos juegos que ya salen en algún calendario: así el endpoint
// público no sirve para descargar de IGDB cualquier id.
export async function getGameDetails(id) {
  const [{ data: known, error: knownError }, { data: cached, error: cachedError }] = await Promise.all([
    supabase.from('games_cache').select('igdb_game_id').eq('igdb_game_id', id).maybeSingle(),
    supabase.from('game_details').select('data, fetched_at').eq('igdb_game_id', id).maybeSingle(),
  ]);
  if (knownError) throw knownError;
  if (cachedError) throw cachedError;
  if (!known) return null;
  if (cached && isFresh(cached.fetched_at, DETAILS_TTL_MS)) return cached.data;

  try {
    const { data, ttbFailed } = await fetchDetailsFromIgdb(id);
    // Sin juego no guardamos nada: una ficha vacía pisaría a una buena 7 días.
    if (!data) return cached?.data ?? buildGameDetails();
    // Sin saber la duración, mantenemos la que hubiera y tampoco guardamos: si no,
    // un fallo de un momento la borraría 7 días.
    if (ttbFailed) return { ...data, timeToBeat: cached?.data.timeToBeat ?? null };
    check(
      await supabase
        .from('game_details')
        .upsert({ igdb_game_id: id, data, fetched_at: new Date().toISOString() }, { onConflict: 'igdb_game_id' }),
      'upsert game_details'
    );
    return data;
  } catch (err) {
    // Igual que con los meses: mejor una ficha caducada que ninguna.
    if (cached) {
      console.error('IGDB falló; sirvo la ficha previa:', err);
      return cached.data;
    }
    throw err;
  }
}

// ------------------------------------------------------------
//  Orquestación: el cache-aside completo
// ------------------------------------------------------------

export async function getCalendar(month) {
  const { start, end } = monthWindow(month);
  let fetchedAt = await monthFetchedAt(month);

  if (!isFresh(fetchedAt)) {
    try {
      const rows = await fetchMonthFromIgdb(start, end);
      fetchedAt = await storeMonth(month, start, end, buildCacheRows(rows));
    } catch (err) {
      // Degradación elegante: si IGDB falla pero ya teníamos algo cacheado
      // (aunque esté caducado), servimos lo viejo en vez de romper.
      console.error('IGDB falló; intento servir la caché previa:', err);
      const stale = await readMonthFromCache(start, end);
      if (stale.length === 0) throw err; // no hay nada que rescatar
      return groupByGame(month, stale, fetchedAt);
    }
  }

  const cached = await readMonthFromCache(start, end);
  return groupByGame(month, cached, fetchedAt);
}
