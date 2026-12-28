// ============================================================
//  Si el token ha caducado y no se puede renovar (Supabase Auth caído, red a
//  medias…), supabase-js no avisa: consulta con la clave pública, como si no
//  hubiera sesión. Con RLS eso no da error, da "0 filas", y "Mi lista" saldría
//  vacía. Aquí todas las tablas exigen sesión, así que esas consultas se cortan
//  antes de salir y llegan a la app como un error normal.
//  Script normal, como releases.js (ver test/session-fetch.test.js).
// ============================================================
function createSessionFetch(publicKey, send = (...args) => fetch(...args)) {
  return async (input, init) => {
    const url = typeof input === 'string' ? input : input.url ?? String(input);
    if (url.includes('/rest/v1/')) {
      const auth = new Headers(init?.headers ?? input.headers).get('Authorization');
      if (!auth || auth === `Bearer ${publicKey}`) {
        return new Response(
          JSON.stringify({ code: 'NO_SESSION', message: 'No se pudo renovar la sesión.' }),
          { status: 401, headers: { 'Content-Type': 'application/json' } }
        );
      }
    }
    return send(input, init);
  };
}
