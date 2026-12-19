import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { whiteboardEpisodeIssues } from '@openmaic/dsl';
import {
  buildPrompt,
  parseWhiteboardEpisodeResponse,
  interpolateVariables,
  loadSnippet,
  processConditionalBlocks,
  PROMPT_IDS,
  type PromptId,
} from '@openmaic/generation';
import { describe, expect, test } from 'vitest';

const PACKAGE_ROOT = fileURLToPath(new URL('../', import.meta.url));
const UPSTREAM_ROOT = join(PACKAGE_ROOT, '../whiteboard-runtime/vendor/upstream');
const TEACHING_SNIPPETS = [
  'teaching-mission',
  'teaching-single-voice',
  'teaching-speech-accuracy',
  'teaching-quality',
  'teaching-saudi-register',
  'teaching-continuity',
  'teaching-pacing',
  'teaching-self-review',
] as const;

const EPISODE = {
  episodeId: 'episode-balance',
  title: 'ميزان المعادلة',
  episodeLanguage: 'ar-SA',
  keyPoints: 'معنى التساوي، وتمثيل الطرفين بالميزان',
  description: 'اربط طرفي المعادلة بكفتي الميزان، ثم اطرح السؤال للتفكير المستقل.',
  languageDirective: 'اشرح بالعربية السعودية، وانطق الرموز الرياضية بوضوح.',
};

function sourceTeachingIncludes(promptId: PromptId) {
  const source = readFileSync(join(PACKAGE_ROOT, 'templates', promptId, 'system.md'), 'utf8');
  return Array.from(source.matchAll(/\{\{snippet:(teaching-[\w-]+)\}\}/g), (match) => match[1]);
}

