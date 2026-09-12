import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { ArrowUp, ArrowDown, Plus, Minus, Edit, AlertTriangle, Shield } from 'lucide-react';
import { diagramVersionsApi } from '@/lib/api';
import { toast } from 'sonner';
import DiagramDiffCanvas from '@/components/DiagramDiffCanvas';

interface ElementChange {
  element_id: string;
  element_type: string;
  change_type: 'added' | 'removed' | 'modified';
  before?: any;
  after?: any;
}

interface ThreatChange {
  element_id: string;
  threat_id: number;
  change_type: 'added' | 'removed' | 'modified';
  before?: any;
  after?: any;
  risk_score_delta?: number;
}

interface MitigationChange {
  element_id: string;
  mitigation_id: number;
  change_type: 'added' | 'removed' | 'modified';
  before?: any;
  after?: any;
}

interface VersionComparison {
  from_version: number;
  to_version: number;
  nodes_added: ElementChange[];
  nodes_removed: ElementChange[];
  nodes_modified: ElementChange[];
  edges_added: ElementChange[];
  edges_removed: ElementChange[];
  edges_modified: ElementChange[];
  threats_added: ThreatChange[];
  threats_removed: ThreatChange[];
  threats_modified: ThreatChange[];
  mitigations_added: MitigationChange[];
  mitigations_removed: MitigationChange[];
  mitigations_modified: MitigationChange[];
  total_risk_score_delta: number;
  from_total_risk_score: number;
  to_total_risk_score: number;
}

interface DiagramVersionComparisonProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  diagramId: number;
  fromVersion: number;
  toVersion: number;
}

