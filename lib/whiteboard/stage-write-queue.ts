// Serialize the request and acknowledgement, never the expensive browser capture.
const writing = new Map<string, Promise<void>>();

export function pendingStageWrite(stageId: string) {
  return writing.get(stageId);
}

export async function queueStageWrite<T>(stageId: string, write: () => Promise<T>): Promise<T> {
  const previous = writing.get(stageId);
  const pending = previous ? previous.then(write) : write();
  const done = pending.then(
    () => {},
    () => {},
  );
  writing.set(stageId, done);
  try {
    return await pending;
  } finally {
    if (writing.get(stageId) === done) writing.delete(stageId);
  }
}
