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
  var hex = /^#[0-9a-f]{6}$/i;
  var c = (a.colors && a.colors[dark ? 'dark' : 'light']) || {};
  var surface = false;
  ['brume', 'papier', 'encre', 'lien'].forEach(function (k) {
    if (!hex.test(c[k])) return;
    root.style.setProperty('--' + k, c[k]);
    if (k === 'lien') root.style.setProperty('--focus-c', c[k]);
    else surface = true;
  });
  if (surface) root.setAttribute('data-custom-surface', '');

  // La police peut arriver après le texte sans bloquer le rendu de la page.
  var font = document.createElement('link');
  font.rel = 'stylesheet';
  font.href = 'https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wdth,wght@12..96,75..100,300..800&display=swap';
  document.head.appendChild(font);
})();