describe('native whiteboard Writer prompt', () => {
  test('pins the rendered Arabic system and user prompts', async () => {
    const prompt = buildPrompt(PROMPT_IDS.WHITEBOARD_EPISODE, {
      ...EPISODE,
      arabicNarration: true,
      hasFlowContext: true,
      flowContextText:
        'Flow position: guided_practice. Open the question for an independent attempt.',
      hasSkillContext: true,
      skillContextText: 'PRIMARY SKILL: visual-analogy@v1\nUse the balance to teach equality.',
      hasRoleGuidance: true,
      roleGuidance: 'Frame an independent attempt, with a question the learner can solve.',
      hasLearnerFirstNarration: true,
      learnerFirstNarrationRules: 'Use the source’s meaning in natural spoken Arabic.',
      hasSourceContext: true,
      sourceContextText: '[[CONTENT_UNIT equality]]\nطرفا المعادلة لهما القيمة نفسها.',
      hasNarrationPoints: true,
      narrationPointsText: 'فسّر معنى علامة التساوي.',
      hasPredecessorBoard: true,
      predecessorBoard: JSON.stringify([
        { episodeId: 'earlier', objects: [{ drawing: { id: 'balance', op: 'widget', y: 620 } }] },
      ]),
      hasApprovedSourceAssets: true,
      approvedSourceAssets: JSON.stringify([{ ref: 'asset:figure-balance', alt: 'شكل ميزان' }]),
      hasSceneTransition: true,
      sceneTransitionText: 'ابدأ بالسؤال الذي يمهّد للمحاولة المستقلة.',
      hasScientificIssueReporting: true,
    });

    expect(prompt).not.toBeNull();
    expect(prompt!.system).not.toMatch(/\{\{/);
    expect(prompt!.user).not.toMatch(/\{\{/);
    expect(
      prompt!.system.split('The complete response follows the native Kafuo JSON contract.'),
    ).toHaveLength(2);
    const example = prompt!.system.match(/^Example episode: (.+)$/m);
    expect(example).not.toBeNull();
    const wire = JSON.parse(example![1]!);
    expect(wire.program.steps[0]).not.toHaveProperty('say');
    const { content } = parseWhiteboardEpisodeResponse(example![1]!, {
      episodeId: 'example_episode',
      language: 'ar-SA',
    });
    expect(whiteboardEpisodeIssues(content)).toEqual([]);
    expect(content.program.steps[0]!.say).toContain('الحين نكتب ميل المستقيم.');
    expect(content.program.steps[0]!.ops[0]!.cue?.text).toBe('ميل');
    await expect(prompt!.system).toMatchFileSnapshot(
      './whiteboard-episode-prompt-golden/ar-episode.system.txt',
    );
    await expect(prompt!.user).toMatchFileSnapshot(
      './whiteboard-episode-prompt-golden/ar-episode.user.txt',
    );
  });

  test('keeps the entire operation protocol cacheable across different flow and skill contexts', () => {
    const make = (tag: string) =>
      buildPrompt(PROMPT_IDS.WHITEBOARD_EPISODE, {
        ...EPISODE,
        hasFlowContext: true,
        flowContextText: 'FLOW-' + tag,
        hasSkillContext: true,
        skillContextText: 'SKILL-' + tag,
      })!.system;
    const first = make('A');
    const next = make('B');
    expect(first.indexOf('SKILL-A')).toBeGreaterThan(first.indexOf('## Native Kafuo contract'));
    expect(first.indexOf('FLOW-A')).toBeGreaterThan(first.indexOf('SKILL-A'));
    expect(first.slice(0, first.indexOf('SKILL-A'))).toEqual(
      next.slice(0, next.indexOf('SKILL-B')),
    );
    expect(next).toContain('SKILL-B');
    expect(next).not.toContain('SKILL-A');
  });

  test('shares the teaching mission and final review while keeping slide-specific rules on slides', () => {
    expect(sourceTeachingIncludes(PROMPT_IDS.SLIDE_ACTIONS)).toEqual(TEACHING_SNIPPETS);
    const shared = ['teaching-mission', 'teaching-saudi-register', 'teaching-self-review'];
    expect(sourceTeachingIncludes(PROMPT_IDS.WHITEBOARD_EPISODE)).toEqual(shared);

    const variables = {
      teachingSurface: 'surface',
      teachingUnit: 'unit',
      teachingContinuityUnit: 'screen',
      teachingFocusCheck: 'points to the object it is speaking about',
    };
    const slide = buildPrompt(PROMPT_IDS.SLIDE_ACTIONS, variables);
    const whiteboard = buildPrompt(PROMPT_IDS.WHITEBOARD_EPISODE, { ...EPISODE, ...variables });

    for (const snippetId of TEACHING_SNIPPETS) {
      const passage = interpolateVariables(
        processConditionalBlocks(loadSnippet(snippetId), variables),
        variables,
      );
      expect(slide?.system).toContain(passage);
      if (shared.includes(snippetId)) expect(whiteboard?.system).toContain(passage);
    }
  });

  test.each([
    [
      'whiteboard-protocol-v1.md',
      'PROTOCOL.en.md',
      '1e7ff8bbeb5b1357e00ba0f60a16fa669d8250714cb3e95c47b39367a9e74eea',
    ],
    [
      'whiteboard-protocol-v1.1-widgets.md',
      'PROTOCOL-v1.1-widgets.md',
      '34b487fda74dfb1bb0e02e80d5c7f447adc60a27b9a85c9fc39ebfefbacb5366',
    ],
  ])('keeps pinned %s for recovery only', (snippet, protocol, digest) => {
    const bytes = readFileSync(join(PACKAGE_ROOT, 'snippets', snippet));
    expect(bytes.equals(readFileSync(join(UPSTREAM_ROOT, 'protocol', protocol)))).toBe(true);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(digest);

    const prompt = buildPrompt(PROMPT_IDS.WHITEBOARD_EPISODE, EPISODE);
    expect(prompt?.system).not.toContain(bytes.toString('utf8').trim());
    expect(prompt?.system).not.toContain('<upstream_protocol');
  });

  test('ships the upstream copyright and license notice verbatim', () => {
    const license = readFileSync(join(PACKAGE_ROOT, 'templates', 'whiteboard-episode', 'LICENSE'));
    expect(license.equals(readFileSync(join(UPSTREAM_ROOT, 'LICENSE')))).toBe(true);
    expect(createHash('sha256').update(license).digest('hex')).toBe(
      'ed7406a62bcb630f61fef4df17bb1832ac0bcb6dd0404a611f1d17cd606f1c07',
    );
  });

  test('includes explicit SCI-02 report instructions only when reporting is enabled', () => {
    const prompt = buildPrompt(PROMPT_IDS.WHITEBOARD_EPISODE, EPISODE);
    expect(prompt?.system).toBeDefined();
    expect(prompt?.system).not.toContain('## Scientific issue reports');
    expect(prompt?.system).not.toContain('## Learner checks');
    expect(prompt?.user).not.toContain('[[CONTENT_UNIT');

    const review = buildPrompt(PROMPT_IDS.WHITEBOARD_EPISODE, {
      ...EPISODE,
      hasScientificIssueReporting: true,
    });
    expect(review?.system).toContain('scientificIssueReports');
    expect(review?.system).toContain('Never put reports, source markers or their metadata in');
  });
});
