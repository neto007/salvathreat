import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { productsApi, diagramsApi, frameworksApi, modelsApi, usersApi, type ProductStatus } from '@/lib/api';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  ArrowRight,
  ArrowLeft,
  Loader2,
  Check,
  Package,
  Globe,
  Lock,
  FileText,
  ChevronDown,
  ChevronUp,
  Grid3x3,
  Upload,
} from 'lucide-react';
import { Field, FieldLabel, FieldDescription, FieldError } from '@/components/ui/field';
import { ImportDrawioButton } from '@/components/ImportDrawioButton';

interface Framework {
  id: number;
  name: string;
  description: string | null;
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess: () => void;
}

export default function CreateProductWizard({ open, onOpenChange, onSuccess }: Props) {
  const { t } = useTranslation(['productDialogs', 'common']);
  const navigate = useNavigate();
  const STEPS = [
    t('createProductWizard.steps.product'),
    t('createProductWizard.steps.diagram'),
    t('createProductWizard.steps.model'),
  ];
  const [step, setStep] = useState(1);
  const [submitting, setSubmitting] = useState(false);
  const [frameworks, setFrameworks] = useState<Framework[]>([]);
  const [loadingFrameworks, setLoadingFrameworks] = useState(false);

  // Step 1
  const [productName, setProductName] = useState('');
  const [productDescription, setProductDescription] = useState('');
  const [isPublic, setIsPublic] = useState(false);
  const [productError, setProductError] = useState('');
  const [showMore, setShowMore] = useState(false);
  const [status, setStatus] = useState<ProductStatus | ''>('');
  const [repositoryUrl, setRepositoryUrl] = useState('');
  const [confluenceUrl, setConfluenceUrl] = useState('');
  const [applicationUrl, setApplicationUrl] = useState('');
  const [businessArea, setBusinessArea] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [ownerUserId, setOwnerUserId] = useState<string>('');
  const [reviewer, setReviewer] = useState('');
  const [contributors, setContributors] = useState('');
  const [userList, setUserList] = useState<{ id: number; email: string; full_name: string | null; username: string }[]>([]);

  useEffect(() => {
    usersApi.list().then(r => setUserList(r.data)).catch(() => toast.error(t('createProductWizard.toasts.loadUsersFailed')));
  }, [t]);

  // Step 2
  const [diagramMode, setDiagramMode] = useState<'choose' | 'blank' | 'import'>('choose');
  const [importDialogOpen, setImportDialogOpen] = useState(false);
  const [createdProductId, setCreatedProductId] = useState<number | null>(null);
  const [diagramName, setDiagramName] = useState(t('createProductWizard.step2.defaultDiagramName'));
  const [diagramError, setDiagramError] = useState('');

  // Step 3
  const [modelMode, setModelMode] = useState<'choose' | 'frameworks'>('choose');
  const [selectedFrameworks, setSelectedFrameworks] = useState<number[]>([]);
  const [frameworkError, setFrameworkError] = useState('');

  // Reset and fetch frameworks when dialog opens
  useEffect(() => {
    if (!open) return;
    setStep(1);
    setProductName('');
    setProductDescription('');
    setIsPublic(false);
    setProductError('');
    setShowMore(false);
    setStatus('');
    setRepositoryUrl('');
    setConfluenceUrl('');
    setApplicationUrl('');
    setBusinessArea('');
    setOwnerName('');
    setOwnerEmail('');
    setDiagramMode('choose');
    setImportDialogOpen(false);
    setCreatedProductId(null);
    setDiagramName(t('createProductWizard.step2.defaultDiagramName'));
    setDiagramError('');
    setModelMode('choose');
    setSelectedFrameworks([]);
    setFrameworkError('');
    setSubmitting(false);

    setLoadingFrameworks(true);
    frameworksApi
      .list()
      .then((res) => setFrameworks(res.data))
      .catch(() => setFrameworks([]))
      .finally(() => setLoadingFrameworks(false));
  }, [open, t]);

  const goNext = () => {
    if (step === 1) {
      if (!productName.trim()) {
        setProductError(t('createProductWizard.errors.productNameRequired'));
        return;
      }
      setProductError('');
      setStep(2);
    } else if (step === 2) {
      if (diagramMode === 'blank') {
        if (!diagramName.trim()) {
          setDiagramError(t('createProductWizard.errors.diagramNameRequired'));
          return;
        }
        setDiagramError('');
      }
      setStep(3);
    }
  };

  const goBack = () => {
    if (step === 3 && modelMode === 'frameworks') {
      setModelMode('choose');
    } else if (step === 2 && diagramMode === 'blank') {
      setDiagramMode('choose');
    } else if (step === 3 && diagramMode === 'import') {
      setDiagramMode('choose');
      setStep(2);
    } else {
      setStep((s) => s - 1);
    }
  };

  const toggleFramework = (id: number) => {
    setFrameworkError('');
    setSelectedFrameworks((prev) =>
      prev.includes(id) ? prev.filter((f) => f !== id) : [...prev, id]
    );
  };

  const createFrameworkModels = async (diagramId: number) => {
    if (selectedFrameworks.length === 0) return;
    await Promise.all(
      selectedFrameworks.map((fwId) => {
        const fw = frameworks.find((f) => f.id === fwId);
        return modelsApi.create({
          diagram_id: diagramId,
          framework_id: fwId,
          name: fw
            ? t('createProductWizard.step3.defaultAnalysisName', { name: fw.name })
            : t('createProductWizard.step3.defaultAnalysisNameFallback'),
        });
      })
    );
  };

  const handleSubmit = async () => {
    setSubmitting(true);
    try {
      const productRes = await productsApi.create({
        name: productName.trim(),
        description: productDescription.trim() || null,
        is_public: isPublic,
        status: status || null,
        repository_url: repositoryUrl.trim() || null,
        confluence_url: confluenceUrl.trim() || null,
        application_url: applicationUrl.trim() || null,
        business_area: businessArea.trim() || null,
        owner_name: ownerName.trim() || null,
        owner_email: ownerEmail.trim() || null,
        reviewer: reviewer.trim() || null,
        contributors: contributors.trim() || null,
      });
      const newProductId: number = productRes.data.id;

      if (diagramMode !== 'import') {
        const diagramRes = await diagramsApi.create({
          product_id: newProductId,
          name: diagramName.trim(),
          diagram_data: { nodes: [], edges: [] },
        });
        const diagramId: number = diagramRes.data.id;
        await createFrameworkModels(diagramId);

        onSuccess();
        onOpenChange(false);
        toast.success(t('createProductWizard.toasts.productCreated'));
        navigate(`/diagrams?product=${newProductId}&diagram=${diagramId}`);
      } else {
        // Import mode: open import dialog; frameworks are applied inside onImportSuccess
        setCreatedProductId(newProductId);
        onSuccess();
        onOpenChange(false);
        toast.success(t('createProductWizard.toasts.productCreatedImport'));
        setImportDialogOpen(true);
      }
    } catch (err) {
      console.error('Wizard submit error:', err);
      toast.error(t('createProductWizard.toasts.createProductFailed'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[500px]">

        {/* ── Step indicator ── */}
        <div className="flex items-center gap-1 mb-1">
          {STEPS.map((label, i) => {
            const num = i + 1;
            const done = step > num;
            const current = step === num;
            return (
              <div key={label} className="flex items-center gap-1">
                <div
                  className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold transition-colors ${
                    done
                      ? 'bg-primary text-primary-foreground'
                      : current
                      ? 'border border-primary bg-primary/10 text-primary'
                      : 'bg-muted text-muted-foreground'
                  }`}
                >
                  {done ? <Check className="h-3 w-3" /> : num}
                </div>
                <span
                  className={`text-xs font-medium transition-colors ${
                    current ? 'text-foreground' : 'text-muted-foreground'
                  }`}
                >
                  {label}
                </span>
                {i < STEPS.length - 1 && (
                  <div
                    className={`mx-1 h-px w-6 transition-colors ${
                      step > num ? 'bg-primary' : 'bg-border'
                    }`}
                  />
                )}
              </div>
            );
          })}
        </div>

        {/* ── Header ── */}
        <DialogHeader>
          <DialogTitle>
            {step === 1 && t('createProductWizard.header.step1Title')}
            {step === 2 && (diagramMode === 'choose' ? t('createProductWizard.header.step2TitleChoose') : t('createProductWizard.header.step2TitleName'))}
            {step === 3 && (modelMode === 'choose' ? t('createProductWizard.header.step3TitleChoose') : t('createProductWizard.header.step3TitleFrameworks'))}
          </DialogTitle>
          <DialogDescription>
            {step === 1 && t('createProductWizard.header.step1Description')}
            {step === 2 && diagramMode === 'choose' && t('createProductWizard.header.step2DescriptionChoose')}
            {step === 2 && diagramMode === 'blank' && t('createProductWizard.header.step2DescriptionName')}
            {step === 3 && modelMode === 'choose' && t('createProductWizard.header.step3DescriptionChoose')}
            {step === 3 && modelMode === 'frameworks' && t('createProductWizard.header.step3DescriptionFrameworks')}
          </DialogDescription>
        </DialogHeader>

        {/* ── Step content ── */}
        <div className="py-2 min-h-[160px] max-h-[60vh] overflow-y-auto">

          {/* Step 1: Product */}
          {step === 1 && (
            <div className="space-y-4">
              <Field>
                <FieldLabel htmlFor="wiz-product-name">
                  <Package className="h-3.5 w-3.5 mr-1.5 text-muted-foreground" />
                  {t('createProductWizard.step1.productNameLabel')}
                  <span className="text-destructive ml-1">*</span>
                </FieldLabel>
                <Input
                  id="wiz-product-name"
                  placeholder={t('createProductWizard.step1.productNamePlaceholder')}
                  value={productName}
                  onChange={(e) => {
                    setProductName(e.target.value);
                    setProductError('');
                  }}
                  onKeyDown={(e) => e.key === 'Enter' && goNext()}
                  autoFocus
                />
                <FieldError>{productError}</FieldError>
              </Field>

              <Field>
                <FieldLabel htmlFor="wiz-product-desc">
                  {t('createProductWizard.step1.descriptionLabel')}
                  <span className="text-muted-foreground font-normal ml-1">{t('createProductWizard.step1.optional')}</span>
                </FieldLabel>
                <Textarea
                  id="wiz-product-desc"
                  placeholder={t('createProductWizard.step1.descriptionPlaceholder')}
                  value={productDescription}
                  onChange={(e) => setProductDescription(e.target.value)}
                  rows={3}
                />
                <FieldDescription>
                  {t('createProductWizard.step1.descriptionHelp')}
                </FieldDescription>
              </Field>

              <Field>
                <FieldLabel>{t('createProductWizard.step1.visibilityLabel')}</FieldLabel>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setIsPublic(false)}
                    className={`flex items-center gap-2 rounded-lg border p-3 text-sm transition-colors ${
                      !isPublic
                        ? 'border-primary bg-primary/5 text-foreground'
                        : 'border-border text-muted-foreground hover:border-muted-foreground/50'
                    }`}
                  >
                    <Lock className="h-4 w-4 shrink-0" />
                    <div className="text-left">
                      <div className="font-medium">{t('createProductWizard.step1.privateTitle')}</div>
                      <div className="text-xs text-muted-foreground">{t('createProductWizard.step1.privateDescription')}</div>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsPublic(true)}
                    className={`flex items-center gap-2 rounded-lg border p-3 text-sm transition-colors ${
                      isPublic
                        ? 'border-primary bg-primary/5 text-foreground'
                        : 'border-border text-muted-foreground hover:border-muted-foreground/50'
                    }`}
                  >
                    <Globe className="h-4 w-4 shrink-0" />
                    <div className="text-left">
                      <div className="font-medium">{t('createProductWizard.step1.publicTitle')}</div>
                      <div className="text-xs text-muted-foreground">{t('createProductWizard.step1.publicDescription')}</div>
                    </div>
                  </button>
                </div>
              </Field>

              <button
                type="button"
                onClick={() => setShowMore((s) => !s)}
                className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors"
              >
                {showMore ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                {showMore ? t('createProductWizard.step1.hideAdditionalDetails') : t('createProductWizard.step1.showAdditionalDetails')}
              </button>

              {showMore && (
                <div className="space-y-3 pt-2 border-t border-border/40">
                  <Field>
                    <FieldLabel htmlFor="wiz-status">{t('createProductWizard.step1.statusLabel')}</FieldLabel>
                    <Select value={status || 'none'} onValueChange={(v) => setStatus(v === 'none' ? '' : (v as ProductStatus))}>
                      <SelectTrigger id="wiz-status">
                        <SelectValue placeholder={t('createProductWizard.step1.statusPlaceholder')} />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">{t('createProductWizard.step1.statusOptions.none')}</SelectItem>
                        <SelectItem value="design">{t('createProductWizard.step1.statusOptions.design')}</SelectItem>
                        <SelectItem value="development">{t('createProductWizard.step1.statusOptions.development')}</SelectItem>
                        <SelectItem value="testing">{t('createProductWizard.step1.statusOptions.testing')}</SelectItem>
                        <SelectItem value="deployment">{t('createProductWizard.step1.statusOptions.deployment')}</SelectItem>
                        <SelectItem value="production">{t('createProductWizard.step1.statusOptions.production')}</SelectItem>
                      </SelectContent>
                    </Select>
                  </Field>

                  <Field>
                    <FieldLabel htmlFor="wiz-business-area">{t('createProductWizard.step1.businessAreaLabel')}</FieldLabel>
                    <Input
                      id="wiz-business-area"
                      placeholder={t('createProductWizard.step1.businessAreaPlaceholder')}
                      value={businessArea}
                      onChange={(e) => setBusinessArea(e.target.value)}
                    />
                  </Field>

                  <Field>
                    <FieldLabel htmlFor="wiz-owner">{t('createProductWizard.step1.ownerLabel')}</FieldLabel>
                    <Select
                      value={ownerUserId}
                      onValueChange={v => {
                        setOwnerUserId(v);
                        const u = userList.find(u => u.id.toString() === v);
                        if (u) {
                          setOwnerName(u.full_name || u.username || u.email);
                          setOwnerEmail(u.email);
                        }
                      }}
                    >
                      <SelectTrigger id="wiz-owner"><SelectValue placeholder={t('createProductWizard.step1.ownerPlaceholder')} /></SelectTrigger>
                      <SelectContent>
                        {userList.map(u => (
                          <SelectItem key={u.id} value={u.id.toString()}>
                            {u.full_name ? `${u.full_name} (${u.email})` : u.email}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FieldDescription>{t('createProductWizard.step1.ownerHelp')}</FieldDescription>
                  </Field>

                  <Field>
                    <FieldLabel htmlFor="wiz-repo-url">{t('createProductWizard.step1.repositoryUrlLabel')}</FieldLabel>
                    <Input
                      id="wiz-repo-url"
                      placeholder={t('createProductWizard.step1.repositoryUrlPlaceholder')}
                      value={repositoryUrl}
                      onChange={(e) => setRepositoryUrl(e.target.value)}
                    />
                  </Field>

                  <Field>
                    <FieldLabel htmlFor="wiz-confluence-url">{t('createProductWizard.step1.confluenceUrlLabel')}</FieldLabel>
                    <Input
                      id="wiz-confluence-url"
                      placeholder={t('createProductWizard.step1.confluenceUrlPlaceholder')}
                      value={confluenceUrl}
                      onChange={(e) => setConfluenceUrl(e.target.value)}
                    />
                  </Field>

                  <Field>
                    <FieldLabel htmlFor="wiz-app-url">{t('createProductWizard.step1.applicationUrlLabel')}</FieldLabel>
                    <Input
                      id="wiz-app-url"
                      placeholder={t('createProductWizard.step1.applicationUrlPlaceholder')}
                      value={applicationUrl}
                      onChange={(e) => setApplicationUrl(e.target.value)}
                    />
                  </Field>

                  <Field>
                    <FieldLabel htmlFor="wiz-reviewer">{t('createProductWizard.step1.reviewerLabel')}</FieldLabel>
                    <Input
                      id="wiz-reviewer"
                      placeholder={t('createProductWizard.step1.reviewerPlaceholder')}
                      value={reviewer}
                      onChange={(e) => setReviewer(e.target.value)}
                    />
                    <FieldDescription>{t('createProductWizard.step1.reviewerHelp')}</FieldDescription>
                  </Field>

                  <Field>
                    <FieldLabel htmlFor="wiz-contributors">{t('createProductWizard.step1.contributorsLabel')}</FieldLabel>
                    <Input
                      id="wiz-contributors"
                      placeholder={t('createProductWizard.step1.contributorsPlaceholder')}
                      value={contributors}
                      onChange={(e) => setContributors(e.target.value)}
                    />
                    <FieldDescription>{t('createProductWizard.step1.contributorsHelp')}</FieldDescription>
                  </Field>
                </div>
              )}
            </div>
          )}

          {/* Step 2: Diagram — choose type */}
          {step === 2 && diagramMode === 'choose' && (
            <div className="space-y-3">
              <p className="text-xs text-muted-foreground">{t('createProductWizard.step2.chooseDescription')}</p>
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setDiagramMode('blank')}
                  className="flex flex-col items-center gap-3 rounded-xl border-2 border-border/60 bg-muted/30 p-5 hover:border-primary/50 hover:bg-primary/5 transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                >
                  <div className="flex h-11 w-11 items-center justify-center rounded-full bg-primary/10">
                    <Grid3x3 className="h-5 w-5 text-primary" />
                  </div>
                  <div>
                    <p className="font-semibold text-sm text-center">{t('createProductWizard.step2.blankCanvasTitle')}</p>
                    <p className="text-xs text-muted-foreground text-center mt-0.5">{t('createProductWizard.step2.blankCanvasDescription')}</p>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => { setDiagramMode('import'); setDiagramName(t('createProductWizard.step2.defaultImportedDiagramName')); setStep(3); }}
                  className="flex flex-col items-center gap-3 rounded-xl border-2 border-border/60 bg-muted/30 p-5 hover:border-primary/50 hover:bg-primary/5 transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                >
                  <div className="flex h-11 w-11 items-center justify-center rounded-full bg-primary/10">
                    <Upload className="h-5 w-5 text-primary" />
                  </div>
                  <div>
                    <p className="font-semibold text-sm text-center">{t('createProductWizard.step2.importTitle')}</p>
                    <p className="text-xs text-muted-foreground text-center mt-0.5">{t('createProductWizard.step2.importDescription')}</p>
                  </div>
                </button>
              </div>
            </div>
          )}

          {/* Step 2: Diagram — blank name input */}
          {step === 2 && diagramMode === 'blank' && (
            <div className="space-y-4">
              <Field>
                <FieldLabel htmlFor="wiz-diagram-name">
                  <FileText className="h-3.5 w-3.5 mr-1.5 text-muted-foreground" />
                  {t('createProductWizard.step2.diagramNameLabel')}
                  <span className="text-destructive ml-1">*</span>
                </FieldLabel>
                <Input
                  id="wiz-diagram-name"
                  value={diagramName}
                  onChange={(e) => { setDiagramName(e.target.value); setDiagramError(''); }}
                  onKeyDown={(e) => e.key === 'Enter' && goNext()}
                  autoFocus
                />
                <FieldError>{diagramError}</FieldError>
                <FieldDescription>
                  {t('createProductWizard.step2.diagramNameHelp')}
                </FieldDescription>
              </Field>
            </div>
          )}

          {/* Step 3: Model — choose */}
          {step === 3 && modelMode === 'choose' && (
            <div className="space-y-3">
              <p className="text-xs text-muted-foreground">{t('createProductWizard.step3.chooseDescription')}</p>
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setModelMode('frameworks')}
                  className="flex flex-col items-center gap-3 rounded-xl border-2 border-border/60 bg-muted/30 p-5 hover:border-primary/50 hover:bg-primary/5 transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                >
                  <div className="flex h-11 w-11 items-center justify-center rounded-full bg-primary/10">
                    <FileText className="h-5 w-5 text-primary" />
                  </div>
                  <div>
                    <p className="font-semibold text-sm text-center">{t('createProductWizard.step3.createModelTitle')}</p>
                    <p className="text-xs text-muted-foreground text-center mt-0.5">{t('createProductWizard.step3.createModelDescription')}</p>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => handleSubmit()}
                  disabled={submitting}
                  className="flex flex-col items-center gap-3 rounded-xl border-2 border-border/60 bg-muted/30 p-5 hover:border-primary/50 hover:bg-primary/5 transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:opacity-50"
                >
                  <div className="flex h-11 w-11 items-center justify-center rounded-full bg-muted">
                    {submitting ? (
                      <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
                    ) : (
                      <ArrowRight className="h-5 w-5 text-muted-foreground" />
                    )}
                  </div>
                  <div>
                    <p className="font-semibold text-sm text-center">{t('createProductWizard.step3.skipTitle')}</p>
                    <p className="text-xs text-muted-foreground text-center mt-0.5">{t('createProductWizard.step3.skipDescription')}</p>
                  </div>
                </button>
              </div>
            </div>
          )}

          {/* Step 3: Model — frameworks */}
          {step === 3 && modelMode === 'frameworks' && (
            <div className="space-y-2">
              {loadingFrameworks ? (
                <div className="flex items-center justify-center py-8">
                  <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
                </div>
              ) : (
                <>
                  {frameworks.length > 0 && (
                    <div className="flex items-center justify-between px-1 pb-2">
                      <span className="text-xs text-muted-foreground">
                        {t('createProductWizard.step3.selectedCount', { selected: selectedFrameworks.length, total: frameworks.length })}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setFrameworkError('');
                          setSelectedFrameworks((prev) =>
                            prev.length === frameworks.length ? [] : frameworks.map((f) => f.id)
                          );
                        }}
                        className="text-xs font-semibold text-primary hover:underline"
                      >
                        {selectedFrameworks.length === frameworks.length ? t('createProductWizard.step3.deselectAll') : t('createProductWizard.step3.selectAll')}
                      </button>
                    </div>
                  )}
                  <div className="grid gap-2 max-h-[340px] overflow-y-auto pr-1 border border-border/40 rounded-lg p-2 bg-muted/10">
                    {frameworks.map((fw) => {
                      const selected = selectedFrameworks.includes(fw.id);
                      return (
                        <div
                          key={fw.id}
                          onClick={() => toggleFramework(fw.id)}
                          className={`flex items-start gap-3 p-3 rounded-lg border cursor-pointer transition-colors select-none ${
                            selected
                              ? 'border-primary/50 bg-primary/5'
                              : 'border-border bg-background hover:border-border/80 hover:bg-muted/40'
                          }`}
                        >
                          <div
                            className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors ${
                              selected
                                ? 'bg-primary border-primary'
                                : 'border-muted-foreground/40 bg-background'
                            }`}
                          >
                            {selected && <Check className="h-3 w-3 text-primary-foreground" />}
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-semibold leading-tight">{fw.name}</p>
                            {fw.description && (
                              <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2 leading-relaxed">
                                {fw.description}
                              </p>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
              {frameworkError && (
                <p className="text-xs text-destructive">{frameworkError}</p>
              )}
            </div>
          )}
        </div>

        {/* ── Footer ── */}
        <DialogFooter className="flex-row items-center gap-2">
          {/* Cancel — far left */}
          <Button
            variant="ghost"
            onClick={() => onOpenChange(false)}
            disabled={submitting}
            className="mr-auto"
          >
            {t('common:actions.cancel')}
          </Button>

          {step > 1 && (
            <Button variant="outline" onClick={goBack} disabled={submitting}>
              <ArrowLeft className="mr-1.5 h-4 w-4" />
              {t('common:actions.back')}
            </Button>
          )}

          {step < 3 && !(step === 2 && diagramMode === 'choose') && (
            <Button onClick={goNext}>
              {t('common:actions.next')}
              <ArrowRight className="ml-1.5 h-4 w-4" />
            </Button>
          )}
          {step === 3 && modelMode === 'frameworks' && (
            <Button onClick={handleSubmit} disabled={submitting || loadingFrameworks}>
              {submitting ? (
                <>
                  <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                  {t('createProductWizard.footer.creating')}
                </>
              ) : diagramMode === 'import' ? (
                <>
                  {t('createProductWizard.footer.createAndImport')}
                  <ArrowRight className="ml-1.5 h-4 w-4" />
                </>
              ) : (
                <>
                  {t('createProductWizard.footer.createAndOpen')}
                  <ArrowRight className="ml-1.5 h-4 w-4" />
                </>
              )}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>

    {/* Controlled import dialog — opens after product creation in "import" mode */}
    {createdProductId && (
      <ImportDrawioButton
        productId={createdProductId}
        onImportSuccess={async (diagramId) => {
          await createFrameworkModels(diagramId);
          navigate(`/diagrams?product=${createdProductId}&diagram=${diagramId}`);
        }}
        open={importDialogOpen}
        onOpenChange={setImportDialogOpen}
      />
    )}
  </>
  );
}
