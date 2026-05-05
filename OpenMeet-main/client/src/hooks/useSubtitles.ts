import { useCallback, useEffect, useRef, useState } from 'react';

export interface SubtitleLine {
  id: string;
  speaker: string;
  /** Always populated. The text in the speaker's own language. */
  originalText: string;
  /** Only set when the speaker's language differs from the listener's. */
  translatedText?: string;
  /** ISO-639-1 of the speaker's language. */
  sourceLanguage?: string;
  isFinal: boolean;
  timestamp: number;
}

interface UseSubtitlesOptions {
  /** How many recent lines to keep on screen. Defaults to 3. */
  maxLines?: number;
  /** Hide everything after this many ms of inactivity. 0 disables auto-hide. */
  autoHideMs?: number;
  /** When false, push() is a no-op and visible lines are cleared. */
  enabled?: boolean;
}

export interface SubtitlePushArgs {
  speaker: string;
  text: string;                 // the original text (sender's language)
  translatedText?: string;
  sourceLanguage?: string;
  isFinal?: boolean;
}

/**
 * Live-caption state with per-speaker grouping and partial/final handling.
 *
 *   const { lines, push, updateTranslation, clear } = useSubtitles();
 *   push({ speaker: 'Alice', text: 'hello',       isFinal: false }); // new line
 *   push({ speaker: 'Alice', text: 'hello world', isFinal: false }); // updates same line
 *   push({ speaker: 'Alice', text: 'hello world.', isFinal: true }); // finalizes it
 *   push({ speaker: 'Alice', text: 'next thing',  isFinal: false }); // new line again
 *
 * `updateTranslation(id, text)` is used to fill in a translation AFTER the
 * line has been pushed (translations resolve asynchronously and we don't
 * want to block the UI).
 */
export function useSubtitles({
  maxLines = 3,
  autoHideMs = 6000,
  enabled = true,
}: UseSubtitlesOptions = {}) {
  const [lines, setLines] = useState<SubtitleLine[]>([]);
  const hideTimerRef = useRef<number | null>(null);
  const counterRef = useRef(0);
  const enabledRef = useRef(enabled);

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const scheduleHide = useCallback(() => {
    clearHideTimer();
    if (autoHideMs > 0) {
      hideTimerRef.current = window.setTimeout(() => setLines([]), autoHideMs);
    }
  }, [autoHideMs, clearHideTimer]);

  useEffect(() => {
    enabledRef.current = enabled;
    if (!enabled) {
      clearHideTimer();
      setLines([]);
    }
  }, [enabled, clearHideTimer]);

  const push = useCallback(
    (entry: SubtitlePushArgs): string | null => {
      if (!enabledRef.current) return null;
      const originalText = entry.text?.trim();
      if (!originalText) return null;

      const speaker = entry.speaker || 'Speaker';
      const isFinal = !!entry.isFinal;
      let assignedId: string | null = null;

      setLines((prev) => {
        // Most recent line from this speaker (scan from end).
        let idx = -1;
        for (let i = prev.length - 1; i >= 0; i--) {
          if (prev[i].speaker === speaker) { idx = i; break; }
        }

        const next = [...prev];
        if (idx !== -1 && !next[idx].isFinal) {
          // Same speaker, line still open → update in place.
          assignedId = next[idx].id;
          next[idx] = {
            ...next[idx],
            originalText,
            translatedText: entry.translatedText ?? next[idx].translatedText,
            sourceLanguage: entry.sourceLanguage ?? next[idx].sourceLanguage,
            isFinal,
            timestamp: Date.now(),
          };
        } else {
          counterRef.current += 1;
          assignedId = `${Date.now()}-${counterRef.current}`;
          next.push({
            id: assignedId,
            speaker,
            originalText,
            translatedText: entry.translatedText,
            sourceLanguage: entry.sourceLanguage,
            isFinal,
            timestamp: Date.now(),
          });
        }
        return next.slice(-maxLines);
      });

      scheduleHide();
      return assignedId;
    },
    [maxLines, scheduleHide],
  );

  /** Patch the translated text of a line that's already been pushed. */
  const updateTranslation = useCallback(
    (id: string, translatedText: string) => {
      setLines((prev) => {
        const idx = prev.findIndex((l) => l.id === id);
        if (idx === -1) return prev;
        const next = [...prev];
        next[idx] = { ...next[idx], translatedText };
        return next;
      });
    },
    [],
  );

  const clear = useCallback(() => {
    clearHideTimer();
    setLines([]);
  }, [clearHideTimer]);

  useEffect(() => clearHideTimer, [clearHideTimer]);

  return { lines, push, updateTranslation, clear };
}
