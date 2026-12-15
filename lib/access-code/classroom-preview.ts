// The access guard and the non-React document loader share this hint only
// to avoid fetching learner sessions in an editor preview. Server checks
// remain authoritative. A late cleanup cannot clear a newer classroom.
let preview: { stageId: string } | undefined;

export function markClassroomPreview(stageId: string) {
  const current = { stageId };
  preview = current;
  return () => {
    if (preview === current) preview = undefined;
  };
}

export function isClassroomPreview(stageId: string) {
  return preview?.stageId === stageId;
}
