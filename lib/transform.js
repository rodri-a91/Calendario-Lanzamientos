// ============================================================
//  Funciones puras del backend: sin red ni Supabase, para poder
//  probarlas aisladas (ver test/transform.test.js).
// ============================================================

// --- Plataformas que nos interesan (id de IGDB -> nombre legible) ---
export const PLATFORMS = {
  6: 'PC',
  48: 'PS4',
  49: 'Xbox One',
  130: 'Switch',
  167: 'PS5',
  169: 'Xbox Series',
  508: 'Switch 2',
};

// "2026-07" -> ventana [start, end) en segundos Unix (UTC).
export function monthWindow(month) {
  const [y, m] = month.split('-').map(Number);
  const start = Math.floor(Date.UTC(y, m - 1, 1) / 1000); // 1.º del mes
  const end = Math.floor(Date.UTC(y, m, 1) / 1000);       // 1.º del mes siguiente
  return { start, end };
}

// IGDB da las fechas exactas como "Dec 31, 2026" (coma + año) y las
// aproximadas como "Q4 2026", "2026" o "TBD". Nos apoyamos en el texto
// para no depender del enum de precisión (que IGDB ha ido cambiando).
export function isPreciseDate(human) {
  return /\d{1,2},\s*\d{4}/.test(human || '');
}

// Región de la fecha (release_date_regions de IGDB: 1 Europa, 2 Norteamérica,
// 5 Japón, 8 mundial…). El antiguo campo "region" ya no viene relleno.
export function regionOf(r) {
  return r.release_region != null ? String(r.release_region) : null;
}

// ------------------------------------------------------------
//  Respuesta cruda de IGDB -> filas para la caché
// ------------------------------------------------------------

export function buildCacheRows(rows) {
  const gamesById = new Map(); // deduplica juegos
  const releases = [];

  for (const r of rows) {
    const g = r.game;
    if (!g) continue;

    if (!gamesById.has(g.id)) {
      gamesById.set(g.id, {
        igdb_game_id: g.id,
        name: g.name ?? 'Sin título',
        cover_image_id: g.cover?.image_id ?? null,
        hypes: g.hypes ?? 0,
        url: g.url ?? null,
      });
    }

    releases.push({
      igdb_release_id: r.id,
      igdb_game_id: g.id,
      release_date: r.date ? new Date(r.date * 1000).toISOString().slice(0, 10) : null,
      date_precision: isPreciseDate(r.human) ? 'exacta' : 'aproximada',
      platform: PLATFORMS[r.platform] ?? String(r.platform),
      region: regionOf(r),
      human: r.human ?? null,
    });
  }

  return { games: [...gamesById.values()], releases };
}

// Fechas en caché de unos juegos que IGDB ya no devuelve. Si un juego vino sin
// ninguna fecha, conservamos las suyas: es más probable una respuesta anómala
// (el mismo criterio que con un mes vacío).
export function staleReleaseIds(cached, freshReleases) {
  const freshIds = new Set(freshReleases.map((r) => r.igdb_release_id));
  const gamesWithData = new Set(freshReleases.map((r) => r.igdb_game_id));
  return cached
    .filter((r) => gamesWithData.has(r.igdb_game_id) && !freshIds.has(r.igdb_release_id))
    .map((r) => r.igdb_release_id);
}

// ------------------------------------------------------------
//  Filas de la caché -> calendario del mes agrupado por juego
// ------------------------------------------------------------

export function groupByGame(month, rows, fetchedAt) {
  const games = new Map();

  for (const r of rows) {
    const meta = r.games_cache ?? {};

    if (!games.has(r.igdb_game_id)) {
      games.set(r.igdb_game_id, {
        igdbId: r.igdb_game_id,
        name: meta.name ?? 'Sin título',
        coverImageId: meta.cover_image_id ?? null,
        hypes: meta.hypes ?? 0,
        url: meta.url ?? null,
        byDate: new Map(), // agrupa las plataformas que comparten la misma fecha
      });
    }

    const game = games.get(r.igdb_game_id);
    // Fecha y texto: "Q4 2026" y "2026" llegan con fecha 31 de diciembre, igual
    // que un "Dec 31, 2026" real, y no deben mezclarse.
    const key = `${r.release_date}|${r.human}`;

    if (!game.byDate.has(key)) {
      game.byDate.set(key, {
        date: r.release_date,
        human: r.human,
        precise: r.date_precision === 'exacta',
        platforms: new Set(),
        regions: new Set(),
      });
    }
    const rel = game.byDate.get(key);
    rel.platforms.add(r.platform);
    if (r.region != null) rel.regions.add(r.region);
  }

  const list = [...games.values()].map((g) => ({
    igdbId: g.igdbId,
    name: g.name,
    coverImageId: g.coverImageId,
    hypes: g.hypes,
    url: g.url,
    releases: [...g.byDate.values()].map((rel) => ({
      date: rel.date,
      human: rel.human,
      precise: rel.precise,
      platforms: [...rel.platforms],
      regions: [...rel.regions],
    })),
  }));

  list.sort((a, b) => b.hypes - a.hypes); // lo más esperado, primero

  // fetchedAt: cuándo se descargó de verdad el mes de IGDB (null si no consta).
  return { month, fetchedAt: fetchedAt ?? null, games: list };
}

// ------------------------------------------------------------
//  Ficha de un juego (respuesta de /v4/games) -> detalles compactos
// ------------------------------------------------------------

const MAX_SCREENSHOTS = 6;

// Segundos de IGDB -> horas enteras (mínimo 1), o null si no hay dato
const toHours = (s) => (s > 0 ? Math.max(1, Math.round(s / 3600)) : null);

// ttb: fila de /v4/game_time_to_beats (duración que envían los jugadores).
// Solo existe para juegos ya publicados; si no hay, timeToBeat es null.
export function buildGameDetails(g = {}, ttb = {}) {
  const companies = g.involved_companies ?? [];
  const names = (pick) => [...new Set(companies.filter(pick).map((c) => c.company?.name).filter(Boolean))];
  // Preferimos un vídeo que se llame "trailer"; si no, el primero.
  const videos = (g.videos ?? []).filter((v) => v.video_id);
  const trailer = videos.find((v) => /trailer/i.test(v.name ?? '')) ?? videos[0];
  const rating = g.aggregated_rating ?? g.total_rating;
  const times = { hastily: toHours(ttb.hastily), normally: toHours(ttb.normally), completely: toHours(ttb.completely) };
  const hasTimes = Object.values(times).some((h) => h != null);
  return {
    summary: g.summary ?? null,
    genres: (g.genres ?? []).map((x) => x.name).filter(Boolean),
    modes: (g.game_modes ?? []).map((x) => x.name).filter(Boolean),
    developers: names((c) => c.developer),
    publishers: names((c) => c.publisher && !c.developer),
    screenshots: (g.screenshots ?? []).map((s) => s.image_id).filter(Boolean).slice(0, MAX_SCREENSHOTS),
    trailer: trailer?.video_id ?? null,
    rating: rating != null ? Math.round(rating) : null,
    timeToBeat: hasTimes ? { ...times, count: Number(ttb.count) || 0 } : null,
  };
}
