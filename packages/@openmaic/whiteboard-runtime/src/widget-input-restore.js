/* global S, RECONSTRUCTING, CAP, WD, canInteract, HOST_STATE, HOST_EPISODES,
          cursor, DRAWN_STEP, DRAWN_OPS, widgets, objs, syncWidget, TOKEN, renderHandles */

/** This helper runs only in the opted-in pinned runtime, after the player defines __wb. */
if (typeof window !== 'undefined' && window.__wb) {
  window.__wb.restoreWidgetInput = async ({ episodeId, stepId, opIndex, widgetId, value }) => {
    if (!S || RECONSTRUCTING || CAP || WD || !canInteract() || !Number.isFinite(value)) return;
    if (value < -3 || value > 3) return;

    const delivered = HOST_STATE.deliveredWhiteboardEpisodePrefix(HOST_EPISODES, episodeId);
    if (!delivered) return;
    const episode = delivered.at(-1);
    const episodeStepIndex = episode.program.steps.findIndex(({ id }) => id === stepId);
    if (episodeStepIndex < 0) return;
    const stepIndex =
      delivered.slice(0, -1).reduce((count, previous) => count + previous.program.steps.length, 0) +
      episodeStepIndex;
    if (cursor <= stepIndex && (DRAWN_STEP !== stepIndex || !DRAWN_OPS.has(opIndex))) return;

    const widget = widgets.get(widgetId);
    const curve = objs.get(`${widgetId}.d`);
    if (
      !widget ||
      widget.kind !== 'supply-demand' ||
      widget.step !== stepIndex + 1 ||
      !widget.handles.some(({ param }) => param === 'demandShift') ||
      curve?.widget !== widgetId ||
      !curve.g.isConnected
    ) {
      return;
    }

    await syncWidget(
      widget,
      { ...widget.params, demandShift: value },
      widget.step,
      { reveal: false },
      TOKEN,
    );
    renderHandles();
  };
}
