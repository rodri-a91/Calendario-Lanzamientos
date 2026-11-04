// Tema antes de pintar (si no, se ve un destello claro): el elegido a mano o,
// si no hay, el del sistema. El botón lo gestiona app.js. Va en su propio
// archivo, y no en línea, para que la CSP de vercel.json no tenga que
// permitir scripts en línea.
(function () {
  var theme = null;
  try { theme = localStorage.getItem('theme'); } catch (e) {}
  if (!theme) theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  document.documentElement.dataset.theme = theme;
})();
