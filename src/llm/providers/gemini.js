import { httpError } from '../errors.js';

/**
 * Réflexion réduite au minimum : ces tâches (un post, un commentaire) n'en ont pas besoin,
 * et les jetons de réflexion sont facturés comme des jetons de sortie.
 * - Flash 3.x : impossible de la couper, « minimal » est le réglage le plus bas.
 * - Flash 2.5 (et Lite) : budget 0 = pas de réflexion du tout.
 * - Pro : la réflexion est obligatoire, on garde le réglage par défaut.
 */
function thinkingFor(model) {
  if (/^gemini-3(\.\d+)?-flash/.test(model)) return { thinkingLevel: 'minimal' };
  if (/^gemini-2\.5-flash/.test(model)) return { thinkingBudget: 0 };
  return null;
}

export async function complete({ apiKey, model }, { system, prompt, maxTokens }) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const thinking = thinkingFor(model);
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: {
        responseMimeType: 'application/json',
        temperature: 1,
        // Le plafond inclut la réflexion : on ne serre que là où elle est maîtrisée,
        // sinon un modèle Pro pourrait épuiser le budget avant d'écrire sa réponse.
        maxOutputTokens: thinking ? maxTokens + 256 : maxTokens + 4096,
        ...(thinking ? { thinkingConfig: thinking } : {}),
      },
    }),
    redirect: 'error',
    signal: AbortSignal.timeout(90_000),
  });
  if (!res.ok) throw await httpError('gemini', res, apiKey);
  const data = await res.json();
  const text = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
  // Les jetons de réflexion sont facturés comme des jetons de sortie.
  const u = data.usageMetadata || {};
  return { text, truncated: data.candidates?.[0]?.finishReason === 'MAX_TOKENS', usage: { input: u.promptTokenCount || 0, output: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0) } };
}
