import { memo } from 'react';
import { Handle, Position, type NodeProps, NodeResizer } from '@xyflow/react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { CloudIcon } from '@/components/CloudIcon';
import { resolveCloudIconSlug } from '@/lib/cloudIcons';
import {
  Database,
  Cpu,
  Users,
  Box as BoxIcon,
  Link2,
} from 'lucide-react';

function NodeCountBadges({ t, m }: { t: number; m: number }) {
  if (t === 0 && m === 0) return null;
  return (
    <div className="absolute -bottom-4 left-1/2 -translate-x-1/2 flex gap-1 pointer-events-none whitespace-nowrap">
      {t > 0 && (
        <span className="inline-flex items-center text-[9px] font-bold leading-none px-1.5 py-0.5 rounded-full bg-destructive/15 text-destructive border border-destructive/25">
          T{t}
        </span>
      )}
      {m > 0 && (
        <span className="inline-flex items-center text-[9px] font-bold leading-none px-1.5 py-0.5 rounded-full border" style={{
          backgroundColor: 'color-mix(in srgb, var(--element-mitigation) 15%, transparent)',
          color: 'var(--element-mitigation)',
          borderColor: 'color-mix(in srgb, var(--element-mitigation) 25%, transparent)'
        }}>
          M{m}
        </span>
      )}
    </div>
  );
}

interface NodeStyle {
  icon: React.ComponentType<any>;
  bg: React.CSSProperties;
  border: string;
  borderColor: string;
  lineColor: string;
  iconColor: React.CSSProperties;
  textColor: React.CSSProperties;
  shape: 'circle' | 'parallel' | 'rectangle' | 'dashed';
}

const getNodeStyles = (type: string): NodeStyle => {
  const baseStyle: Record<string, NodeStyle> = {
    process: {
      icon: Cpu,
      bg: { backgroundColor: 'color-mix(in srgb, var(--primary) 8%, transparent)' },
      border: 'border-primary/70',
      borderColor: 'var(--primary)',
      lineColor: 'var(--primary)',
      iconColor: { color: 'var(--primary)' },
      textColor: { color: 'var(--foreground)' },
      shape: 'circle',
    },
    datastore: {
      icon: Database,
      bg: { backgroundColor: 'color-mix(in srgb, var(--element-datastore) 8%, transparent)' },
      border: 'border-[color:var(--element-datastore)]',
      borderColor: 'var(--element-datastore)',
      lineColor: 'var(--element-datastore)',
      iconColor: { color: 'var(--element-datastore)' },
      textColor: { color: 'var(--lemon-800)' },
      shape: 'parallel',
    },
    external: {
      icon: Users,
      bg: { backgroundColor: 'color-mix(in srgb, var(--element-external) 8%, transparent)' },
      border: 'border-[color:var(--element-external)]',
      borderColor: 'var(--element-external)',
      lineColor: 'var(--element-external)',
      iconColor: { color: 'var(--element-external)' },
      textColor: { color: 'var(--ube-900)' },
      shape: 'rectangle',
    },
    boundary: {
      icon: BoxIcon,
      bg: { backgroundColor: 'color-mix(in srgb, var(--element-boundary) 8%, transparent)' },
      border: 'border-[color:var(--element-boundary)]',
      borderColor: 'var(--element-boundary)',
      lineColor: 'var(--element-boundary)',
      iconColor: { color: 'var(--element-boundary)' },
      textColor: { color: 'var(--clay-text-tertiary)' },
      shape: 'dashed',
    },
  };
  return baseStyle[type] || baseStyle.process;
};

const HEAT_COLORS: Record<string, string> = {
  critical: '#ef4444',
  high: '#f97316',
  medium: '#eab308',
  low: '#22c55e',
};

/** Badge for a node that links to another diagram (a collapsed sub-system
 * modeled — and threat-analyzed — in its own diagram elsewhere). Shows that
 * diagram's own threat count, colored by its worst severity, so the risk
 * carried by the collapsed sub-system stays visible without opening it. */
