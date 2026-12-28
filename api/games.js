import { getGamesByIds } from '../lib/igdb.js';
import { hasOnlyParams } from '../lib/params.js';

const MAX_IDS = 200; // el navegador los pide en lotes de este tamaño

// Endpoint: GET /api/games?ids=1,2,3
// Devuelve esos juegos con todas sus fechas (para "Mi lista"). Los que llevan
// más de 12 h sin comprobarse se actualizan antes desde IGDB; si IGDB falla,
// se sirve lo que haya en caché.
export default async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Método no permitido' });
  }
  if (!hasOnlyParams(req.query, ['ids'])) {
    return res.status(400).json({ error: 'Parámetros no admitidos.' });
  }

  const raw = typeof req.query.ids === 'string' ? req.query.ids : '';
  if (!/^\d+(,\d+)*$/.test(raw)) {
    return res.status(400).json({ error: 'Parámetro "ids" inválido (usa 1,2,3).' });
  }
  const ids = [...new Set(raw.split(',').map(Number))];
  if (ids.length > MAX_IDS || ids.some((id) => !Number.isSafeInteger(id) || id <= 0)) {
    return res.status(400).json({ error: `Se admiten hasta ${MAX_IDS} ids enteros positivos.` });
  }

  try {
    const games = await getGamesByIds(ids);
    // La lista de ids es personal: que no la guarde ningún CDN.
    res.setHeader('Cache-Control', 'private, no-store');
    return res.status(200).json({ games });
  } catch (err) {
    console.error('Error en /api/games:', err);
    return res.status(502).json({ error: 'No se pudieron obtener los juegos.' });
  }
}
