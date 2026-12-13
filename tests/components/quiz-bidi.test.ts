// @vitest-environment jsdom
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { it, expect } from 'vitest';
import { QuizMathText } from '@/components/scene-renderers/quiz-view';
function render(text: string) {
  const div = document.createElement('div');
  div.dir = 'rtl';
  div.innerHTML = renderToStaticMarkup(createElement(QuizMathText, { text }));
  return div;
}
it('isolates both signed coordinates in an Arabic question', () => {
  const div = render('هما (-2, 4) و (8, 10)، فما هي المعادلة؟');
  expect(div.querySelectorAll('bdi[dir=ltr]')).toHaveLength(2);
  expect(div.querySelector('bdi')?.textContent).toContain('-2');
});
it('keeps the whole equation together and preserves explicit TeX', () => {
  expect(render('y = 3x - 2').querySelector('bdi[dir=ltr] .katex')).toBeTruthy();
  expect(render('حل $x-2$').querySelector('[dir=ltr] .katex')).toBeTruthy();
});
