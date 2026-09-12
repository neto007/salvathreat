import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { modelsApi, frameworksApi } from '@/lib/api';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Field, FieldLabel } from '@/components/ui/field';
import { Textarea } from '@/components/ui/textarea';
import { Layers, BarChart3, ShieldCheck, Pencil } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { toast } from 'sonner';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

interface Model {
  id: number;
  diagram_id: number;
  framework_id: number;
  name: string;
  description: string | null;
  status: 'in_progress' | 'completed' | 'archived';
  framework_name: string;
  threat_count: number;
  mitigation_count: number;
  created_at: string;
}

interface Framework {
  id: number;
  name: string;
  description: string;
}

interface ModelSelectorProps {
  diagramId: number;
  selectedModelId: number | null;
  onModelChange: (modelId: number | null, model: Model | null) => void;
  externalCreateOpen?: boolean;
  onExternalCreateClose?: () => void;
  externalEditOpen?: boolean;
  onExternalEditClose?: () => void;
  externalDeleteOpen?: boolean;
  onExternalDeleteClose?: () => void;
}

export default function ModelSelector({
  diagramId,
  selectedModelId,
  onModelChange,
  externalCreateOpen,
  onExternalCreateClose,
  externalEditOpen,
  onExternalEditClose,
  externalDeleteOpen,
  onExternalDeleteClose
}: ModelSelectorProps) {
  const { t } = useTranslation(['aiChat', 'common']);
  const [models, setModels] = useState<Model[]>([]);
  const [frameworks, setFrameworks] = useState<Framework[]>([]);
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);

  // Sync with external triggers
  useEffect(() => {
    if (externalCreateOpen) {
      setCreateDialogOpen(true);
    }
  }, [externalCreateOpen]);

  useEffect(() => {
    if (externalEditOpen && selectedModel) {
      handleEditModel(selectedModel);
    }
  }, [externalEditOpen]);

  useEffect(() => {
    if (externalDeleteOpen && selectedModel) {
      setModelToDelete(selectedModel);
      setDeleteDialogOpen(true);
    }
  }, [externalDeleteOpen]);

  // Sync back to parent
  useEffect(() => {
    if (!createDialogOpen && onExternalCreateClose) {
      onExternalCreateClose();
    }
  }, [createDialogOpen, onExternalCreateClose]);

  useEffect(() => {
    if (!editDialogOpen && onExternalEditClose) {
      onExternalEditClose();
    }
  }, [editDialogOpen, onExternalEditClose]);

  useEffect(() => {
    if (!deleteDialogOpen && onExternalDeleteClose) {
      onExternalDeleteClose();
    }
  }, [deleteDialogOpen, onExternalDeleteClose]);

  // Create model form state
  const [frameworkId, setFrameworkId] = useState<string>('');
  const [modelName, setModelName] = useState('');
  const [modelDescription, setModelDescription] = useState('');
  const [creating, setCreating] = useState(false);

  // Edit model state
  const [editingModel, setEditingModel] = useState<Model | null>(null);
  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editStatus, setEditStatus] = useState<'in_progress' | 'completed' | 'archived'>('in_progress');
  const [updating, setUpdating] = useState(false);

  // Delete model state
  const [modelToDelete, setModelToDelete] = useState<Model | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    loadData();
  }, [diagramId]);

  const loadData = async () => {
    try {
      const [modelsRes, frameworksRes] = await Promise.all([
        modelsApi.listByDiagram(diagramId),
        frameworksApi.list()
      ]);
      setModels(modelsRes.data);
      setFrameworks(frameworksRes.data);

      // Auto-select first model if none selected
      if (!selectedModelId && modelsRes.data.length > 0) {
        onModelChange(modelsRes.data[0].id, modelsRes.data[0]);
      }
    } catch (error) {
      console.error('Error loading models:', error);
      toast.error(t('modelSelector.toast.loadFailed'));
    }
  };

  const handleCreateModel = async () => {
    if (!frameworkId || !modelName) return;

    try {
      setCreating(true);
      const response = await modelsApi.create({
        diagram_id: diagramId,
        framework_id: parseInt(frameworkId),
        name: modelName,
        description: modelDescription || undefined,
      });

      // Add new model to list and select it
      const newModel = response.data;
      setModels([...models, newModel]);
      onModelChange(newModel.id, newModel);

      // Reset form
      setFrameworkId('');
      setModelName('');
      setModelDescription('');
      setCreateDialogOpen(false);
      toast.success(t('modelSelector.toast.createSuccess'));
    } catch (error) {
      console.error('Error creating model:', error);
      toast.error(t('modelSelector.toast.createFailed'));
    } finally {
      setCreating(false);
    }
  };

  const handleModelSelect = (value: string) => {
    const modelId = value === 'all' ? null : parseInt(value);
    const model = modelId ? models.find(m => m.id === modelId) || null : null;
    onModelChange(modelId, model);
  };

  const handleEditModel = (model: Model) => {
    setEditingModel(model);
    setEditName(model.name);
    setEditDescription(model.description || '');
    setEditStatus(model.status);
    setEditDialogOpen(true);
  };

  const handleUpdateModel = async () => {
    if (!editingModel || !editName) return;

    try {
      setUpdating(true);
      const response = await modelsApi.update(editingModel.id, {
        name: editName,
        description: editDescription || undefined,
        status: editStatus,
      });

      // Update models list
      const updatedModels = models.map(m =>
        m.id === editingModel.id
          ? { ...m, ...response.data }
          : m
      );
      setModels(updatedModels);

      // Update selected model if it's the one being edited
      if (selectedModelId === editingModel.id) {
        const updatedModel = updatedModels.find(m => m.id === editingModel.id);
        if (updatedModel) {
          onModelChange(updatedModel.id, updatedModel);
        }
      }

      setEditDialogOpen(false);
      setEditingModel(null);
      toast.success(t('modelSelector.toast.updateSuccess'));
    } catch (error) {
      console.error('Error updating model:', error);
      toast.error(t('modelSelector.toast.updateFailed'));
    } finally {
      setUpdating(false);
    }
  };

  const handleDeleteModel = async () => {
    if (!modelToDelete) return;

    try {
      setDeleting(true);
      await modelsApi.delete(modelToDelete.id);

      // Remove from models list
      const updatedModels = models.filter(m => m.id !== modelToDelete.id);
      setModels(updatedModels);

      // If deleted model was selected, select first model or null
      if (selectedModelId === modelToDelete.id) {
        if (updatedModels.length > 0) {
          onModelChange(updatedModels[0].id, updatedModels[0]);
        } else {
          onModelChange(null, null);
        }
      }

      setDeleteDialogOpen(false);
      setModelToDelete(null);
      toast.success(t('modelSelector.toast.deleteSuccess'));
    } catch (error) {
      console.error('Error deleting model:', error);
      toast.error(t('modelSelector.toast.deleteFailed'));
    } finally {
      setDeleting(false);
    }
  };

  // Auto-fill model name when framework changes
  useEffect(() => {
    if (frameworkId) {
      const framework = frameworks.find(f => f.id === parseInt(frameworkId));
      if (framework) {
        setModelName(`${framework.name} Analysis`);
      }
    }
  }, [frameworkId, frameworks]);

  const selectedModel = models.find(m => m.id === selectedModelId);

  return (
    <div className="flex items-center gap-1.5 w-full justify-start align-center">
      <Select value={selectedModelId?.toString() || 'all'} onValueChange={handleModelSelect}>
        <SelectTrigger className="w-fit py-5 flex items-center gap-1.5 h-10! bg-background border-muted shadow-sm px-2 rounded-lg overflow-hidden shrink-0">
          <div className="flex items-center gap-2">
            <Layers className="h-4 w-4 text-primary" />
            <SelectValue placeholder={t('modelSelector.placeholder')} />
          </div>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all" className="font-semibold h-10 px-2 py-2 border-b rounded-none">
            <div className="flex items-center gap-2">
              <span className="text-primary font-bold">{t('modelSelector.allAnalyses')}</span>
              <Badge variant="secondary" className="text-[10px] ml-auto">{models.reduce((sum, m) => sum + m.threat_count, 0)}</Badge>
            </div>
          </SelectItem>
          {models.map((model) => (
            <SelectItem key={model.id} value={model.id.toString()} className="h-10 px-2 py-2 rounded-none">
              <div className="flex items-center gap-2">
                <span>{model.name}</span>
                <Badge variant="outline" className="text-[10px] opacity-70">
                  {model.threat_count}
                </Badge>
              </div>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {
        selectedModel && (
          <div className="flex w-fit items-center gap-1.5 h-10 bg-background border shadow-sm px-2 rounded-lg overflow-hidden shrink-0">
            <div className="flex items-center gap-1.5 group cursor-help pr-2 border-r h-full overflow-hidden">
              <Badge variant="secondary" className="h-6 px-1.5 text-[10px] font-black uppercase tracking-tighter shrink-0 bg-primary/10 text-primary border-primary/20">
                {selectedModel.framework_name}
              </Badge>
            </div>

            <div className="flex items-center gap-1.5 px-2 border-r h-full shrink-0">
              <Badge
                variant={
                  selectedModel.status === 'completed' ? 'default' :
                    selectedModel.status === 'archived' ? 'secondary' :
                      'outline'
                }
                className="h-6 px-1.5 text-[10px] font-bold shrink-0 shadow-sm"
              >
                {t(`modelSelector.status.${selectedModel.status}`)}
              </Badge>
            </div>

            <TooltipProvider>
              <div className="flex items-center gap-3 h-full font-mono">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <div className="flex items-center gap-1 hover:bg-muted/50 px-1.5 py-1 rounded transition-colors cursor-default">
                      <BarChart3 className="h-4 w-4 text-primary" />
                      <span className="text-[14px] font-black tabular-nums">{selectedModel.threat_count}</span>
                      <span className="text-[9px] font-bold text-muted-foreground uppercase opacity-60">{t('modelSelector.stats.threats')}</span>
                    </div>
                  </TooltipTrigger>
                  <TooltipContent>{t('modelSelector.tooltip.threats')}</TooltipContent>
                </Tooltip>

                <Tooltip>
                  <TooltipTrigger asChild>
                    <div className="flex items-center gap-1 hover:bg-muted/50 px-1.5 py-1 rounded transition-colors cursor-default">
                      <ShieldCheck className="h-4 w-4" style={{ color: 'var(--element-mitigation)' }} />
                      <span className="text-[14px] font-black tabular-nums">{selectedModel.mitigation_count}</span>
                      <span className="text-[9px] font-bold text-muted-foreground uppercase opacity-60">{t('modelSelector.stats.mitigations')}</span>
                    </div>
                  </TooltipTrigger>
                  <TooltipContent>{t('modelSelector.tooltip.mitigations')}</TooltipContent>
                </Tooltip>
              </div>
            </TooltipProvider>
          </div>
        )
      }

      <Dialog open={createDialogOpen} onOpenChange={setCreateDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('modelSelector.createDialog.title')}</DialogTitle>
            <DialogDescription>
              {t('modelSelector.createDialog.description')}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-4">
            <Field>
              <FieldLabel htmlFor="framework">{t('modelSelector.createDialog.frameworkLabel')}</FieldLabel>
              <Select value={frameworkId} onValueChange={setFrameworkId}>
                <SelectTrigger id="framework">
                  <SelectValue placeholder={t('modelSelector.createDialog.frameworkPlaceholder')} />
                </SelectTrigger>
                <SelectContent>
                  {frameworks.map((framework) => (
                    <SelectItem key={framework.id} value={framework.id.toString()}>
                      {framework.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>

            <Field>
              <FieldLabel htmlFor="name">{t('modelSelector.createDialog.nameLabel')}</FieldLabel>
              <Input
                id="name"
                value={modelName}
                onChange={(e) => setModelName(e.target.value)}
                placeholder={t('modelSelector.createDialog.namePlaceholder')}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="description">{t('modelSelector.createDialog.descriptionLabel')}</FieldLabel>
              <Textarea
                id="description"
                value={modelDescription}
                onChange={(e) => setModelDescription(e.target.value)}
                placeholder={t('modelSelector.createDialog.descriptionPlaceholder')}
                rows={3}
              />
            </Field>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateDialogOpen(false)}>
              {t('common:actions.cancel')}
            </Button>
            <Button onClick={handleCreateModel} disabled={!frameworkId || !modelName || creating}>
              {creating ? t('modelSelector.createDialog.creating') : t('modelSelector.createDialog.create')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit Model Dialog */}
      <Dialog open={editDialogOpen} onOpenChange={setEditDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('modelSelector.editDialog.title')}</DialogTitle>
            <DialogDescription>
              {t('modelSelector.editDialog.description')}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-4">
            <Field>
              <FieldLabel htmlFor="edit-framework">{t('modelSelector.editDialog.frameworkLabel')}</FieldLabel>
              <Input
                id="edit-framework"
                value={editingModel?.framework_name || ''}
                disabled
                className="bg-muted opacity-80"
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="edit-name">{t('modelSelector.editDialog.nameLabel')}</FieldLabel>
              <Input
                id="edit-name"
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                placeholder={t('modelSelector.editDialog.namePlaceholder')}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="edit-description">{t('modelSelector.editDialog.descriptionLabel')}</FieldLabel>
              <Textarea
                id="edit-description"
                value={editDescription}
                onChange={(e) => setEditDescription(e.target.value)}
                placeholder={t('modelSelector.editDialog.descriptionPlaceholder')}
                rows={3}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="edit-status">{t('modelSelector.editDialog.statusLabel')}</FieldLabel>
              <Select value={editStatus} onValueChange={(value: any) => setEditStatus(value)}>
                <SelectTrigger id="edit-status">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="in_progress">{t('modelSelector.status.in_progress')}</SelectItem>
                  <SelectItem value="completed">{t('modelSelector.status.completed')}</SelectItem>
                  <SelectItem value="archived">{t('modelSelector.status.archived')}</SelectItem>
                </SelectContent>
              </Select>
            </Field>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setEditDialogOpen(false)}>
              {t('common:actions.cancel')}
            </Button>
            <Button onClick={handleUpdateModel} disabled={!editName || updating}>
              {updating ? t('modelSelector.editDialog.updating') : t('modelSelector.editDialog.update')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Model Confirmation */}
      <AlertDialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('modelSelector.deleteDialog.title')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('modelSelector.deleteDialog.description', { name: modelToDelete?.name })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common:actions.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDeleteModel}
              disabled={deleting}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {deleting ? t('modelSelector.deleteDialog.deleting') : t('modelSelector.deleteDialog.confirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div >
  );
}
