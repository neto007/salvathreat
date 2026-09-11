import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Grid3x3, Package, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { diagramsApi, modelsApi, frameworksApi } from '@/lib/api';
import { DIAGRAM_TEMPLATES } from '@/lib/diagramTemplates';
import DiagramMiniPreview from '@/components/DiagramMiniPreview';

type Step = 'choose' | 'blank' | 'template' | 'model';

interface NewDiagramWizardProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  productId: number | null;
  /** When true, after creating a diagram the wizard offers a Threat Model step. */
  withModelStep?: boolean;
  /** Called when the user picks "Import Draw.io" — the host page owns its import flow. */
  onRequestImport: () => void;
  /** Optional side-effect after a diagram is created (e.g. refresh a list). */
  onCreated?: (diagramId: number) => void;
}

/**
 * The single New Diagram wizard used by both the Products and Diagrams pages.
 * Steps: choose → (blank | template) → [model]. The Model step is only shown
 * when `withModelStep` is set. Navigation to the new diagram is handled here.
 */
export default function NewDiagramWizard({
  open,
  onOpenChange,
  productId,
  withModelStep = false,
  onRequestImport,
  onCreated,
}: NewDiagramWizardProps) {
  const navigate = useNavigate();
  const { t } = useTranslation('diagramEditorTools');

  const [step, setStep] = useState<Step>('choose');
  const [name, setName] = useState('');
  const [selectedTemplate, setSelectedTemplate] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [diagramId, setDiagramId] = useState<number | null>(null);

  const [frameworks, setFrameworks] = useState<{ id: number; name: string }[]>([]);
  const [frameworkId, setFrameworkId] = useState<number | null>(null);
  const [modelName, setModelName] = useState('');
  const [creatingModel, setCreatingModel] = useState(false);

  // Reset whenever the dialog is (re)opened.
  useEffect(() => {
    if (open) {
      setStep('choose');
      setName('');
      setSelectedTemplate(null);
      setCreating(false);
      setDiagramId(null);
      setFrameworkId(null);
      setModelName('');
      if (withModelStep) {
        frameworksApi.list().then(r => {
          setFrameworks(r.data);
          if (r.data.length > 0) {
            setFrameworkId(r.data[0].id);
            setModelName(t('newDiagramWizard.defaultModelName', { framework: r.data[0].name }));
          }
        }).catch(() => {});
      }
    }
  }, [open, withModelStep, t]);

  const finish = (id: number) => {
    onCreated?.(id);
    onOpenChange(false);
    navigate(`/diagrams?product=${productId}&diagram=${id}`);
  };

  const afterDiagramCreated = (id: number) => {
    if (withModelStep) {
      setDiagramId(id);
      setStep('model');
    } else {
      finish(id);
    }
  };

  const createBlank = async () => {
    if (!productId || !name.trim()) return;
    try {
      setCreating(true);
      const res = await diagramsApi.create({ product_id: productId, name: name.trim(), diagram_data: { nodes: [], edges: [] } });
      afterDiagramCreated(res.data.id);
    } catch {
      toast.error(t('newDiagramWizard.toast.blankFailed'));
    } finally {
      setCreating(false);
    }
  };

  const createFromTemplate = async () => {
    const tmpl = DIAGRAM_TEMPLATES.find(tpl => tpl.id === selectedTemplate);
    if (!productId || !tmpl || !name.trim()) return;
    try {
      setCreating(true);
      const res = await diagramsApi.create({
        product_id: productId,
        name: name.trim(),
        diagram_data: { nodes: tmpl.nodes, edges: tmpl.edges },
      });
      afterDiagramCreated(res.data.id);
    } catch {
      toast.error(t('newDiagramWizard.toast.templateFailed'));
    } finally {
      setCreating(false);
    }
  };

  const finishWithModel = async (createModel: boolean) => {
    if (diagramId == null) return;
    if (createModel && frameworkId) {
      try {
        setCreatingModel(true);
        await modelsApi.create({ diagram_id: diagramId, framework_id: frameworkId, name: modelName || t('newDiagramWizard.modelStep.defaultName') });
      } catch {
        toast.error(t('newDiagramWizard.toast.modelFailed'));
      } finally {
        setCreatingModel(false);
      }
    }
    finish(diagramId);
  };

  const selectedTmpl = DIAGRAM_TEMPLATES.find(tpl => tpl.id === selectedTemplate);

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onOpenChange(false); }}>
      <DialogContent className="sm:max-w-lg">
        {step === 'choose' && (
          <>
            <DialogHeader>
              <DialogTitle>{t('newDiagramWizard.choose.title')}</DialogTitle>
              <DialogDescription>{t('newDiagramWizard.choose.description')}</DialogDescription>
            </DialogHeader>

            <div className="grid grid-cols-3 gap-3 py-2">
              <button
                onClick={() => setStep('blank')}
                className="flex flex-col items-center gap-2 rounded-xl border-2 border-border/60 bg-muted/30 p-4 text-left hover:border-primary/50 hover:bg-primary/5 transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
              >
                <div className="flex h-10 w-10 items-center justify-center rounded-full bg-primary/10">
                  <Grid3x3 className="h-5 w-5 text-primary" />
                </div>
                <div>
                  <p className="font-semibold text-xs text-center">{t('newDiagramWizard.choose.blank.title')}</p>
                  <p className="text-[10px] text-muted-foreground text-center mt-0.5">{t('newDiagramWizard.choose.blank.subtitle')}</p>
                </div>
              </button>

              <button
                onClick={() => setStep('template')}
                className="flex flex-col items-center gap-2 rounded-xl border-2 border-primary/30 bg-primary/5 p-4 text-left hover:border-primary/60 hover:bg-primary/10 transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
              >
                <div className="flex h-10 w-10 items-center justify-center rounded-full bg-primary/15">
                  <Package className="h-5 w-5 text-primary" />
                </div>
                <div>
                  <p className="font-semibold text-xs text-center text-primary">{t('newDiagramWizard.choose.template.title')}</p>
                  <p className="text-[10px] text-muted-foreground text-center mt-0.5">{t('newDiagramWizard.choose.template.subtitle')}</p>
                </div>
              </button>

              <button
                onClick={() => { onOpenChange(false); onRequestImport(); }}
                className="flex flex-col items-center gap-2 rounded-xl border-2 border-border/60 bg-muted/30 p-4 text-left hover:border-primary/50 hover:bg-primary/5 transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
              >
                <div className="flex h-10 w-10 items-center justify-center rounded-full bg-primary/10">
                  <Upload className="h-5 w-5 text-primary" />
                </div>
                <div>
                  <p className="font-semibold text-xs text-center">{t('newDiagramWizard.choose.import.title')}</p>
                  <p className="text-[10px] text-muted-foreground text-center mt-0.5">{t('newDiagramWizard.choose.import.subtitle')}</p>
                </div>
              </button>
            </div>

            <DialogFooter>
              <Button variant="outline" onClick={() => onOpenChange(false)}>{t('common:actions.cancel')}</Button>
            </DialogFooter>
          </>
        )}

        {step === 'blank' && (
          <>
            <DialogHeader>
              <DialogTitle>{t('newDiagramWizard.blankStep.title')}</DialogTitle>
              <DialogDescription>{t('newDiagramWizard.blankStep.description')}</DialogDescription>
            </DialogHeader>

            <div className="space-y-2 py-2">
              <Label htmlFor="ndw-blank-name">{t('newDiagramWizard.blankStep.nameLabel')}</Label>
              <Input
                id="ndw-blank-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t('newDiagramWizard.blankStep.namePlaceholder')}
                autoFocus
                onKeyDown={(e) => e.key === 'Enter' && createBlank()}
              />
            </div>

            <DialogFooter className="gap-2">
              <button
                className="text-sm text-muted-foreground hover:text-foreground underline-offset-4 hover:underline mr-auto"
                onClick={() => setStep('choose')}
              >
                {t('newDiagramWizard.back')}
              </button>
              <Button variant="outline" onClick={() => onOpenChange(false)}>{t('common:actions.cancel')}</Button>
              <Button onClick={createBlank} disabled={!name.trim() || creating}>
                {creating ? t('newDiagramWizard.blankStep.creating') : withModelStep ? t('newDiagramWizard.blankStep.next') : t('newDiagramWizard.blankStep.create')}
              </Button>
            </DialogFooter>
          </>
        )}

        {step === 'template' && (
          <>
            <DialogHeader>
              <DialogTitle>{t('newDiagramWizard.templateStep.title')}</DialogTitle>
              <DialogDescription>{t('newDiagramWizard.templateStep.description')}</DialogDescription>
            </DialogHeader>

            <div className="grid grid-cols-2 gap-2 py-2">
              {DIAGRAM_TEMPLATES.map(tpl => (
                <button
                  key={tpl.id}
                  onClick={() => { setSelectedTemplate(tpl.id); if (!name.trim()) setName(t('newDiagramWizard.defaultTemplateName', { template: tpl.name })); }}
                  className={`flex items-start gap-3 rounded-xl border-2 p-3 text-left transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${
                    selectedTemplate === tpl.id
                      ? 'border-primary bg-primary/8'
                      : 'border-border/60 bg-muted/30 hover:border-primary/40 hover:bg-muted/50'
                  }`}
                >
                  <span className="text-xl shrink-0">{tpl.icon}</span>
                  <div className="min-w-0">
                    <p className="font-semibold text-xs">{tpl.name}</p>
                    <p className="text-[10px] text-muted-foreground mt-0.5 leading-snug">{tpl.description}</p>
                  </div>
                </button>
              ))}
            </div>

            {selectedTmpl && (
              <div className="space-y-3">
                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground">{t('newDiagramWizard.templateStep.previewLabel')}</Label>
                  <DiagramMiniPreview
                    className="h-44 w-full rounded-lg border bg-muted/20 overflow-hidden"
                    nodes={selectedTmpl.nodes as any}
                    edges={selectedTmpl.edges as any}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ndw-template-name" className="text-xs">{t('newDiagramWizard.templateStep.nameLabel')}</Label>
                  <Input
                    id="ndw-template-name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={t('newDiagramWizard.defaultTemplateName', { template: selectedTmpl.name })}
                    autoFocus
                    onKeyDown={(e) => e.key === 'Enter' && createFromTemplate()}
                  />
                </div>
              </div>
            )}

            <DialogFooter className="gap-2">
              <button
                className="text-sm text-muted-foreground hover:text-foreground underline-offset-4 hover:underline mr-auto"
                onClick={() => setStep('choose')}
              >
                {t('newDiagramWizard.back')}
              </button>
              <Button variant="outline" onClick={() => onOpenChange(false)}>{t('common:actions.cancel')}</Button>
              <Button onClick={createFromTemplate} disabled={!selectedTemplate || !name.trim() || creating}>
                {creating ? t('newDiagramWizard.templateStep.creating') : withModelStep ? t('newDiagramWizard.templateStep.next') : t('newDiagramWizard.templateStep.create')}
              </Button>
            </DialogFooter>
          </>
        )}

        {step === 'model' && (
          <>
            <DialogHeader>
              <DialogTitle>{t('newDiagramWizard.modelStep.title')}</DialogTitle>
              <DialogDescription>
                {t('newDiagramWizard.modelStep.description')}
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4 py-2">
              <div className="space-y-2">
                <Label>{t('newDiagramWizard.modelStep.frameworkLabel')}</Label>
                <Select
                  value={frameworkId ? frameworkId.toString() : undefined}
                  onValueChange={v => {
                    const id = Number(v);
                    setFrameworkId(id);
                    const fw = frameworks.find(f => f.id === id);
                    if (fw) setModelName(t('newDiagramWizard.defaultModelName', { framework: fw.name }));
                  }}
                >
                  <SelectTrigger><SelectValue placeholder={t('newDiagramWizard.modelStep.frameworkPlaceholder')} /></SelectTrigger>
                  <SelectContent>
                    {frameworks.map(fw => (
                      <SelectItem key={fw.id} value={fw.id.toString()}>{fw.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>{t('newDiagramWizard.modelStep.modelNameLabel')}</Label>
                <Input value={modelName} onChange={e => setModelName(e.target.value)} placeholder={t('newDiagramWizard.modelStep.modelNamePlaceholder')} />
              </div>
            </div>

            <DialogFooter className="gap-2">
              <Button variant="ghost" className="mr-auto text-muted-foreground" onClick={() => finishWithModel(false)}>
                {t('newDiagramWizard.modelStep.skip')}
              </Button>
              <Button variant="outline" onClick={() => onOpenChange(false)}>{t('common:actions.cancel')}</Button>
              <Button onClick={() => finishWithModel(true)} disabled={!frameworkId || !modelName.trim() || creatingModel}>
                {creatingModel ? t('newDiagramWizard.modelStep.creating') : t('newDiagramWizard.modelStep.createAndOpen')}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
