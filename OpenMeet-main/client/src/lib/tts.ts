/**
 * Browser-native TTS using the Web Speech API.
 * Zero infrastructure — works offline, supported in all modern browsers.
 *
 * Per-listener: each browser speaks its own translated audio. The toggle
 * is therefore fully local (no server coordination required).
 *
 * Future swap: replace `speak` with a fetch to a Coqui/Piper TTS service
 * that returns audio buffers. Same call site.
 */

const LANG_BCP47: Record<string, string> = {
  en: 'en-US',
  fr: 'fr-FR',
  ar: 'ar-SA',
};

export function isTtsSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

export function speak(text: string, lang: string): void {
  if (!isTtsSupported() || !text) return;

  // Drop the queue if we're piling up — keep latency low at the cost of
  // skipping older lines. (Tweak: change to enqueue if you want every line
  // spoken in order.)
  if (window.speechSynthesis.pending) {
    window.speechSynthesis.cancel();
  }

  const utt = new SpeechSynthesisUtterance(text);
  utt.lang = LANG_BCP47[lang] || lang;
  utt.rate = 1.05;
  utt.volume = 1.0;
  window.speechSynthesis.speak(utt);
}

export function stopAllTts(): void {
  if (isTtsSupported()) window.speechSynthesis.cancel();
}
