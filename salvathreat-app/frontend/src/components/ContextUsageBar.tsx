import { useTranslation } from 'react-i18next';

/**
 * How much of the active model's context window the last chat turn used —
 * shared by AIChatSheet and DiagramRightPanel's chat tab. This is exactly
 * the number that determines whether the NEXT message in the conversation
 * will fit: the whole point of surfacing it is to make what was previously
 * a silent, several-hours-to-diagnose failure (a request quietly exceeding
 * the model's context window) visible before it happens again.
 */
export interface ContextUsage {
  /** This turn's total prompt + completion tokens. */
  used: number;
  /** The active model's real context window (measured/discovered, not a guess). */
  max: number;
}

function formatTokenCount(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k`;
  return String(n);
}

export function ContextUsageBar({ usage }: { usage: ContextUsage }) {
  const { t } = useTranslation('diagramEditorCore');
  const pct = Math.min(100, Math.round((usage.used / usage.max) * 100));
  // Green well under budget, amber approaching it, red at genuine risk of
  // the next turn being rejected outright by the provider for exceeding it.
  const barColor =
    pct >= 90 ? 'bg-red-500' : pct >= 70 ? 'bg-amber-500' : 'bg-emerald-500';
  const textColor =
    pct >= 90
      ? 'text-red-600 dark:text-red-400'
      : pct >= 70
        ? 'text-amber-600 dark:text-amber-400'
        : 'text-muted-foreground';

  return (
    <div
      className="flex items-center gap-2 px-3 py-1 border-b border-border/60 shrink-0"
      title={t('diagramRightPanel.chat.contextUsage.tooltip', {
        used: usage.used.toLocaleString(),
        max: usage.max.toLocaleString(),
      })}
    >
      <span className="text-[10px] text-muted-foreground shrink-0">
        {t('diagramRightPanel.chat.contextUsage.label')}
      </span>
      <div className="relative flex h-1 flex-1 items-center overflow-hidden rounded-full bg-muted">
        <div
          className={`h-full rounded-full transition-all ${barColor}`}
          style={{ width: `${pct}%` }}
        />
      </div>
      <span className={`text-[10px] tabular-nums shrink-0 ${textColor}`}>
        {formatTokenCount(usage.used)}/{formatTokenCount(usage.max)} ({pct}%)
      </span>
    </div>
  );
}
