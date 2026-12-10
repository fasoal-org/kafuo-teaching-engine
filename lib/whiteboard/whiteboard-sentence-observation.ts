const OBSERVATION_CHANNEL = 'kafuo-whiteboard-observation';

interface SentenceObservation {
  readonly ticket: string;
  readonly episodeId: string;
  readonly sentenceId: string;
}

/** Installed by the host after verifying the canonical document. It cannot read or fetch data. */
function observeCompletedSentences(channel: string) {
  const runtime = (
    window as unknown as {
      __wb?: {
        playSentence: (episode: string, sentence: string, reduced: boolean) => Promise<unknown>;
      };
    }
  ).__wb;
  if (!runtime) return;
  let generation = 0;
  let queued: SentenceObservation[] = [];
  window.addEventListener(
    'message',
    (event) => {
      if (event.source !== parent || event.data?.channel !== 'kafuo-whiteboard') return;
      if (event.data.kind === 'load' || event.data.kind === 'seek') {
        generation++;
        queued = [];
      }
      if (event.data.kind === 'sentence' && typeof event.data.observationTicket === 'string') {
        queued.push({
          ticket: event.data.observationTicket,
          episodeId: event.data.episodeId,
          sentenceId: event.data.sentenceId,
        });
      }
    },
    true,
  );
  const play = runtime.playSentence.bind(runtime);
  runtime.playSentence = async (episodeId, sentenceId, reduced) => {
    const index = queued.findIndex(
      (request) => request.episodeId === episodeId && request.sentenceId === sentenceId,
    );
    const ticket = index < 0 ? undefined : queued.splice(index, 1)[0]?.ticket;
    const current = generation;
    const result = await play(episodeId, sentenceId, reduced);
    if (ticket)
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (generation === current && document.visibilityState === 'visible') {
            parent.postMessage({ channel, ticket, episodeId, sentenceId }, '*');
          }
        }),
      );
    return result;
  };
}

export function observeVerifiedWhiteboardDocument(html: string): string {
  const entry = '  attachWhiteboardBridge(window, window.__wb);';
  const offset = html.indexOf(entry);
  if (offset < 0 || offset !== html.lastIndexOf(entry)) return html;
  const script =
    '(' + observeCompletedSentences.toString() + ')(' + JSON.stringify(OBSERVATION_CHANNEL) + ');';
  return /<\/script/i.test(script)
    ? html
    : html.slice(0, offset) + script + '\n' + html.slice(offset);
}

export function readWhiteboardSentenceObservation(value: unknown): SentenceObservation | null {
  if (!value || typeof value !== 'object') return null;
  const data = value as Record<string, unknown>;
  if (
    data.channel !== OBSERVATION_CHANNEL ||
    typeof data.ticket !== 'string' ||
    typeof data.episodeId !== 'string' ||
    typeof data.sentenceId !== 'string'
  )
    return null;
  return { ticket: data.ticket, episodeId: data.episodeId, sentenceId: data.sentenceId };
}
