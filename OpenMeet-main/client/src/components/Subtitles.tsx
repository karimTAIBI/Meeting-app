import { SubtitleLine } from '../hooks/useSubtitles';
import { TranscriptionStatus } from '../hooks/useTranscription';

interface Props {
  lines: SubtitleLine[];
  status?: TranscriptionStatus;
  enabled?: boolean;
  /** The viewer's preferred language; used to decide if a line needs translation UI. */
  viewerLanguage?: string;
}

export default function Subtitles({
  lines,
  status = 'connected',
  enabled = true,
  viewerLanguage,
}: Props) {
  let statusMsg: string | null = null;
  if (!enabled) statusMsg = 'Captions off';
  else if (status === 'reconnecting') statusMsg = 'Reconnecting captions…';
  else if (status === 'connecting') statusMsg = 'Connecting captions…';

  const showLines = enabled && lines.length > 0;
  if (!statusMsg && !showLines) return null;

  return (
    <div className="subtitles" aria-live="polite" aria-atomic="false">
      {statusMsg && (
        <div
          className={`subtitle-status${!enabled ? ' off' : ''}`}
          role="status"
        >
          {statusMsg}
        </div>
      )}
      {showLines && lines.map((line) => {
        const foreign =
          !!line.sourceLanguage &&
          !!viewerLanguage &&
          line.sourceLanguage !== viewerLanguage;

        return (
          <div
            key={line.id}
            className={`subtitle-line${line.isFinal ? '' : ' partial'}`}
            dir={line.sourceLanguage === 'ar' ? 'rtl' : 'ltr'}
          >
            <span className="subtitle-speaker">
              {line.speaker}
              {foreign && line.sourceLanguage && (
                <span className="subtitle-lang-tag">
                  {line.sourceLanguage.toUpperCase()}
                </span>
              )}
            </span>

            {/* Foreign speech: original is shown small/muted ABOVE the translation.
                Same-language speech: just one line. */}
            {foreign && (
              <span className="subtitle-text subtitle-original">
                {line.originalText}
              </span>
            )}
            <span
              className="subtitle-text"
              dir={
                foreign
                  ? viewerLanguage === 'ar' ? 'rtl' : 'ltr'
                  : undefined
              }
            >
              {foreign ? (line.translatedText || '…') : line.originalText}
            </span>
          </div>
        );
      })}
    </div>
  );
}
