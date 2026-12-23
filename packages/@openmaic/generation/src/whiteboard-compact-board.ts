import type { whiteboardTeaching } from './whiteboard-teaching.js';

/**
 * The reviewed concise wording of the board sections. Exact literals of the rendered
 * template only: teaching, persona, subject and lesson text are never part of it.
 */
export function compactBoardRules(
  system: string,
  board: ReturnType<typeof whiteboardTeaching>,
): string {
  let systemRules = system;
  if (board.compactPlacementRules) {
    systemRules = systemRules
      .replace(
        '- "next": starts a new group under everything already on the board. target is null.',
        '- "next": Start a new group. Target is null.',
      )
      .replace(
        '- "beside": related content in target\'s row. Arabic text goes to the right of mathematics; anything else continues to its left. The engine moves it to its own line when the row is full.',
        '- "beside": Place related content in the target\'s row. Provide calculations in reading order. The engine handles placement and spacing.',
      );
  }
  if (board.compactCaptionRule) {
    systemRules = systemRules.replace(
      '- "label": attaches a short caption to target, to its right, or on its own line under target when the row is full.',
      '- "label": Attach a short explanatory caption to the target.',
    );
  }
  if (board.compactBelowRule) {
    systemRules = systemRules.replace(
      '- "below": follows target vertically, aligned with it, in its group.',
      '- "below": Continue the explanation or calculation below the target.',
    );
  }
  if (board.compactInsideRule) {
    systemRules = systemRules.replace(
      '- "inside": places content inside a rect drawn earlier in this episode. When you move the rect, its live attached content moves with it automatically; transform only the rect for that movement.',
      '- "inside": Place content inside an existing rect. To move them together, transform only the rect.',
    );
  }
  if (board.compactTargetRule) {
    systemRules = systemRules.replace(
      'target is the id of an element painted before this one. "below" may also name a live object of an earlier episode. "beside", "label" and "inside" name an element of this episode.',
      'Except for "next", target an existing live element by ID. Only "below" may reference a previous episode. "column" requires an element positioned with "place".',
    );
  }
  if (board.compactRoleRule) {
    systemRules = systemRules.replace(
      'role is the visual role: "title", "body", "step" (a line of working), "result" (the line that gives an answer) or "note" (a short side remark or caption).',
      'Use "title" for headings, "body" for explanations, "step" for intermediate work, "result" for answers and "note" for short remarks or captions.',
    );
  }
  if (board.compactSubstitutionExample) {
    systemRules = systemRules.replace(
      'For example, the substitution line goes under the original equation:\n{"op":"equation","id":"eq2","latex":"f(6)=(6)^2+8(6)-24","place":{"relation":"below","target":"eq1"},"role":"step"}',
      'Substitution below existing equation eq1\n{"op":"equation","id":"eq2","latex":"f(6)=(6)^2+8(6)-24","color":null,"place":{"relation":"below","target":"eq1"},"role":"step"}',
    );
  }
  if (board.shapeBeforeCoordinateLabels) {
    systemRules = systemRules.replace(
      'Sequence labels before the associated drawing where needed for understanding.',
      'Draw the relevant shape before placing its coordinate labels.',
    );
  }
  if (board.clarifyPointLabelAnchor) {
    systemRules = systemRules.replace(
      'Use "middle" (x is the centre) for Arabic text and point labels, and "start" (x is the left edge) for Latin text and numbers.',
      'Use "middle" (x at centre) for all point labels and Arabic text. Use "start" (x at left edge) for other Latin text and numbers.',
    );
  }
  if (board.preferFigureLabelSizes) {
    systemRules = systemRules.replace(
      'Label sizes are 28–34, never below 24.',
      'Prefer label sizes 28–34.',
    );
  }
  if (board.compactFigureLabelSpacing) {
    systemRules = systemRules.replace(
      '- Keep figures and their labels from obscuring one another. Leave space between figures and their labels.',
      '- Leave a clear gap between labels and figure strokes.',
    );
  }
  if (board.compactOperationNotes) {
    systemRules = systemRules
      .replace(
        'Non-empty plain text. Use the equation operation for typeset mathematics. Use \\n only for a line break the content itself needs',
        'Non-empty text. Use equation for standalone maths. In Arabic prose, wrap only inline maths in literal \\( and \\) within write.text (double each backslash in JSON). Use \\n only for necessary line breaks.',
      )
      .replace(
        'For Arabic prose that needs an embedded symbol or expression, put it inside literal \\( and \\) in write.text (JSON escapes each backslash); the engine renders that math independently in its reading direction. Keep prose outside the delimiters. ',
        '',
      )
      .replace(
        'Removes the named live objects. Erase only temporary aids, by id',
        'Remove only temporary aids or persistent marks via ids. Erase a persistent mark before removing its target.',
      )
      .replace(
        '- "inside": Place content inside an existing rect. To move them together, transform only the rect.',
        '- "column": Start a comparison column to the left of the target group. Continue with "below". Columns stack inside a shared rect or when space is tight.\n- "inside": Place content inside an existing rect. To move them together, transform only the rect.',
      )
      .replace(
        ' "column" starts a second column to the left of an earlier target; use "below" to continue that column. Columns stack when space is insufficient.',
        '',
      );
  }
  if (board.boardOnly) {
    // The one line of the guided board text that names mathematical working steps.
    systemRules = systemRules.replace(
      'Add concise labels by the relevant work when they clarify the action, such as التعويض، فكّ القوس، جمع الحدود المتشابهة، or النتيجة; name the actual mathematical step and avoid repeating vague بسّط.\n\n',
      '',
    );
  }
  return systemRules;
}
