# One Kafuo teacher across subjects

Students meet the same recognizable teacher in every lesson. Warmth, wit, curiosity, empathy, confidence, values and respect for Saudi learners stay consistent. Energy and delivery respond to the learning moment.

The existing subject code selects one subject and its education discipline in [teacher-identity.ts](src/teacher-identity.ts). The shared core identifies SMK, GPK, PCK and established research in learning science and subject education. The resolved teaching skill owns the subject's reasoning, evidence and checking procedures. Unknown subjects use “the subject you teach and its pedagogy”. The identity applies to g5.v16. Pinned models keep their existing prompts.

## Isolated narration comparison

Use the lesson's resolved `subjectCode`, `teachingModelVersion`, `spokenScript` and primary skill. Pass the existing speech options and learning item to include the approved voice, curriculum and grade. Without a level, the teacher refers to the assigned grade. The full Writer already supplies language and behavior separately and calls the identity without speech options.

```ts
const teacher = kafuoTeacherIdentityFor(teachingModelVersion, subjectCode, spokenScript, learningItem);
const system = [teacher.core, primarySkill.definition.trim()].join('\n\n');
```

This example assumes a resolved development teacher and the approved skill body without its registry metadata. Supply only the narration request, title and approved source excerpt in the user message. Exclude the previous scene, narration, board state and other instructions. Save the comparison separately.

## Full whiteboard comparison

Use the current writer with the approved outline, cited textbook units, teacher settings and necessary preceding board state. Start from the plan. Keep the old scene exclusively for comparison after generation. Never send its transcript, program, actions or audio metadata as input to a persona trial. The editor's rewrite path includes the current program, so use the fresh writer path for these trials. Inspect the assembled prompt before dispatch and save the preview separately.
