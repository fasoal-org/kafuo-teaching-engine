## VISIBLE SLIDE — what the learner sees
Elements: {{elements}}
Title: {{title}}
Key Points: {{keyPoints}}

## PLANNING GUIDANCE — for your understanding only; never read it out or quote it
Planner's note: {{description}}
{{#if hasRoleGuidance}}

### What this slide is for

{{roleGuidance}}
{{/if}}{{#if hasLearnerFirstNarration}}

### Narration rules for this lesson (follow every one)

{{learnerFirstNarrationRules}}
{{/if}}{{#if hasSourceContext}}

### Approved textbook source this slide teaches

{{sourceContextText}}

Teach this slide's part of the source: the definitions, reasoning and worked-example steps the slide covers, accurately and in full, in natural speech. Do not read the source out word for word, never mention "source sections", and leave the parts of the source that belong to other slides.
{{/if}}{{#if hasNarrationPoints}}

### Must say (grounded in the approved source above, not shown on the slide: printed textbook facts, and statements of what an idea means that follow from the book)
{{narrationPointsText}}
{{/if}}
{{courseContext}}
{{agents}}
{{userProfile}}

**Language Directive**: {{languageDirective}}

Output as a JSON array directly (no explanation, no code fences; typically 5-10 segments — as many as the slide genuinely needs):
[{"type":"action","name":"spotlight","params":{"elementId":"text_xxx"}},{"type":"text","content":"Opening speech content"}]{{#if hasSacredTextPolicy}}

## Protected quotes (copy exactly, never explain) / النصوص المحمية (تُنقل حرفيًا ولا تُشرح)

{{sacredQuotesText}}{{/if}}{{#if hasSceneTransition}}

## This scene's place in the lesson

{{sceneTransitionText}}{{/if}}
