export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function parseResponse(res) {
  if (res.status === 204) {
    if (!res.ok) throw new ApiError(res.status, `Erreur ${res.status}`);
    return {};
  }
  let data;
  try {
    data = await res.json();
  } catch {
    throw new ApiError(res.status, res.ok ? 'Réponse invalide du serveur.' : `Erreur ${res.status}`);
  }
  if (!res.ok) throw new ApiError(res.status, data?.error || `Erreur ${res.status}`);
  return data;
}

async function request(method, path, body) {
  let res;
  try {
    res = await fetch(`api${path}`, {
      method,
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'x-solocial': '1' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'Le serveur ne répond pas. Vérifie ta connexion.');
  }
  return parseResponse(res);
}

/** Envoie un fichier brut (image) : le serveur lit le corps tel quel, selon son Content-Type. */
async function upload(method, path, blob) {
  let res;
  try {
    res = await fetch(`api${path}`, { method, credentials: 'same-origin', headers: { 'content-type': blob.type, 'x-solocial': '1' }, body: blob });
  } catch {
    throw new ApiError(0, 'Le serveur ne répond pas. Vérifie ta connexion.');
  }
  return parseResponse(res);
}

export const api = {
  upload: (p, blob) => upload('PUT', p, blob),
  get: (p) => request('GET', p),
  post: (p, b = {}) => request('POST', p, b),
  put: (p, b = {}) => request('PUT', p, b),
  patch: (p, b = {}) => request('PATCH', p, b),
  del: (p, b) => request('DELETE', p, b),
};
