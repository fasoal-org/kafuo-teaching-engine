/**
 * GTP DG4 B.11 item 5: an `annotate` label is text the learner sees on the slide (only a
 * development version, g5.v16, generates `annotate`). The readers that judge what a slide
 * shows read it too: the sacred-text shown texts, the answer guard's spoken/board text
 * (through `annotationLabels`), the package reviewer's visible text, and Pi `read_scene`.
 * A scene without `annotate` reads exactly as before.
 */
import { describe, expect, it } from 'vitest';

import { sceneToReviewSlide } from '@/lib/server/teaching-package/package-review-input';
import { shownSceneTexts } from '@/lib/server/teaching-package/sacred-text';
import { annotationLabels } from '@/lib/whiteboard/lecture-board-text';
import type { AppScene } from '@/lib/types/stage';

const LABEL = 'الميل = 3';
const sceneWith = (actions: unknown[]) =>
  ({
    id: 's1',
    order: 1,
    title: 'الميل',
    type: 'slide',
    content: {
      type: 'slide',
      canvas: { elements: [{ id: 'e1', type: 'text', content: '<p>المستقيم</p>' }] },
    },
    actions,
  }) as unknown as AppScene;

const ANNOTATED = [
  { id: 'a1', type: 'speech', text: 'نشوف الميل' },
  { id: 'a2', type: 'annotate', elementId: 'e1', mark: 'label', label: LABEL },
  { id: 'a3', type: 'annotate', elementId: 'e1', mark: 'circle' },
];
const PLAIN = [{ id: 'a1', type: 'speech', text: 'نشوف الميل' }];

describe('annotate labels (B.11 item 5)', () => {
  it('annotationLabels reads only annotate labels, in order', () => {
    expect(annotationLabels(ANNOTATED)).toEqual([LABEL]);
    expect(annotationLabels(PLAIN)).toEqual([]);
    expect(annotationLabels(null)).toEqual([]);
  });

  it('the sacred-text shown texts include the label', () => {
    expect(shownSceneTexts([sceneWith(ANNOTATED) as never]).join('\n')).toContain(LABEL);
    expect(shownSceneTexts([sceneWith(PLAIN) as never]).join('\n')).not.toContain(LABEL);
  });

  it('the reviewer sees the label as visible slide text; a plain scene is unchanged', () => {
    const annotated = sceneToReviewSlide(sceneWith(ANNOTATED));
    const plain = sceneToReviewSlide(sceneWith(PLAIN));
    expect(annotated.visibleText).toBe(`${plain.visibleText}\nAnnotation: ${LABEL}`);
    expect(plain.visibleText).not.toContain('Annotation');
  });
});
