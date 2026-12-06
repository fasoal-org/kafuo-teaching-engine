'use client';

/**
 * GTP DG5-WP3 T5: the typed answer inputs (numeric, math expression, true/false), shared by
 * the quiz view and the in-slide activity panel.
 *
 * - Numeric: Arabic-Indic (٠–٩) and Extended (۰–۹) digits, `٫` / `،` decimals and a unit
 *   are accepted as typed; nothing is rewritten in the box. A Latin comma between digits
 *   («3,5») is flagged as ambiguous before submit.
 * - Math expression: plain notation (`2x+4`, `(x-1)/2`, `x^2`), written left to right.
 * - True/false: two buttons whose values are `true` / `false` (what the grader reads).
 *
 * The live check only says whether the input can be read; it never grades.
 */
import { cn } from '@/lib/utils';
import { useI18n } from '@/lib/hooks/use-i18n';
import { checkTypedInput, type TypedAnswerType } from '@/lib/interaction/typed-answers';

/**
 * A typed QUIZ answer can be submitted. GTP fix-plan V1.1 D3-review-2 (m10 browser): a typed
 * quiz question exists only in a g5.v16 package, so it reads as its g5.v16 key (`gtp11`).
 */
export function typedInputSubmittable(type: TypedAnswerType, value: string | undefined): boolean {
  return checkTypedInput(type, value ?? '', { gtp11: true }) === 'readable';
}

export function TypedAnswerField({
  type,
  value,
  onChange,
  disabled,
  unit,
  trueLabel,
  falseLabel,
  gtp11 = false,
}: {
  type: TypedAnswerType;
  value?: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  /** The expected unit, shown beside a numeric box. */
  unit?: string;
  trueLabel?: string;
  falseLabel?: string;
  /** GTP fix-plan V1.1 C-review m10: a g5.v16 input (an activity) reads as its key will. */
  gtp11?: boolean;
}) {
  const { t } = useI18n();

  if (type === 'true_false') {
    const options = [
      { value: 'true', label: trueLabel ?? t('quiz.trueOption') },
      { value: 'false', label: falseLabel ?? t('quiz.falseOption') },
    ];
    return (
      <div className="grid grid-cols-2 gap-2" role="radiogroup">
        {options.map((option) => {
          const selected = value === option.value;
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={disabled}
              onClick={() => !disabled && onChange(option.value)}
              className={cn(
                'rounded-xl border px-4 py-3 text-sm font-medium transition-all',
                selected
                  ? 'border-violet-400 bg-violet-50 ring-1 ring-violet-200 dark:bg-violet-900/30 dark:ring-violet-700'
                  : 'border-gray-200 hover:border-violet-200 hover:bg-violet-50/50 dark:border-gray-600 dark:hover:border-violet-700',
                disabled && 'cursor-default opacity-80',
              )}
            >
              {option.label}
            </button>
          );
        })}
      </div>
    );
  }

  const check = checkTypedInput(type, value ?? '', { gtp11 });
  const message =
    check === 'ambiguous'
      ? t('quiz.ambiguousNumber')
      : check === 'unreadable'
        ? type === 'numeric'
          ? t('quiz.unreadableNumber')
          : t('quiz.unreadableExpression')
        : null;

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2">
        <input
          type="text"
          dir="ltr"
          inputMode={type === 'numeric' ? 'decimal' : 'text'}
          autoComplete="off"
          spellCheck={false}
          value={value ?? ''}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
          placeholder={
            type === 'numeric' ? t('quiz.numericPlaceholder') : t('quiz.expressionPlaceholder')
          }
          aria-invalid={message ? true : undefined}
          className={cn(
            'w-full rounded-xl border p-3 text-sm focus:outline-none focus:ring-2 dark:bg-gray-800/50 dark:text-gray-200',
            message
              ? 'border-amber-300 focus:ring-amber-100 dark:border-amber-700'
              : 'border-gray-200 focus:border-violet-300 focus:ring-violet-100 dark:border-gray-600',
          )}
        />
        {unit && (
          <span className="shrink-0 text-sm text-gray-500 dark:text-gray-400" dir="ltr">
            {unit}
          </span>
        )}
      </div>
      {message && <p className="text-xs text-amber-700 dark:text-amber-300">{message}</p>}
    </div>
  );
}
