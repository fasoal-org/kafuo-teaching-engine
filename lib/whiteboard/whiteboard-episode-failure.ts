export type WhiteboardEpisodeFailureCode =
  | 'invalid_episode'
  | 'invalid_run'
  | 'artifact_missing'
  | 'artifact_invalid'
  | 'artifact_verification_timeout'
  | 'invalid_delivery'
  | 'bootstrap_timeout'
  | 'load_timeout'
  | 'load_ack_mismatch'
  | 'document_error'
  | 'transport_failed'
  | 'host_render_failed'
  | 'load_failed'
  | 'seek_failed'
  | 'sentence_failed'
  | 'state_failed'
  | 'state_invalid'
  | 'unknown_episode'
  | 'runtime_error'
  | 'semantic_target_failed';

export interface WhiteboardEpisodeFailureScope {
  readonly stageId: string;
  readonly sceneId: string;
  readonly episodeId?: string;
}

/** Keep runtime text, raw codes and content out of diagnostics. Evidence errors are non-fatal. */
export function whiteboardRuntimeFailure(code: string): WhiteboardEpisodeFailureCode | null {
  switch (code) {
    case 'load_failed':
    case 'seek_failed':
    case 'sentence_failed':
    case 'state_failed':
    case 'state_invalid':
    case 'unknown_episode':
      return code;
    case 'evidence_failed':
    case 'evidence_invalid':
      return null;
    default:
      return 'runtime_error';
  }
}

function previewId(value: string | undefined) {
  return value && /^[A-Za-z0-9_.:-]{1,128}$/.test(value) ? value : undefined;
}

export function reportWhiteboardEpisodeFailure(
  code: WhiteboardEpisodeFailureCode,
  scope: WhiteboardEpisodeFailureScope,
) {
  console.warn(
    JSON.stringify({
      event: 'whiteboard_episode_failure',
      code,
      stageId: previewId(scope.stageId),
      sceneId: previewId(scope.sceneId),
      episodeId: previewId(scope.episodeId),
    }),
  );
}
