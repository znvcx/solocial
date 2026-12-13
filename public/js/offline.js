// Cache hors-ligne des articles enregistrés (localStorage, 0 jeton).
const PREFIX = 'solocial:offline:';
const INDEX_KEY = 'solocial:offline:index';
const MAX_ITEMS = 40;

function readIndex() {
  try {
    return JSON.parse(localStorage.getItem(INDEX_KEY) || '[]');
  } catch {
    return [];
  }
}

export function saveOfflineArticle(article, full = null) {
  if (!article?.id) return;
  try {
    const prev = getOfflineArticle(article.id);
    const payload = { article, full: full || prev?.full || null, savedAt: Date.now() };
    localStorage.setItem(PREFIX + article.id, JSON.stringify(payload));
    const idx = readIndex().filter((id) => id !== article.id);
    idx.unshift(article.id);
    while (idx.length > MAX_ITEMS) {
      const drop = idx.pop();
      localStorage.removeItem(PREFIX + drop);
    }
    localStorage.setItem(INDEX_KEY, JSON.stringify(idx));
  } catch {}
}

export function getOfflineArticle(id) {
  try {
    const raw = localStorage.getItem(PREFIX + id);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function removeOfflineArticle(id) {
  try {
    localStorage.removeItem(PREFIX + id);
    localStorage.setItem(INDEX_KEY, JSON.stringify(readIndex().filter((x) => x !== id)));
  } catch {}
}

export function clearOfflineArticles() {
  try {
    for (const id of readIndex()) localStorage.removeItem(PREFIX + id);
    localStorage.removeItem(INDEX_KEY);
  } catch {}
}
