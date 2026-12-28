// Los endpoints son públicos y el CDN guarda una copia por URL: con parámetros
// inventados (?month=2026-07&x=1, x=2…) cada petición se saltaría la copia y
// llegaría hasta Supabase. Solo aceptamos los que usa cada endpoint.
export function hasOnlyParams(query, allowed) {
  return Object.keys(query).every((key) => allowed.includes(key));
}