export default function DiagramVersionComparison({
  open,
  onOpenChange,
  diagramId,
  fromVersion,
  toVersion,
}: DiagramVersionComparisonProps) {
  const { t } = useTranslation('diagramCollab');
  const [comparison, setComparison] = useState<VersionComparison | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (open && diagramId && fromVersion && toVersion) {
      loadComparison();
    }
  }, [open, diagramId, fromVersion, toVersion]);

  const loadComparison = async () => {
    setLoading(true);
    try {
      const response = await diagramVersionsApi.compare(diagramId, fromVersion, toVersion);
      setComparison(response.data);
    } catch (error) {
      console.error('Failed to load comparison:', error);
      toast.error(t('diagramVersionComparison.toast.loadError'));
    } finally {
      setLoading(false);
    }
  };

  const renderChangeIcon = (type: string) => {
    const getColor = (t: string) => {
      switch (t) {
        case 'added':
          return 'var(--element-mitigation)';
        case 'removed':
          return 'var(--element-threat)';
        case 'modified':
          return 'var(--element-removal)';
        default:
          return 'currentColor';
      }
    };

    switch (type) {
      case 'added':
        return <Plus className="h-4 w-4" style={{ color: getColor(type) }} />;
      case 'removed':
        return <Minus className="h-4 w-4" style={{ color: getColor(type) }} />;
      case 'modified':
        return <Edit className="h-4 w-4" style={{ color: getColor(type) }} />;
      default:
        return null;
    }
  };

  const renderChangeBadge = (type: string) => {
    const variants: Record<string, any> = {
      added: 'default',
      removed: 'destructive',
      modified: 'secondary',
    };

    return (
      <Badge variant={variants[type] || 'outline'} className="capitalize">
        {t(`diagramVersionComparison.changeType.${type}`)}
      </Badge>
    );
  };

  const renderRiskTrend = (delta: number) => {
    if (delta > 0) {
      return (
        <div className="flex items-center gap-1" style={{ color: 'var(--element-threat)' }}>
          <ArrowUp className="h-4 w-4" />
          <span className="text-sm font-medium">+{delta}</span>
        </div>
      );
    } else if (delta < 0) {
      return (
        <div className="flex items-center gap-1" style={{ color: 'var(--element-mitigation)' }}>
          <ArrowDown className="h-4 w-4" />
          <span className="text-sm font-medium">{delta}</span>
        </div>
      );
    }
    return <span className="text-sm text-muted-foreground">{t('diagramVersionComparison.noChange')}</span>;
  };

  const getElementDisplayName = (item: any, id: string) => {
    if (!item) return id;
    // For nodes: data.label, data.name, or name
    const name = item.data?.label || item.data?.name || item.data?.display_name || item.label || item.name || item.display_name;
    return name || id;
  };

  const getThreatDisplayName = (change: ThreatChange) => {
    const item = change.after || change.before;
    if (!item) return `Threat #${change.threat_id}`;
    
    return item.threat_name || item.name || item.display_name || item.threat?.name || `Threat #${change.threat_id}`;
  };

  const getThreatElementLabel = (change: ThreatChange) => {
    const item = change.after || change.before;
    if (!item) return change.element_id;
    
    return item.node_label || item.element_label || item.element_name || change.element_id;
  };

  if (!comparison && !loading) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="!max-w-3xl !max-h-[80vh]">
        <DialogHeader>
          <DialogTitle>
            {t('diagramVersionComparison.dialogTitle', { from: fromVersion, to: toVersion })}
          </DialogTitle>
        </DialogHeader>

        {loading ? (
          <div className="flex items-center justify-center p-8">
            <p className="text-sm text-muted-foreground">{t('diagramVersionComparison.loading')}</p>
          </div>
        ) : comparison ? (
          <Tabs defaultValue="summary" className="w-full">
            <TabsList className="grid w-full grid-cols-5">
              <TabsTrigger value="summary">{t('diagramVersionComparison.tabs.summary')}</TabsTrigger>
              <TabsTrigger value="visual">{t('diagramVersionComparison.tabs.visual')}</TabsTrigger>
              <TabsTrigger value="structure">{t('diagramVersionComparison.tabs.structure')}</TabsTrigger>
              <TabsTrigger value="threats">
                {t('diagramVersionComparison.tabs.threats')}
                {(comparison.threats_added.length + comparison.threats_removed.length + comparison.threats_modified.length) > 0 && (
                  <span className="ml-1 text-[10px] rounded-full px-1.5 py-0.5 font-bold" style={{ backgroundColor: 'color-mix(in srgb, var(--element-threat) 15%, transparent)', color: 'var(--element-threat)' }}>
                    {comparison.threats_added.length + comparison.threats_removed.length + comparison.threats_modified.length}
                  </span>
                )}
              </TabsTrigger>
              <TabsTrigger value="mitigations">
                {t('diagramVersionComparison.tabs.mitigations')}
                {(comparison.mitigations_added.length + comparison.mitigations_removed.length + comparison.mitigations_modified.length) > 0 && (
                  <span className="ml-1 text-[10px] rounded-full px-1.5 py-0.5 font-bold" style={{ backgroundColor: 'color-mix(in srgb, var(--element-mitigation) 15%, transparent)', color: 'var(--element-mitigation)' }}>
                    {comparison.mitigations_added.length + comparison.mitigations_removed.length + comparison.mitigations_modified.length}
                  </span>
                )}
              </TabsTrigger>
            </TabsList>

            <TabsContent value="visual">
              <DiagramDiffCanvas
                diagramId={diagramId}
                fromVersion={fromVersion}
                toVersion={toVersion}
                comparison={comparison}
              />
            </TabsContent>

            <TabsContent value="summary">
              <ScrollArea className="h-[400px] pr-4">
                <div className="space-y-4">
                  <div className="grid grid-cols-2 gap-4">
                    <div className="border rounded-lg p-4">
                      <h4 className="font-medium mb-2">{t('diagramVersionComparison.summary.versionHeading', { version: fromVersion })}</h4>
                      <div className="space-y-1 text-sm">
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">{t('diagramVersionComparison.summary.nodesLabel')}</span>
                          <span>{comparison.nodes_removed.length + comparison.nodes_modified.length + (comparison.nodes_added.length === 0 ? 0 : -comparison.nodes_added.length)}</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">{t('diagramVersionComparison.summary.edgesLabel')}</span>
                          <span>{comparison.edges_removed.length + comparison.edges_modified.length + (comparison.edges_added.length === 0 ? 0 : -comparison.edges_added.length)}</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">{t('diagramVersionComparison.summary.riskScoreLabel')}</span>
                          <span>{comparison.from_total_risk_score}</span>
                        </div>
                      </div>
                    </div>

                    <div className="border rounded-lg p-4">
                      <h4 className="font-medium mb-2">{t('diagramVersionComparison.summary.versionHeading', { version: toVersion })}</h4>
                      <div className="space-y-1 text-sm">
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">{t('diagramVersionComparison.summary.nodesLabel')}</span>
                          <span>{comparison.nodes_added.length + comparison.nodes_modified.length + (comparison.nodes_removed.length === 0 ? 0 : -comparison.nodes_removed.length)}</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">{t('diagramVersionComparison.summary.edgesLabel')}</span>
                          <span>{comparison.edges_added.length + comparison.edges_modified.length + (comparison.edges_removed.length === 0 ? 0 : -comparison.edges_removed.length)}</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">{t('diagramVersionComparison.summary.riskScoreLabel')}</span>
                          <span>{comparison.to_total_risk_score}</span>
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="border rounded-lg p-4 bg-accent/50">
                    <h4 className="font-medium mb-2 flex items-center gap-2">
                      <AlertTriangle className="h-4 w-4" />
                      {t('diagramVersionComparison.summary.riskScoreChangeTitle')}
                    </h4>
                    <div className="flex items-center justify-between">
                      <span className="text-sm text-muted-foreground">
                        {t('diagramVersionComparison.summary.totalRiskScoreDelta')}
                      </span>
                      {renderRiskTrend(comparison.total_risk_score_delta)}
                    </div>
                  </div>

                  <div className="space-y-2">
                    <h4 className="font-medium">{t('diagramVersionComparison.summary.changesOverview')}</h4>
                    <div className="grid grid-cols-2 gap-2 text-sm">
                      <div className="flex items-center gap-2">
                        <Plus className="h-3 w-3" style={{ color: 'var(--risk-low)' }} />
                        <span>{t('diagramVersionComparison.summary.nodesAdded', { count: comparison.nodes_added.length })}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <Plus className="h-3 w-3" style={{ color: 'var(--risk-low)' }} />
                        <span>{t('diagramVersionComparison.summary.edgesAdded', { count: comparison.edges_added.length })}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <Minus className="h-3 w-3" style={{ color: 'var(--risk-critical)' }} />
                        <span>{t('diagramVersionComparison.summary.nodesRemoved', { count: comparison.nodes_removed.length })}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <Minus className="h-3 w-3" style={{ color: 'var(--risk-critical)' }} />
                        <span>{t('diagramVersionComparison.summary.edgesRemoved', { count: comparison.edges_removed.length })}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <Edit className="h-3 w-3" style={{ color: 'var(--risk-medium)' }} />
                        <span>{t('diagramVersionComparison.summary.nodesModified', { count: comparison.nodes_modified.length })}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <Edit className="h-3 w-3" style={{ color: 'var(--risk-medium)' }} />
                        <span>{t('diagramVersionComparison.summary.edgesModified', { count: comparison.edges_modified.length })}</span>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-sm pt-1 border-t border-border/40">
                      <div className="flex items-center gap-2">
                        <AlertTriangle className="h-3 w-3" style={{ color: 'var(--element-threat)' }} />
                        <span>{t('diagramVersionComparison.summary.threatsAdded', { count: comparison.threats_added.length })}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <Shield className="h-3 w-3" style={{ color: 'var(--element-mitigation)' }} />
                        <span>{t('diagramVersionComparison.summary.mitigationsAdded', { count: comparison.mitigations_added.length })}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <Minus className="h-3 w-3" style={{ color: 'var(--risk-critical)' }} />
                        <span>{t('diagramVersionComparison.summary.threatsRemoved', { count: comparison.threats_removed.length })}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <Minus className="h-3 w-3" style={{ color: 'var(--risk-critical)' }} />
                        <span>{t('diagramVersionComparison.summary.mitigationsRemoved', { count: comparison.mitigations_removed.length })}</span>
                      </div>
                    </div>
                  </div>
                </div>
              </ScrollArea>
            </TabsContent>

            <TabsContent value="structure">
              <ScrollArea className="h-[400px] pr-4">
                <div className="space-y-6">
                  {/* Nodes */}
                  <div>
                    <h4 className="font-medium mb-3">{t('diagramVersionComparison.structure.nodesHeading')}</h4>
                    <div className="space-y-2">
                      {comparison.nodes_added.map((change, idx) => (
                        <div key={`added-${idx}`} className="border rounded-lg p-3" style={{ borderColor: 'color-mix(in srgb, var(--matcha-600) 35%, transparent)', backgroundColor: 'var(--risk-low-muted)' }}>
                          <div className="flex items-center gap-2 mb-1">
                            {renderChangeIcon(change.change_type)}
                            <span className="font-medium text-sm">{getElementDisplayName(change.after, change.element_id)}</span>
                            {renderChangeBadge(change.change_type)}
                          </div>
                          <p className="text-xs text-muted-foreground">
                            {t('diagramVersionComparison.structure.typeLabel', { type: change.after?.type || t('diagramVersionComparison.structure.unknownType') })}
                          </p>
                        </div>
                      ))}

                      {comparison.nodes_removed.map((change, idx) => (
                        <div key={`removed-${idx}`} className="border rounded-lg p-3" style={{ borderColor: 'color-mix(in srgb, var(--pomegranate-600) 40%, transparent)', backgroundColor: 'var(--risk-critical-muted)' }}>
                          <div className="flex items-center gap-2 mb-1">
                            {renderChangeIcon(change.change_type)}
                            <span className="font-medium text-sm">{getElementDisplayName(change.before, change.element_id)}</span>
                            {renderChangeBadge(change.change_type)}
                          </div>
                          <p className="text-xs text-muted-foreground">
                            {t('diagramVersionComparison.structure.typeLabel', { type: change.before?.type || t('diagramVersionComparison.structure.unknownType') })}
                          </p>
                        </div>
                      ))}

                      {comparison.nodes_modified.map((change, idx) => (
                        <div key={`modified-${idx}`} className="border rounded-lg p-3" style={{ borderColor: 'color-mix(in srgb, var(--lemon-500) 40%, transparent)', backgroundColor: 'var(--risk-medium-muted)' }}>
                          <div className="flex items-center gap-2 mb-1">
                            {renderChangeIcon(change.change_type)}
                            <span className="font-medium text-sm">{getElementDisplayName(change.after || change.before, change.element_id)}</span>
                            {renderChangeBadge(change.change_type)}
                          </div>
                          <p className="text-xs text-muted-foreground">{t('diagramVersionComparison.structure.modifiedProperties')}</p>
                        </div>
                      ))}

                      {comparison.nodes_added.length === 0 &&
                        comparison.nodes_removed.length === 0 &&
                        comparison.nodes_modified.length === 0 && (
                          <p className="text-sm text-muted-foreground text-center py-4">
                            {t('diagramVersionComparison.structure.noNodeChanges')}
                          </p>
                        )}
                    </div>
                  </div>

                  {/* Edges */}
                  <div>
                    <h4 className="font-medium mb-3">{t('diagramVersionComparison.structure.edgesHeading')}</h4>
                    <div className="space-y-2">
                      {comparison.edges_added.map((change, idx) => (
                        <div key={`added-${idx}`} className="border rounded-lg p-3" style={{ borderColor: 'color-mix(in srgb, var(--matcha-600) 35%, transparent)', backgroundColor: 'var(--risk-low-muted)' }}>
                          <div className="flex items-center gap-2 mb-1">
                            {renderChangeIcon(change.change_type)}
                            <span className="font-medium text-sm">{getElementDisplayName(change.after, change.element_id)}</span>
                            {renderChangeBadge(change.change_type)}
                          </div>
                        </div>
                      ))}

                      {comparison.edges_removed.map((change, idx) => (
                        <div key={`removed-${idx}`} className="border rounded-lg p-3" style={{ borderColor: 'color-mix(in srgb, var(--pomegranate-600) 40%, transparent)', backgroundColor: 'var(--risk-critical-muted)' }}>
                          <div className="flex items-center gap-2 mb-1">
                            {renderChangeIcon(change.change_type)}
                            <span className="font-medium text-sm">{getElementDisplayName(change.before, change.element_id)}</span>
                            {renderChangeBadge(change.change_type)}
                          </div>
                        </div>
                      ))}

                      {comparison.edges_modified.map((change, idx) => (
                        <div key={`modified-${idx}`} className="border rounded-lg p-3" style={{ borderColor: 'color-mix(in srgb, var(--lemon-500) 40%, transparent)', backgroundColor: 'var(--risk-medium-muted)' }}>
                          <div className="flex items-center gap-2 mb-1">
                            {renderChangeIcon(change.change_type)}
                            <span className="font-medium text-sm">{getElementDisplayName(change.after || change.before, change.element_id)}</span>
                            {renderChangeBadge(change.change_type)}
                          </div>
                        </div>
                      ))}

                      {comparison.edges_added.length === 0 &&
                        comparison.edges_removed.length === 0 &&
                        comparison.edges_modified.length === 0 && (
                          <p className="text-sm text-muted-foreground text-center py-4">
                            {t('diagramVersionComparison.structure.noEdgeChanges')}
                          </p>
                        )}
                    </div>
                  </div>
                </div>
              </ScrollArea>
            </TabsContent>

            <TabsContent value="threats">
              <ScrollArea className="h-[400px] pr-4">
                <div className="space-y-4">
                  {comparison.threats_added.map((change, idx) => (
                    <div key={`added-${idx}`} className="border rounded-lg p-3" style={{ borderColor: 'color-mix(in srgb, var(--matcha-600) 35%, transparent)', backgroundColor: 'var(--risk-low-muted)' }}>
                      <div className="flex items-center justify-between mb-2">
                        <div className="flex items-center gap-2">
                          {renderChangeIcon(change.change_type)}
                          <span className="font-medium text-sm">{getThreatDisplayName(change)}</span>
                          {renderChangeBadge(change.change_type)}
                        </div>
                        {change.risk_score_delta !== undefined && renderRiskTrend(change.risk_score_delta)}
                      </div>
                      <p className="text-xs text-muted-foreground">{t('diagramVersionComparison.element', { element: getThreatElementLabel(change) })}</p>
                      {change.after && (
                        <div className="mt-2 text-xs">
                          <div>{t('diagramVersionComparison.threats.riskScoreValue', { score: change.after.risk_score || t('diagramVersionComparison.notAvailable') })}</div>
                          <div>{t('diagramVersionComparison.threats.severityValue', { severity: change.after.severity || t('diagramVersionComparison.notAvailable') })}</div>
                        </div>
                      )}
                    </div>
                  ))}

                  {comparison.threats_removed.map((change, idx) => (
                    <div key={`removed-${idx}`} className="border rounded-lg p-3" style={{ borderColor: 'color-mix(in srgb, var(--pomegranate-600) 40%, transparent)', backgroundColor: 'var(--risk-critical-muted)' }}>
                      <div className="flex items-center justify-between mb-2">
                        <div className="flex items-center gap-2">
                          {renderChangeIcon(change.change_type)}
                          <span className="font-medium text-sm">{getThreatDisplayName(change)}</span>
                          {renderChangeBadge(change.change_type)}
                        </div>
                        {change.risk_score_delta !== undefined && renderRiskTrend(change.risk_score_delta)}
                      </div>
                      <p className="text-xs text-muted-foreground">{t('diagramVersionComparison.element', { element: getThreatElementLabel(change) })}</p>
                      {change.before && (
                        <div className="mt-2 text-xs">
                          <div>{t('diagramVersionComparison.threats.riskScoreValue', { score: change.before.risk_score || t('diagramVersionComparison.notAvailable') })}</div>
                          <div>{t('diagramVersionComparison.threats.severityValue', { severity: change.before.severity || t('diagramVersionComparison.notAvailable') })}</div>
                        </div>
                      )}
                    </div>
                  ))}

                  {comparison.threats_modified.map((change, idx) => (
                    <div key={`modified-${idx}`} className="border rounded-lg p-3" style={{ borderColor: 'color-mix(in srgb, var(--lemon-500) 40%, transparent)', backgroundColor: 'var(--risk-medium-muted)' }}>
                      <div className="flex items-center justify-between mb-2">
                        <div className="flex items-center gap-2">
                          {renderChangeIcon(change.change_type)}
                          <span className="font-medium text-sm">{getThreatDisplayName(change)}</span>
                          {renderChangeBadge(change.change_type)}
                        </div>
                        {change.risk_score_delta !== undefined && renderRiskTrend(change.risk_score_delta)}
                      </div>
                      <p className="text-xs text-muted-foreground mb-2">{t('diagramVersionComparison.element', { element: getThreatElementLabel(change) })}</p>
                      <div className="grid grid-cols-2 gap-4 text-xs">
                        <div>
                          <div className="font-medium mb-1">{t('diagramVersionComparison.before')}</div>
                          {change.before && (
                            <>
                              <div>{t('diagramVersionComparison.threats.riskValue', { score: change.before.risk_score || t('diagramVersionComparison.notAvailable') })}</div>
                              <div>{t('diagramVersionComparison.threats.severityValue', { severity: change.before.severity || t('diagramVersionComparison.notAvailable') })}</div>
                            </>
                          )}
                        </div>
                        <div>
                          <div className="font-medium mb-1">{t('diagramVersionComparison.after')}</div>
                          {change.after && (
                            <>
                              <div>{t('diagramVersionComparison.threats.riskValue', { score: change.after.risk_score || t('diagramVersionComparison.notAvailable') })}</div>
                              <div>{t('diagramVersionComparison.threats.severityValue', { severity: change.after.severity || t('diagramVersionComparison.notAvailable') })}</div>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}

                  {comparison.threats_added.length === 0 &&
                    comparison.threats_removed.length === 0 &&
                    comparison.threats_modified.length === 0 && (
                      <p className="text-sm text-muted-foreground text-center py-4">
                        {t('diagramVersionComparison.threats.noChanges')}
                      </p>
                    )}
                </div>
              </ScrollArea>
            </TabsContent>

            <TabsContent value="mitigations">
              <ScrollArea className="h-[400px] pr-4">
                <div className="space-y-4">
                  {comparison.mitigations_added.map((change, idx) => (
                    <div key={`mit-added-${idx}`} className="border rounded-lg p-3" style={{ borderColor: 'color-mix(in srgb, var(--element-mitigation) 35%, transparent)', backgroundColor: 'color-mix(in srgb, var(--element-mitigation) 4%, transparent)' }}>
                      <div className="flex items-center gap-2 mb-1">
                        <Shield className="h-3.5 w-3.5" style={{ color: 'var(--element-mitigation)' }} />
                        {renderChangeIcon(change.change_type)}
                        <span className="font-medium text-sm">
                          {change.after?.mitigation_name || t('diagramVersionComparison.mitigations.fallbackName', { id: change.mitigation_id })}
                        </span>
                        {renderChangeBadge(change.change_type)}
                      </div>
                      <p className="text-xs text-muted-foreground">{t('diagramVersionComparison.element', { element: change.after?.node_label || change.element_id })}</p>
                      {change.after?.status && (
                        <p className="text-xs mt-1">{t('diagramVersionComparison.statusLabel')} <span className="font-medium capitalize">{change.after.status}</span></p>
                      )}
                    </div>
                  ))}

                  {comparison.mitigations_removed.map((change, idx) => (
                    <div key={`mit-removed-${idx}`} className="border rounded-lg p-3" style={{ borderColor: 'color-mix(in srgb, var(--pomegranate-600) 40%, transparent)', backgroundColor: 'var(--risk-critical-muted)' }}>
                      <div className="flex items-center gap-2 mb-1">
                        <Shield className="h-3.5 w-3.5 text-muted-foreground" />
                        {renderChangeIcon(change.change_type)}
                        <span className="font-medium text-sm">
                          {change.before?.mitigation_name || t('diagramVersionComparison.mitigations.fallbackName', { id: change.mitigation_id })}
                        </span>
                        {renderChangeBadge(change.change_type)}
                      </div>
                      <p className="text-xs text-muted-foreground">{t('diagramVersionComparison.element', { element: change.before?.node_label || change.element_id })}</p>
                    </div>
                  ))}

                  {comparison.mitigations_modified.map((change, idx) => (
                    <div key={`mit-modified-${idx}`} className="border rounded-lg p-3" style={{ borderColor: 'color-mix(in srgb, var(--lemon-500) 40%, transparent)', backgroundColor: 'var(--risk-medium-muted)' }}>
                      <div className="flex items-center gap-2 mb-1">
                        <Shield className="h-3.5 w-3.5" style={{ color: 'var(--risk-medium)' }} />
                        {renderChangeIcon(change.change_type)}
                        <span className="font-medium text-sm">
                          {(change.after || change.before)?.mitigation_name || t('diagramVersionComparison.mitigations.fallbackName', { id: change.mitigation_id })}
                        </span>
                        {renderChangeBadge(change.change_type)}
                      </div>
                      <p className="text-xs text-muted-foreground mb-2">{t('diagramVersionComparison.element', { element: (change.after || change.before)?.node_label || change.element_id })}</p>
                      <div className="grid grid-cols-2 gap-4 text-xs">
                        <div>
                          <div className="font-medium mb-1">{t('diagramVersionComparison.before')}</div>
                          {change.before && <div>{t('diagramVersionComparison.statusLabel')} <span className="capitalize">{change.before.status}</span></div>}
                        </div>
                        <div>
                          <div className="font-medium mb-1">{t('diagramVersionComparison.after')}</div>
                          {change.after && <div>{t('diagramVersionComparison.statusLabel')} <span className="capitalize">{change.after.status}</span></div>}
                        </div>
                      </div>
                    </div>
                  ))}

                  {comparison.mitigations_added.length === 0 &&
                    comparison.mitigations_removed.length === 0 &&
                    comparison.mitigations_modified.length === 0 && (
                      <p className="text-sm text-muted-foreground text-center py-4">
                        {t('diagramVersionComparison.mitigations.noChanges')}
                      </p>
                    )}
                </div>
              </ScrollArea>
            </TabsContent>
          </Tabs>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
