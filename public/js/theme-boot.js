// Chargé de façon synchrone dans <head>, avant la feuille de style : applique le thème mémorisé
// pour éviter un flash aux couleurs par défaut. La logique complète est dans theme.js.
(function () {
  var a = {};
  try {
    a = JSON.parse(localStorage.getItem('solocial:appearance')) || {};
  } catch (e) {}
  var root = document.documentElement;
  var dark = a.mode === 'dark' || (a.mode !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  root.setAttribute('data-theme', a.theme || 'bulle');
  root.setAttribute('data-scheme', dark ? 'dark' : 'light');
  if (a.accent && /^#[0-9a-f]{6}$/i.test(a.accent) && a.onAccent) {
    root.style.setProperty('--accent', a.accent);
    root.style.setProperty('--sur-accent', a.onAccent);
  }
})();
