import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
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
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Copy, KeyRound, Loader2, Plus, Trash2 } from 'lucide-react';
import { scimTokensApi, type ScimToken } from '@/lib/api';

export default function ScimTokensSection() {
  const { t } = useTranslation('settings');
  const [tokens, setTokens] = useState<ScimToken[]>([]);
  const [loading, setLoading] = useState(true);

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);

  const [revealOpen, setRevealOpen] = useState(false);
  const [revealedToken, setRevealedToken] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const res = await scimTokensApi.list();
      setTokens(res.data);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const handleCreate = async () => {
    setSaving(true);
    try {
      const res = await scimTokensApi.create(name);
      setRevealedToken(res.data.token);
      setName('');
      setCreateOpen(false);
      setRevealOpen(true);
      await load();
    } catch (err: any) {
      alert(err.response?.data?.detail ?? t('scimTokensSection.createError'));
    } finally {
      setSaving(false);
    }
  };

  const handleRevoke = async (token: ScimToken) => {
    if (!confirm(t('scimTokensSection.confirmRevoke', { name: token.name }))) return;
    await scimTokensApi.revoke(token.id);
    await load();
  };

  const copy = async () => {
    if (revealedToken) await navigator.clipboard.writeText(revealedToken);
  };

  const scimBase = `${window.location.protocol}//${window.location.hostname}:8000/scim/v2`;

  return (
    <Card className="border-border/60 shadow-none">
      <CardHeader className="bg-muted/30 border-b border-border/40 -mt-4 -mb-4 pt-4 pb-3 flex flex-row items-center justify-between">
        <div>
          <CardTitle className="flex items-center gap-2 text-sm font-bold">
            <KeyRound className="h-4 w-4 text-primary" />
            {t('scimTokensSection.title')}
          </CardTitle>
          <CardDescription>
            {t('scimTokensSection.description')}
            <br />
            {t('scimTokensSection.endpointLabel')} <code className="text-xs">{scimBase}</code>
          </CardDescription>
        </div>
        <Dialog open={createOpen} onOpenChange={setCreateOpen}>
          <DialogTrigger asChild>
            <Button>
              <Plus className="h-4 w-4 mr-2" />
              {t('scimTokensSection.newToken')}
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t('scimTokensSection.dialog.generateTitle')}</DialogTitle>
              <DialogDescription>
                {t('scimTokensSection.dialog.generateDescription')}
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2 py-4">
              <Label htmlFor="token-name">{t('scimTokensSection.fields.label')}</Label>
              <Input
                id="token-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t('scimTokensSection.fields.labelPlaceholder')}
                disabled={saving}
              />
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setCreateOpen(false)} disabled={saving}>
                {t('scimTokensSection.dialog.cancel')}
              </Button>
              <Button onClick={handleCreate} disabled={saving || !name}>
                {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                {t('scimTokensSection.dialog.generate')}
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
        ) : tokens.length === 0 ? (
          <p className="text-muted-foreground text-center py-8">
            {t('scimTokensSection.empty')}
          </p>
        ) : (
          <Table className="[&_th:first-child]:pl-0 [&_td:first-child]:pl-0 [&_th:last-child]:pr-0 [&_td:last-child]:pr-0">
            <TableHeader>
              <TableRow>
                <TableHead>{t('scimTokensSection.table.name')}</TableHead>
                <TableHead>{t('scimTokensSection.table.created')}</TableHead>
                <TableHead>{t('scimTokensSection.table.lastUsed')}</TableHead>
                <TableHead className="text-right">{t('scimTokensSection.table.actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tokens.map((token) => (
                <TableRow key={token.id}>
                  <TableCell className="font-medium">{token.name}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {new Date(token.created_at).toLocaleString()}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {token.last_used_at ? new Date(token.last_used_at).toLocaleString() : t('scimTokensSection.never')}
                  </TableCell>
                  <TableCell className="text-right">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-destructive hover:text-destructive hover:bg-destructive/10"
                      onClick={() => handleRevoke(token)}
                    >
                      <Trash2 className="h-4 w-4 mr-2" />
                      {t('scimTokensSection.revoke')}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>

      <Dialog open={revealOpen} onOpenChange={setRevealOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('scimTokensSection.reveal.title')}</DialogTitle>
            <DialogDescription>
              {t('scimTokensSection.reveal.description')}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-4">
            <div className="flex items-center gap-2">
              <code className="flex-1 p-3 rounded-lg bg-muted text-xs font-mono break-all">
                {revealedToken}
              </code>
              <Button variant="outline" size="sm" onClick={copy}>
                <Copy className="h-4 w-4" />
              </Button>
            </div>
          </div>
          <DialogFooter>
            <Button onClick={() => setRevealOpen(false)}>{t('scimTokensSection.reveal.done')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
