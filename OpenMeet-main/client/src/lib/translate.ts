/**
 * Tiny client-side translation helper.
 *
 * - Talks to a LibreTranslate-compatible service (default: our own
 *   `translation-service` at http://localhost:8020).
 * - In-flight de-dupe (same text translated twice in quick succession only
 *   triggers ONE network call — the second await reuses the same promise).
 * - LRU-ish cache (capped at 500 entries, oldest evicted) so repeated lines
 *   are free.
 * - Soft failure: on any error we return the original text, never throw,
 *   so the subtitle pipeline never gets blocked by a flaky service.
 */

const TRANSLATION_HTTP_URL: string =
  ((import.meta as unknown as { env?: Record<string, string> }).env
    ?.VITE_TRANSLATION_HTTP_URL as string | undefined) ||
  'http://localhost:8020';

const cache = new Map<string, string>();
const inflight = new Map<string, Promise<string>>();
const MAX_CACHE = 500;

function setCache(key: string, value: string) {
  cache.set(key, value);
  if (cache.size > MAX_CACHE) {
    const firstKey = cache.keys().next().value;
    if (firstKey !== undefined) cache.delete(firstKey);
  }
}

export async function translate(
  text: string,
  source: string,
  target: string,
): Promise<string> {
  if (!text || source === target) return text;

  const key = `${source}|${target}|${text}`;
  const cached = cache.get(key);
  if (cached !== undefined) return cached;

  const pending = inflight.get(key);
  if (pending) return pending;

  const job = (async () => {
    try {
      const res = await fetch(`${TRANSLATION_HTTP_URL}/translate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ q: text, source, target }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { translatedText?: string };
      const out = data.translatedText || text;
      setCache(key, out);
      return out;
    } catch (err) {
      console.warn('[translate] failed:', err);
      return text;
    } finally {
      inflight.delete(key);
    }
  })();

  inflight.set(key, job);
  return job;
}

export const SUPPORTED_LANGUAGES = [
  { code: 'en', label: 'English' },
  { code: 'fr', label: 'Français' },
  { code: 'ar', label: 'العربية' },
] as const;

export type LanguageCode = (typeof SUPPORTED_LANGUAGES)[number]['code'];
