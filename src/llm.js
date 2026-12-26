// Works with any OpenAI-compatible API (Groq, Gemini, OpenRouter). Never throws: returns null on failure.
const providers = ['LLM', 'LLM2']
  .map((p) => ({ url: process.env[`${p}_BASE_URL`], key: process.env[`${p}_API_KEY`], model: process.env[`${p}_MODEL`] }))
  .filter((p) => p.url && p.key && p.model);
export const aiConfigured = providers.length > 0;
export const aiModels = providers.map((p) => p.model);

let day = '', used = 0;

export async function llm(system, user, { timeout = 8000, low = false } = {}) {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== day) { day = today; used = 0; }
  const limit = Number(process.env.LLM_DAILY_LIMIT || 500);
  for (const p of providers) {
    if (used >= (low ? limit - 30 : limit)) return null; // keep 30 calls for chat and ask
    used += 1;
    try {
      const res = await fetch(`${p.url.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p.key}` },
        body: JSON.stringify({ model: p.model, temperature: 0.7, max_tokens: 3000, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }),
        signal: AbortSignal.timeout(timeout),
      });
      if (!res.ok) { console.error('llm', p.model, res.status); continue; }
      const text = (await res.json()).choices?.[0]?.message?.content?.trim();
      if (text) return text;
    } catch (e) { console.error('llm', p.model, e.name); }
  }
  return null;
}

export function parseJson(text) {
  try { return JSON.parse(text.slice(text.search(/[[{]/), Math.max(text.lastIndexOf(']'), text.lastIndexOf('}')) + 1)); }
  catch { return null; }
}
