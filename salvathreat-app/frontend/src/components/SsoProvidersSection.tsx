import { useEffect, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import {
  CheckCircle2,
  KeyRound,
  Loader2,
  Pencil,
  Plus,
  Trash2,
  XCircle,
} from 'lucide-react';
import { ssoApi, type SsoProvider } from '@/lib/api';

const emptyForm = {
  name: '',
  display_name: '',
  issuer: '',
  metadata_url: '',
  client_id: '',
  client_secret: '',
  scopes: 'openid email profile',
  is_enabled: true,
};

export default function SsoProvidersSection() {
  const { t } = useTranslation('settings');
  const [providers, setProviders] = useState<SsoProvider[]>([]);
  const [loading, setLoading] = useState(true);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const res = await ssoApi.list();
      setProviders(res.data);
    } catch (err) {
      console.error('Failed to load SSO providers:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const openCreate = () => {
    setEditingId(null);
    setForm(emptyForm);
    setError(null);
    setDialogOpen(true);
  };

  const openEdit = (provider: SsoProvider) => {
    setEditingId(provider.id);
    setForm({
      name: provider.name,
      display_name: provider.display_name,
      issuer: provider.issuer,
      metadata_url: provider.metadata_url ?? '',
      client_id: provider.client_id,
      client_secret: '',
      scopes: provider.scopes,
      is_enabled: provider.is_enabled,
    });
    setError(null);
    setDialogOpen(true);
  };

  const extractError = (err: any): string => {
    const detail = err.response?.data?.detail;
    if (typeof detail === 'string') return detail;
    if (Array.isArray(detail)) {
      return detail.map((d: any) => `${d.loc?.[d.loc.length - 1] ?? ''}: ${d.msg}`).join(' | ');
    }
    return t('ssoProvidersSection.errorUnexpected');
  };

  const handleSubmit = async () => {
    setError(null);
    setSaving(true);
    try {
      if (editingId === null) {
        await ssoApi.create({
          name: form.name,
          display_name: form.display_name,
          issuer: form.issuer,
          metadata_url: form.metadata_url || null,
          client_id: form.client_id,
          client_secret: form.client_secret,
          scopes: form.scopes || undefined,
          is_enabled: form.is_enabled,
        });
      } else {
        await ssoApi.update(editingId, {
          display_name: form.display_name,
          issuer: form.issuer,
          metadata_url: form.metadata_url || null,
          client_id: form.client_id,
          client_secret: form.client_secret ? form.client_secret : undefined,
          scopes: form.scopes,
          is_enabled: form.is_enabled,
        });
      }
      setDialogOpen(false);
      await load();
    } catch (err: any) {
      setError(extractError(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (provider: SsoProvider) => {
    if (!confirm(t('ssoProvidersSection.confirmDelete', { name: provider.display_name }))) return;
    try {
      await ssoApi.delete(provider.id);
      await load();
    } catch (err: any) {
      alert(extractError(err));
    }
  };

  const isCreate = editingId === null;
  const canSubmit =
    form.display_name &&
    form.issuer &&
    form.client_id &&
    (isCreate ? form.name && form.client_secret : true);

  return (
    <Card className="border-border/60 shadow-none">
      <CardHeader className="bg-muted/30 border-b border-border/40 -mt-4 -mb-4 pt-4 pb-3 flex flex-row items-center justify-between">
        <div>
          <CardTitle className="flex items-center gap-2 text-sm font-bold">
            <KeyRound className="h-4 w-4 text-primary" />
            {t('ssoProvidersSection.title')}
          </CardTitle>
          <CardDescription>
            <Trans
              i18nKey="ssoProvidersSection.description"
              t={t}
              components={{ code: <code className="text-xs" /> }}
            />
          </CardDescription>
        </div>
        <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
          <DialogTrigger asChild>
            <Button onClick={openCreate}>
              <Plus className="h-4 w-4 mr-2" />
              {t('ssoProvidersSection.addProvider')}
            </Button>
          </DialogTrigger>
          <DialogContent className="!max-w-xl max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{isCreate ? t('ssoProvidersSection.dialog.addTitle') : t('ssoProvidersSection.dialog.editTitle')}</DialogTitle>
              <DialogDescription>
                {isCreate
                  ? t('ssoProvidersSection.dialog.addDescription')
                  : t('ssoProvidersSection.dialog.editDescription')}
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4 py-4">
              <div className="space-y-2">
                <Label htmlFor="sso-name">{t('ssoProvidersSection.fields.name')}</Label>
                <Input
                  id="sso-name"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder={t('ssoProvidersSection.fields.namePlaceholder')}
                  disabled={!isCreate || saving}
                />
                <p className="text-xs text-muted-foreground">
                  {t('ssoProvidersSection.fields.nameHelp')}
                </p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="sso-display">{t('ssoProvidersSection.fields.displayName')}</Label>
                <Input
                  id="sso-display"
                  value={form.display_name}
                  onChange={(e) => setForm({ ...form, display_name: e.target.value })}
                  placeholder={t('ssoProvidersSection.fields.displayNamePlaceholder')}
                  disabled={saving}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="sso-issuer">{t('ssoProvidersSection.fields.issuer')}</Label>
                <Input
                  id="sso-issuer"
                  value={form.issuer}
                  onChange={(e) => setForm({ ...form, issuer: e.target.value })}
                  placeholder={t('ssoProvidersSection.fields.issuerPlaceholder')}
                  disabled={saving}
                />
                <p className="text-xs text-muted-foreground">
                  <Trans
                    i18nKey="ssoProvidersSection.fields.issuerHelp"
                    t={t}
                    components={{ code: <code /> }}
                  />
                </p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="sso-metadata">{t('ssoProvidersSection.fields.metadataUrl')}</Label>
                <Input
                  id="sso-metadata"
                  value={form.metadata_url}
                  onChange={(e) => setForm({ ...form, metadata_url: e.target.value })}
                  placeholder={t('ssoProvidersSection.fields.metadataUrlPlaceholder')}
                  disabled={saving}
                />
                <p className="text-xs text-muted-foreground">
                  {t('ssoProvidersSection.fields.metadataUrlHelp')}
                </p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="sso-client-id">{t('ssoProvidersSection.fields.clientId')}</Label>
                <Input
                  id="sso-client-id"
                  value={form.client_id}
                  onChange={(e) => setForm({ ...form, client_id: e.target.value })}
                  disabled={saving}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="sso-client-secret">
                  {t('ssoProvidersSection.fields.clientSecret')} {isCreate && '*'}
                </Label>
                <Input
                  id="sso-client-secret"
                  type="password"
                  value={form.client_secret}
                  onChange={(e) => setForm({ ...form, client_secret: e.target.value })}
                  placeholder={isCreate ? '' : t('ssoProvidersSection.fields.clientSecretPlaceholderKeep')}
                  disabled={saving}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="sso-scopes">{t('ssoProvidersSection.fields.scopes')}</Label>
                <Input
                  id="sso-scopes"
                  value={form.scopes}
                  onChange={(e) => setForm({ ...form, scopes: e.target.value })}
                  disabled={saving}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="sso-enabled">{t('ssoProvidersSection.fields.status')}</Label>
                <Select
                  value={form.is_enabled ? 'enabled' : 'disabled'}
                  onValueChange={(v) => setForm({ ...form, is_enabled: v === 'enabled' })}
                  disabled={saving}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="enabled">{t('ssoProvidersSection.statusOptions.enabled')}</SelectItem>
                    <SelectItem value="disabled">{t('ssoProvidersSection.statusOptions.disabled')}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {error && (
                <div className="text-sm text-destructive bg-destructive/10 p-3 rounded-lg border border-destructive/20">
                  {error}
                </div>
              )}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setDialogOpen(false)} disabled={saving}>
                {t('ssoProvidersSection.dialog.cancel')}
              </Button>
              <Button onClick={handleSubmit} disabled={saving || !canSubmit}>
                {saving ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    {t('ssoProvidersSection.dialog.saving')}
                  </>
                ) : isCreate ? (
                  t('ssoProvidersSection.dialog.addProvider')
                ) : (
                  t('ssoProvidersSection.dialog.saveChanges')
                )}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </CardHeader>
      <CardContent>
        {loading ? (
          <div className="flex justify-center py-8">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : providers.length === 0 ? (
          <p className="text-muted-foreground text-center py-8">
            {t('ssoProvidersSection.empty', { addProvider: t('ssoProvidersSection.addProvider') })}
          </p>
        ) : (
          <Table className="[&_th:first-child]:pl-0 [&_td:first-child]:pl-0 [&_th:last-child]:pr-0 [&_td:last-child]:pr-0">
            <TableHeader>
              <TableRow>
                <TableHead>{t('ssoProvidersSection.table.status')}</TableHead>
                <TableHead>{t('ssoProvidersSection.table.name')}</TableHead>
                <TableHead>{t('ssoProvidersSection.table.displayName')}</TableHead>
                <TableHead>{t('ssoProvidersSection.table.issuer')}</TableHead>
                <TableHead>{t('ssoProvidersSection.table.clientId')}</TableHead>
                <TableHead className="text-right">{t('ssoProvidersSection.table.actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {providers.map((p) => (
                <TableRow key={p.id}>
                  <TableCell>
                    {p.is_enabled ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                    ) : (
                      <XCircle className="h-4 w-4 text-muted-foreground" />
                    )}
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline" className="text-[10px] uppercase tracking-wide font-bold">{p.name}</Badge>
                  </TableCell>
                  <TableCell className="font-medium">{p.display_name}</TableCell>
                  <TableCell className="text-muted-foreground text-xs max-w-[280px] truncate" title={p.issuer}>
                    {p.issuer}
                  </TableCell>
                  <TableCell className="text-muted-foreground text-xs max-w-[200px] truncate" title={p.client_id}>
                    {p.client_id}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-2">
                      <Button variant="ghost" size="sm" onClick={() => openEdit(p)}>
                        <Pencil className="h-4 w-4 mr-2" />
                        {t('ssoProvidersSection.edit')}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-destructive hover:text-destructive hover:bg-destructive/10"
                        onClick={() => handleDelete(p)}
                      >
                        <Trash2 className="h-4 w-4 mr-2" />
                        {t('ssoProvidersSection.delete')}
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
