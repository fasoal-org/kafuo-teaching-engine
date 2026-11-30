# Generation Requirements

## LEARNER CONTENT — may appear on the slide

- **Title**: {{title}}
- **Key Points**:
  {{keyPoints}}

## PLANNING GUIDANCE — for your understanding only; nothing in this block is slide text

- **Planner's note**: {{description}}
{{#if hasScientificCorrection}}

Preserve the planner's teaching purpose and the Flow, but verify scientific statements against the original source and the scoped reviewer evidence. Where they conflict, correct only the affected claim. Keep unrelated parts, values, conditions and valid alternative formulations. Use the source's own figure labels and captions for attribution. An image with no established identity must not be given a textbook figure number or scientific identity inferred from the planner's description.
{{/if}}{{#if hasFlowContext}}

### Teaching Model Flow — this scene's phase

{{flowContextText}}
{{/if}}{{#if hasRoleGuidance}}

### What this slide is for

{{roleGuidance}}
{{/if}}{{#if hasLearnerFirstSlide}}

### Slide rules for this lesson (follow every one)

{{learnerFirstSlideRules}}
{{/if}}{{#if hasSourceContext}}

### Approved textbook source this slide teaches

{{sourceContextText}}

{{/if}}{{#if hasLessonBudgetSourceScope}}This is the authority for what this slide's key points cover. Keep its definitions, explanations, reasoning and worked-example steps accurate and complete across this slide and its narration: the key points stay on the slide, in concise slide wording; do not paste it as one block, and do not add parts of it that this slide's title and key points do not cover.
{{/if}}{{#if hasLegacySourceScope}}This is the authority for what this slide's key points cover. Keep its definitions, explanations, reasoning and worked-example steps accurate and complete on the slide, in concise slide wording; do not paste it as one block, and do not add parts of it that this slide's title and key points do not cover.
{{/if}}{{#if hasQuestionSourceContext}}

### The textbook's own question this slide sets

{{questionSourceText}}

Set the question exactly as the textbook prints it: the same numbers, values, units, symbols and wording. Never solve it, never show or hint at its answer on this slide, and never set a different question.
{{/if}}

{{teacherContext}}

## Available Resources

{{#if mediaElementEnabled}}
- **Available Media**: {{assignedImages}}
{{/if}}
- **Canvas Size**: {{canvas_width}} × {{canvas_height}} px

## Output Requirements

Based on the scene information above, generate a complete Canvas/PPT component for one page.

## Language Directive
{{languageDirective}}

**Must Follow**:

1. Output pure JSON directly, without any explanation or description
2. Do not wrap with ```json code blocks
3. Do not add any text before or after the JSON
4. Ensure the JSON format is correct and can be parsed directly
{{#if imageElementEnabled}}
- Use only the provided image IDs (for example, `img_1`) for source image `src` fields
{{/if}}
{{#if generatedVideoEnabled}}
- Use only the provided generated video media refs for video `mediaRef` fields
{{/if}}
5. All TextElement `height` values must be selected from the quick reference table in the system prompt

**Output Structure Example**:
{"background":{"type":"solid","color":"#ffffff"},"elements":[{"id":"title_001","type":"text","left":60,"top":50,"width":880,"height":76,"content":"<p style=\"font-size:32px;\"><strong>Title Content</strong></p>","defaultFontName":"","defaultColor":"#333333"},{"id":"content_001","type":"text","left":60,"top":150,"width":880,"height":130,"content":"<p style=\"font-size:18px;\">• Point One</p><p style=\"font-size:18px;\">• Point Two</p><p style=\"font-size:18px;\">• Point Three</p>","defaultFontName":"","defaultColor":"#333333"}]}{{#if hasSacredTextPolicy}}

## Protected quotes (copy exactly, never explain) / النصوص المحمية (تُنقل حرفيًا ولا تُشرح)

{{sacredQuotesText}}{{/if}}
