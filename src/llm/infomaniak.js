/** Infomaniak (Suisse) parle le format d'OpenAI, à une adresse qui contient l'identifiant du produit AI Tools. */
export function isInfomaniak(url) {
  try {
    return new URL(url).hostname === 'api.infomaniak.com';
  } catch {
    return false;
  }
}

/** Demande d'une réponse en JSON. Infomaniak refuse « json_object » et veut un schéma : celui-ci accepte tout objet. */
export const jsonFormat = (url) =>
  isInfomaniak(url)
    ? { type: 'json_schema', json_schema: { name: 'reponse', schema: { type: 'object', additionalProperties: true } } }
    : { type: 'json_object' };
