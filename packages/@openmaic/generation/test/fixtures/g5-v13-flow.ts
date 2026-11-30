/**
 * Verbatim g5.v13 objective instructions fixture (mirrored from
 * `zakrly-backend/app/modules/teaching_engine/domain/teaching_model_flows/g5_v13.py`)
 * for @openmaic/generation tests.
 */
export const G5_V13_OBJECTIVE_INSTRUCTIONS_FIXTURE =
  "For Learning Objective LO-1: 'Explain ozone formation and measurement'. This objective is one part of " +
  "the lesson. Teach the content units listed for it, every one, in the book's own order, " +
  "following each unit's book kind and the lesson template; exercise units are not taught " +
  "one by one (see below). Open the part with its first teaching slide, whose title names " +
  "the part. " +
  "The whole lesson has at most 20 scenes, slides and quizzes together; aim for 10–15. " +
  "Explanation narration ≈ 120 words per slide on average, at most about 220 on one slide; " +
  "solution slides after an attempt are outside the time budget but count as scenes. " +
  "Give each objective a share that fits its content. " +
  "For each key concept, explain it the way a teacher explains it to a weak student " +
  "(role explanation). Plan one teaching slide per concept: one idea, or several related " +
  "paragraphs of the same book part that teach one idea together. Never merge across book " +
  "parts or objectives. Keep book order. " +
  "Once per concept, on its first slide, the narration explains in this order: WHAT it is, " +
  "its PARTS, and HOW TO USE it. Later slides of the same concept carry on directly without " +
  "repeating the bridge, opening sentence or frame. " +
  "For each worked example: its own slide (role worked_example), solved as the book solves " +
  "it; never merge two examples. " +
  "CHECKS: plan the book's checks (its try_it units) exactly as the CHECKS rule of the " +
  "book-structured lesson sets them. When an attempt quiz asks the check, do not plan a " +
  "separate check slide; the check's solution slide states the question, then solves and " +
  "explains every item. " +
  "VISIBLE WORKING: every solution writes each step a learner cannot see as its own visible line. " +
  "LESSON CONTENT RULES: use only the methods the cited book units use. " +
  "EXERCISES: only in the lesson's last objective, and only when the book map has exercise units. " +
  "Only in the lesson's last objective, end with one closing slide (role summary): the lesson's main ideas in two short lines. " +
  "Every teaching slide needs a meaningful visual that explains a relationship, process, comparison, structure or concrete idea from the textbook.";
