// Parsing OPML (discover.js) et conversion HTML en blocs sûrs (reader.js).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'solocial-parse-'));
process.env.APP_SECRET = 'test-secret-assez-long-pour-ne-pas-avertir';

const { parseOpml } = await import('../src/services/discover.js');
const { htmlToBlocks, blocksText, blocksLength } = await import('../src/services/reader.js');
const { db } = await import('../src/db/index.js');

after(() => {
  db.close();
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('parseOpml : dossiers imbriqués, entités XML, guillemets simples et repli sur text', () => {
  const opml = `<?xml version="1.0" encoding="UTF-8"?>
<opml version="2.0">
  <body>
    <outline text="Tech &amp; Web">
      <outline type="rss" title="Blog &quot;Alpha&quot;" xmlUrl="https://alpha.test/rss?a=1&amp;b=2" />
      <outline text='L&#39;Écho' xmlUrl='https://echo.test/feed' />
    </outline>
    <outline xmlUrl="  https://racine.test/atom.xml  " />
  </body>
</opml>`;
  assert.deepEqual(parseOpml(opml), [
    { url: 'https://alpha.test/rss?a=1&b=2', title: 'Blog "Alpha"', category: 'Tech & Web' },
    { url: 'https://echo.test/feed', title: "L'Écho", category: 'Tech & Web' },
    { url: 'https://racine.test/atom.xml', title: null, category: null },
  ]);
  assert.deepEqual(parseOpml(''), []);
  assert.deepEqual(parseOpml(null), []);
});

test('htmlToBlocks : retire les balises dangereuses et les liens non HTTP', () => {
  const html = `
    <nav>Menu</nav>
    <script>alert(1)</script>
    <style>body{color:red}</style>
    <iframe src="https://evil.test"></iframe>
    <p>Voir <a href="/article">ici</a> ou <a href="javascript:alert(1)">là</a> et <a href="data:text/html,hi">ici</a>.</p>
    <footer>Pied de page</footer>`;
  const blocks = htmlToBlocks(html, 'https://exemple.test/post/1');
  assert.deepEqual(blocks, [
    { t: 'p', x: ['Voir ', { h: 'https://exemple.test/article', s: 'ici' }, ' ou là et ici.'] },
  ]);
});

test('htmlToBlocks : titres, listes, citations, code, images différées et pixels espions', () => {
  const html = `
    <h1>Grand titre</h1>
    <h4>Sous-titre</h4>
    <blockquote>Une citation <em>importante</em>.</blockquote>
    <pre>\nconst x = 1;\n</pre>
    <ul><li>Un</li><li>Deux</li></ul>
    <figure>
      <img data-src="/grande.jpg" alt="Photo">
      <figcaption>Légende</figcaption>
    </figure>
    <img src="https://exemple.test/pixel.gif" width="1" alt="tracker">
    <img src="data:image/png;base64,AAAA" alt="inline">
    <img srcset="/petite.jpg 300w, /moyenne.jpg 600w" alt="Srcset">`;
  const blocks = htmlToBlocks(html, 'https://exemple.test/a/b');
  assert.deepEqual(blocks, [
    { t: 'h2', x: ['Grand titre'] },
    { t: 'h3', x: ['Sous-titre'] },
    { t: 'quote', x: ['Une citation importante.'] },
    { t: 'pre', s: 'const x = 1;' },
    { t: 'ul', items: [['Un'], ['Deux']] },
    { t: 'img', src: 'https://exemple.test/grande.jpg', alt: 'Photo' },
    { t: 'cap', s: 'Légende' },
    { t: 'img', src: 'https://exemple.test/petite.jpg', alt: 'Srcset' },
  ]);
});

test('blocksText : extrait le texte des liens, listes, code et légendes sans [object Object]', () => {
  const blocks = htmlToBlocks(
    '<h2>Titre</h2><p>Voir <a href="/a">ce lien</a> ici.</p><ul><li>Un <a href="/b">élément</a></li><li>Deux</li></ul><pre>x = 1;</pre><img src="/img.jpg" alt="Photo"><figcaption>Légende</figcaption>',
    'https://exemple.test'
  );
  const text = blocksText(blocks);
  assert.equal(text, 'Titre Voir ce lien ici. Un élément Deux x = 1; Légende');
  assert.ok(!text.includes('[object Object]'));
  assert.ok(blocksLength(blocks) > text.length);
});

test('parseOpml : retour au dossier parent après imbrication', () => {
  const opml = `<opml><body>
    <outline text="Parent">
      <outline text="Enfant"><outline xmlUrl="https://a.test/rss" /></outline>
      <outline xmlUrl="https://b.test/rss" />
    </outline>
    <outline xmlUrl="https://c.test/rss" />
  </body></opml>`;
  assert.deepEqual(parseOpml(opml), [
    { url: 'https://a.test/rss', title: null, category: 'Enfant' },
    { url: 'https://b.test/rss', title: null, category: 'Parent' },
    { url: 'https://c.test/rss', title: null, category: null },
  ]);
});

test('htmlToBlocks : listes ordonnées, icônes filtrées par largeur et plafond de blocs', () => {
  const html = `
    <ol><li>Premier</li><li>Second</li></ol>
    <img src="/icone.png" width="32" alt="icone">
    <img src="/banniere.png" width="40" alt="banniere">`;
  assert.deepEqual(htmlToBlocks(html, 'https://exemple.test'), [
    { t: 'ol', items: [['Premier'], ['Second']] },
    { t: 'img', src: 'https://exemple.test/banniere.png', alt: 'banniere' },
  ]);

  const many = Array.from({ length: 420 }, (_, i) => `<p>Paragraphe ${i}</p>`).join('');
  assert.equal(htmlToBlocks(many, 'https://exemple.test').length, 400);
});