function LinkedDiagramBadge({ name, threatCount, severity }: { name?: string; threatCount?: number; severity?: string }) {
  if (!name) return null;
  const color = HEAT_COLORS[severity ?? ''] ?? '#94a3b8';
  return (
    <div
      className="absolute -top-4 left-1/2 -translate-x-1/2 flex pointer-events-none whitespace-nowrap"
      title={`${name}${threatCount ? ` — ${threatCount} threat${threatCount === 1 ? '' : 's'}` : ''}`}
    >
      <span
        className="inline-flex items-center gap-0.5 text-[9px] font-bold leading-none px-1.5 py-0.5 rounded-full border"
        style={{ backgroundColor: `color-mix(in srgb, ${color} 15%, transparent)`, color, borderColor: `color-mix(in srgb, ${color} 35%, transparent)` }}
      >
        <Link2 className="h-2 w-2" />
        {threatCount ?? 0}
      </span>
    </div>
  );
}

function getHeatmapGlow(heatmapEnabled: boolean, threatCount: number, maxSeverity?: string): React.CSSProperties {
  if (!heatmapEnabled || threatCount === 0) return {};
  const color = HEAT_COLORS[maxSeverity ?? 'low'] ?? HEAT_COLORS.low;
  return { boxShadow: `0 0 0 2px ${color}, 0 0 12px 2px ${color}55` };
}

function DiagramNode({ data, selected }: NodeProps) {
  const { t } = useTranslation('diagramEditorCore');
  const nodeType = (data.type as string) || 'process';
  const style = getNodeStyles(nodeType);
  const Icon = style.icon;
  const threatCount = (data.threatCount as number) || 0;
  const mitigationCount = (data.mitigationCount as number) || 0;
  const isDropTarget = (data.isDropTarget as boolean) || false;
  const heatmapEnabled = (data.heatmapEnabled as boolean) || false;
  const maxSeverity = data.maxSeverity as string | undefined;
  const aiFocused = (data.aiFocused as boolean) || false;
  const linkedDiagramName = data.linkedDiagramName as string | undefined;
  const linkedThreatCount = data.linkedThreatCount as number | undefined;
  const linkedMaxSeverity = data.linkedMaxSeverity as string | undefined;
  const heatGlow = getHeatmapGlow(heatmapEnabled, threatCount, maxSeverity);
  // When a real vendor/product icon is available, it already communicates
  // what the element is — the extra DFD shape decoration (circle outline,
  // datastore's double bars) becomes redundant clutter. Drop it and fall
  // back to a plain rounded card, without changing the box's underlying
  // size/growth behavior (still fixed for process, still grows with the
  // label for datastore/external) — the auto-layout spacing math depends
  // on that staying the same regardless of how it's decorated.
  const hasVendorIcon = !!resolveCloudIconSlug(data.technology as string | undefined);

  // Process - Circle (DFD standard)
  if (style.shape === 'circle') {
    return (
      <div className="relative">
        <Handle
          type="target"
          position={Position.Top}
          id="target-top"
          className="!bg-primary !w-2 !h-2 !border-2 !border-white dark:!border-background"
        />
        <Handle
          type="source"
          position={Position.Top}
          id="source-top"
          className="!bg-primary !w-2 !h-2 !border-2 !border-white dark:!border-background"
        />
        <Handle
          type="target"
          position={Position.Right}
          id="target-right"
          className="!bg-primary !w-2 !h-2 !border-2 !border-white dark:!border-background"
        />
        <Handle
          type="source"
          position={Position.Right}
          id="source-right"
          className="!bg-primary !w-2 !h-2 !border-2 !border-white dark:!border-background"
        />
        <Handle
          type="target"
          position={Position.Bottom}
          id="target-bottom"
          className="!bg-primary !w-2 !h-2 !border-2 !border-white dark:!border-background"
        />
        <Handle
          type="source"
          position={Position.Bottom}
          id="source-bottom"
          className="!bg-primary !w-2 !h-2 !border-2 !border-white dark:!border-background"
        />
        <Handle
          type="target"
          position={Position.Left}
          id="target-left"
          className="!bg-primary !w-2 !h-2 !border-2 !border-white dark:!border-background"
        />
        <Handle
          type="source"
          position={Position.Left}
          id="source-left"
          className="!bg-primary !w-2 !h-2 !border-2 !border-white dark:!border-background"
        />
        <div className="relative">
          <div
            className={cn(
              'flex flex-col items-center justify-center transition-all duration-200',
              'w-24 h-24 p-2',
              hasVendorIcon
                ? 'rounded-xl border'
                : cn(
                    'rounded-full border-2 shadow-lg',
                    style.border,
                    selected && 'ring-2 ring-primary/60 ring-offset-2 shadow-xl scale-110',
                    aiFocused && !selected && 'ring-2 ring-blue-500 ring-offset-2'
                  )
            )}
            style={
              hasVendorIcon
                ? { borderColor: selected ? style.borderColor : 'transparent', ...heatGlow }
                : { ...(style.bg as React.CSSProperties), ...heatGlow }
            }
          >
            <CloudIcon
              technology={data.technology as string | undefined}
              className="h-11 w-11 mb-0.5 shrink-0"
              fallback={<Icon className="h-6 w-6 mb-0.5 shrink-0" style={style.iconColor as React.CSSProperties} />}
            />
            <div className="font-medium text-[10px] text-center leading-tight" style={style.textColor as React.CSSProperties}>
              {data.label as string}
            </div>
          </div>
          <NodeCountBadges t={threatCount} m={mitigationCount} />
          <LinkedDiagramBadge name={linkedDiagramName} threatCount={linkedThreatCount} severity={linkedMaxSeverity} />
        </div>
      </div>
    );
  }

  // Data Store - Parallel lines (DFD standard)
  if (style.shape === 'parallel') {
    return (
      <div className="relative">
        <Handle
          type="target"
          position={Position.Top}
          id="target-top"
          className="!bg-[var(--element-datastore)] !w-2 !h-2 !border-2 !border-white dark:!border-background"
        />
        <Handle
          type="source"
          position={Position.Top}
          id="source-top"
          className="!bg-[var(--element-datastore)] !w-2 !h-2 !border-2 !border-white dark:!border-background"
        />
        <Handle
          type="target"
          position={Position.Right}
          id="target-right"
          className="!bg-[var(--element-datastore)] !w-2 !h-2 !border-2 !border-white dark:!border-background"
        />
        <Handle
          type="source"
          position={Position.Right}
          id="source-right"
          className="!bg-[var(--element-datastore)] !w-2 !h-2 !border-2 !border-white dark:!border-background"
        />
        <Handle
          type="target"
          position={Position.Bottom}
          id="target-bottom"
          className="!bg-[var(--element-datastore)] !w-2 !h-2 !border-2 !border-white dark:!border-background"
        />
        <Handle
          type="source"
          position={Position.Bottom}
          id="source-bottom"
          className="!bg-[var(--element-datastore)] !w-2 !h-2 !border-2 !border-white dark:!border-background"
        />
        <Handle
          type="target"
          position={Position.Left}
          id="target-left"
          className="!bg-[var(--element-datastore)] !w-2 !h-2 !border-2 !border-white dark:!border-background"
        />
        <Handle
          type="source"
          position={Position.Left}
          id="source-left"
          className="!bg-[var(--element-datastore)] !w-2 !h-2 !border-2 !border-white dark:!border-background"
        />
        <div className={cn('relative transition-all duration-200', !hasVendorIcon && selected && 'scale-105')}>
          {/* Top line — only for the plain DFD shape; a real vendor icon already conveys "datastore" */}
          {!hasVendorIcon && (
            <div className="absolute top-0 left-0 right-0 h-0.5" style={{ backgroundColor: style.lineColor }} />
          )}
          {/* Content */}
          <div
            className={cn(
              'px-3 py-2',
              hasVendorIcon ? 'rounded-xl border w-[110px]' : 'min-w-[140px]'
            )}
            style={{
              ...(hasVendorIcon ? { borderColor: selected ? style.borderColor : 'transparent' } : style.bg),
              ...(!hasVendorIcon && selected && {
                outline: '2px solid var(--element-datastore)',
                outlineOffset: '2px'
              }),
              ...(!hasVendorIcon && aiFocused && !selected && {
                outline: '2px solid #3b82f6',
                outlineOffset: '2px'
              }),
              ...heatGlow,
            }}
          >
            <div className={hasVendorIcon ? 'flex flex-col items-center gap-1 text-center' : 'flex items-center gap-2'}>
              <CloudIcon
                technology={data.technology as string | undefined}
                className="h-10 w-10 shrink-0"
                fallback={<Icon className="h-6 w-6 shrink-0" style={style.iconColor} />}
              />
              <div
                className={cn('font-medium leading-tight', hasVendorIcon ? 'text-xs whitespace-normal' : 'text-sm')}
                style={hasVendorIcon ? { color: 'var(--foreground)' } : style.textColor}
              >
                {data.label as string}
              </div>
            </div>
          </div>
          {/* Bottom line */}
          {!hasVendorIcon && (
            <div className="absolute bottom-0 left-0 right-0 h-0.5" style={{ backgroundColor: style.lineColor }} />
          )}
          <NodeCountBadges t={threatCount} m={mitigationCount} />
          <LinkedDiagramBadge name={linkedDiagramName} threatCount={linkedThreatCount} severity={linkedMaxSeverity} />
        </div>
      </div>
    );
  }

  // External Entity - Rectangle (DFD standard)
  if (style.shape === 'rectangle') {
    return (
      <div className="relative">
        <Handle
          type="target"
          position={Position.Top}
          id="target-top"
          className="!bg-[var(--element-external)] !w-2 !h-2 !border-2 !border-white dark:!border-background"
        />
        <Handle
          type="source"
          position={Position.Top}
          id="source-top"
          className="!bg-[var(--element-external)] !w-2 !h-2 !border-2 !border-white dark:!border-background"
        />
        <Handle
          type="target"
          position={Position.Right}
          id="target-right"
          className="!bg-[var(--element-external)] !w-2 !h-2 !border-2 !border-white dark:!border-background"
        />
        <Handle
          type="source"
          position={Position.Right}
          id="source-right"
          className="!bg-[var(--element-external)] !w-2 !h-2 !border-2 !border-white dark:!border-background"
        />
        <Handle
          type="target"
          position={Position.Bottom}
          id="target-bottom"
          className="!bg-[var(--element-external)] !w-2 !h-2 !border-2 !border-white dark:!border-background"
        />
        <Handle
          type="source"
          position={Position.Bottom}
          id="source-bottom"
          className="!bg-[var(--element-external)] !w-2 !h-2 !border-2 !border-white dark:!border-background"
        />
        <Handle
          type="target"
          position={Position.Left}
          id="target-left"
          className="!bg-[var(--element-external)] !w-2 !h-2 !border-2 !border-white dark:!border-background"
        />
        <Handle
          type="source"
          position={Position.Left}
          id="source-left"
          className="!bg-[var(--element-external)] !w-2 !h-2 !border-2 !border-white dark:!border-background"
        />
        <div className="relative">
          <div
            className={cn(
              'px-3 py-2 transition-all duration-200',
              hasVendorIcon
                ? 'rounded-xl border w-[110px]'
                : cn(
                    'min-w-[120px] border-2 shadow-lg',
                    selected && 'ring-2 ring-[color:var(--element-external)] ring-offset-2 shadow-xl scale-105',
                    aiFocused && !selected && 'ring-2 ring-blue-500 ring-offset-2'
                  )
            )}
            style={{
              ...(hasVendorIcon
                ? { borderColor: selected ? style.borderColor : 'transparent' }
                : { ...style.bg, borderColor: style.borderColor }),
              ...heatGlow,
            }}
          >
            <div className={hasVendorIcon ? 'flex flex-col items-center gap-1 text-center' : 'flex items-center gap-2'}>
              <CloudIcon
                technology={data.technology as string | undefined}
                className="h-10 w-10 shrink-0"
                fallback={<Icon className="h-6 w-6 shrink-0" style={style.iconColor} />}
              />
              <div
                className={cn('font-medium leading-tight', hasVendorIcon ? 'text-xs whitespace-normal' : 'text-sm')}
                style={hasVendorIcon ? { color: 'var(--foreground)' } : style.textColor}
              >
                {data.label as string}
              </div>
            </div>
          </div>
          <NodeCountBadges t={threatCount} m={mitigationCount} />
          <LinkedDiagramBadge name={linkedDiagramName} threatCount={linkedThreatCount} severity={linkedMaxSeverity} />
        </div>
      </div>
    );
  }

  // Trust Boundary - Dashed rectangle (resizable)
  if (style.shape === 'dashed') {
    return (
      <div className="relative w-full h-full">
        <Handle
          type="target"
          position={Position.Top}
          id="target-top"
          className="!bg-[var(--element-boundary)] !w-2 !h-2 !border-2 !border-white dark:!border-background"
        />
        <Handle
          type="source"
          position={Position.Top}
          id="source-top"
          className="!bg-[var(--element-boundary)] !w-2 !h-2 !border-2 !border-white dark:!border-background"
        />
        <Handle
          type="target"
          position={Position.Right}
          id="target-right"
          className="!bg-[var(--element-boundary)] !w-2 !h-2 !border-2 !border-white dark:!border-background"
        />
        <Handle
          type="source"
          position={Position.Right}
          id="source-right"
          className="!bg-[var(--element-boundary)] !w-2 !h-2 !border-2 !border-white dark:!border-background"
        />
        <Handle
          type="target"
          position={Position.Bottom}
          id="target-bottom"
          className="!bg-[var(--element-boundary)] !w-2 !h-2 !border-2 !border-white dark:!border-background"
        />
        <Handle
          type="source"
          position={Position.Bottom}
          id="source-bottom"
          className="!bg-[var(--element-boundary)] !w-2 !h-2 !border-2 !border-white dark:!border-background"
        />
        <Handle
          type="target"
          position={Position.Left}
          id="target-left"
          className="!bg-[var(--element-boundary)] !w-2 !h-2 !border-2 !border-white dark:!border-background"
        />
        <Handle
          type="source"
          position={Position.Left}
          id="source-left"
          className="!bg-[var(--element-boundary)] !w-2 !h-2 !border-2 !border-white dark:!border-background"
        />
        <div
          className={cn(
            'w-full h-full border-2 rounded-lg transition-all duration-150 p-4',
            isDropTarget ? 'border-solid ring-2 ring-primary/40 ring-offset-1' : 'border-dashed',
            selected && !isDropTarget && 'ring-2 ring-stone-400 ring-offset-2',
            aiFocused && !selected && !isDropTarget && 'ring-2 ring-blue-500 ring-offset-2'
          )}
          style={{
            minWidth: '200px',
            minHeight: '150px',
            borderColor: isDropTarget ? 'var(--primary)' : style.borderColor,
            backgroundColor: isDropTarget
              ? 'color-mix(in srgb, var(--primary) 6%, color-mix(in srgb, var(--element-boundary) 8%, transparent))'
              : (style.bg as React.CSSProperties).backgroundColor,
          }}
        >
          <div className="flex items-start gap-2 absolute top-2 left-2">
            <Icon className="h-4 w-4" style={isDropTarget ? { color: 'var(--primary)' } : style.iconColor} />
            <div className="font-medium text-xs" style={isDropTarget ? { color: 'var(--primary)' } : style.textColor}>
              {data.label as string}
            </div>
          </div>
          {isDropTarget && (
            <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 pointer-events-none">
              <span className="text-[10px] font-semibold text-primary/70 bg-primary/10 px-2 py-0.5 rounded-full border border-primary/20">
                {t('diagramNode.releaseToAttach')}
              </span>
            </div>
          )}
          <div className="absolute bottom-2 right-2 flex items-center gap-1.5">
            {(threatCount > 0 || mitigationCount > 0) && (
              <div className="flex gap-1">
                {threatCount > 0 && (
                  <span className="inline-flex items-center text-[9px] font-bold leading-none px-1.5 py-0.5 rounded-full bg-destructive/15 text-destructive border border-destructive/25">
                    T{threatCount}
                  </span>
                )}
                {mitigationCount > 0 && (
                  <span className="inline-flex items-center text-[9px] font-bold leading-none px-1.5 py-0.5 rounded-full border" style={{
                    backgroundColor: 'color-mix(in srgb, var(--element-mitigation) 15%, transparent)',
                    color: 'var(--element-mitigation)',
                    borderColor: 'color-mix(in srgb, var(--element-mitigation) 25%, transparent)'
                  }}>
                    M{mitigationCount}
                  </span>
                )}
              </div>
            )}
            <span className="text-xs text-muted-foreground/50 italic">{t('diagramNode.trustBoundaryLabel')}</span>
          </div>
        </div>
        <NodeResizer
          minWidth={200}
          minHeight={150}
          isVisible={selected}
          lineClassName="!border-[var(--element-boundary)]"
          handleClassName="!h-3 !w-3 !bg-[var(--element-boundary)]"
        />
      </div>
    );
  }

  return null;
}

export default memo(DiagramNode);
