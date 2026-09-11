import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useTheme } from 'next-themes';
import { toast } from 'sonner';
import { useAuth } from '@/contexts/AuthContext';
import { api, authApi } from '@/lib/api';
import {
  getBioMax,
  getInitials,
  loadProfileExtras,
  readImageFile,
  saveProfileExtras,
  type ProfileExtras,
} from '@/lib/profileExtras';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import LanguageSwitcher from '@/components/LanguageSwitcher';
import PasswordChangeDialog from '@/components/PasswordChangeDialog';
import {
  Check,
  Copy,
  Loader2,
  Monitor,
  Moon,
  ShieldCheck,
  ShieldOff,
  Sun,
  Upload,
} from 'lucide-react';

const COUNTRIES = [
  { value: 'BR', label: 'Brasil' },
  { value: 'PT', label: 'Portugal' },
  { value: 'US', label: 'United States' },
];

const TIMEZONES = ['America/Sao_Paulo', 'UTC', 'America/New_York', 'Europe/Lisbon'];

export default function Profile() {
  const { t } = useTranslation('profile');

  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-4 md:p-6 lg:p-8 animate-fadeIn">
      <div className="space-y-6">
        <h1 className="text-2xl font-serif font-bold">{t('title')}</h1>
        <Tabs defaultValue="general">
          <TabsList className="mb-2">
            <TabsTrigger value="general">{t('tabs.general')}</TabsTrigger>
            <TabsTrigger value="account">{t('tabs.account')}</TabsTrigger>
          </TabsList>
          <TabsContent value="general" className="space-y-6">
            <GeneralTab />
          </TabsContent>
          <TabsContent value="account" className="space-y-6">
            <AccountTab />
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
}

// ── Geral ──────────────────────────────────────────────────────────────────

function GeneralTab() {
  const { t } = useTranslation('profile');
  const { user, refreshUser } = useAuth();
  const { theme, setTheme } = useTheme();

  const [fullName, setFullName] = useState(user?.full_name ?? '');
  const [extras, setExtras] = useState<ProfileExtras>(() =>
    user ? loadProfileExtras(user.email) : { bio: '', country: 'BR', timezone: 'America/Sao_Paulo', photoDataUrl: '', coverDataUrl: '' },
  );
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (user) {
      setFullName(user.full_name ?? '');
      setExtras(loadProfileExtras(user.email));
    }
  }, [user]);

  if (!user) return null;

  const displayName = fullName.trim() || user.email;
  const bioLeft = getBioMax() - extras.bio.length;

  const onPhoto = async (e: ChangeEvent<HTMLInputElement>, field: 'photoDataUrl' | 'coverDataUrl') => {
    const file = e.target.files?.[0];
    if (!file) return;
    const dataUrl = await readImageFile(file);
    setExtras((prev) => ({ ...prev, [field]: dataUrl }));
    e.target.value = '';
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      if (fullName.trim() !== (user.full_name ?? '')) {
        await api.put('/users/me', { full_name: fullName.trim() || null });
        await refreshUser();
      }
      saveProfileExtras(user.email, extras);
      toast.success(t('general.saved'));
    } catch {
      toast.error(t('general.saveError'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Card className="border-border/60 shadow-none overflow-hidden">
        {/* Cover */}
        <div
          className="h-28 bg-muted bg-cover bg-center"
          style={extras.coverDataUrl ? { backgroundImage: `url(${extras.coverDataUrl})` } : undefined}
        />
        <CardContent className="pt-0">
          <div className="-mt-8 flex items-end gap-4">
            <Avatar className="h-16 w-16 border-4 border-card shadow-sm rounded-2xl">
              {extras.photoDataUrl && <AvatarImage src={extras.photoDataUrl} alt="" />}
              <AvatarFallback className="rounded-2xl bg-primary/15 text-primary text-lg font-bold">
                {getInitials(displayName)}
              </AvatarFallback>
            </Avatar>
            <div className="pb-1">
              <p className="font-semibold leading-tight">{displayName}</p>
              <p className="text-sm text-muted-foreground">{user.email}</p>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card className="border-border/60 shadow-none">
        <CardHeader className="bg-muted/30 border-b border-border/40 -mt-4 -mb-4 pt-4 pb-3">
          <CardTitle className="text-sm font-bold">{t('general.profileSection')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4 pt-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="profile-name">{t('general.fullNameLabel')}</Label>
              <Input
                id="profile-name"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder={t('general.fullNamePlaceholder')}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="profile-email">{t('general.emailLabel')}</Label>
              <Input id="profile-email" value={user.email} readOnly disabled />
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <ImageUploadField
              label={t('general.photoLabel')}
              preview={
                extras.photoDataUrl ? (
                  <img src={extras.photoDataUrl} alt="" className="h-full w-full object-cover" />
                ) : (
                  <span className="text-xs font-semibold">{getInitials(displayName)}</span>
                )
              }
              hint={t('general.uploadHint')}
              formats={t('general.uploadFormats')}
              onChange={(e) => onPhoto(e, 'photoDataUrl')}
            />
            <ImageUploadField
              label={t('general.coverLabel')}
              preview={
                extras.coverDataUrl ? (
                  <img src={extras.coverDataUrl} alt="" className="h-full w-full object-cover" />
                ) : (
                  <span className="h-full w-full bg-linear-to-br from-primary/30 to-primary/10" />
                )
              }
              hint={t('general.uploadHint')}
              formats={t('general.uploadFormats')}
              onChange={(e) => onPhoto(e, 'coverDataUrl')}
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>{t('general.countryLabel')}</Label>
              <Select value={extras.country} onValueChange={(v) => setExtras((p) => ({ ...p, country: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {COUNTRIES.map((c) => (
                    <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>{t('general.timezoneLabel')}</Label>
              <Select value={extras.timezone} onValueChange={(v) => setExtras((p) => ({ ...p, timezone: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {TIMEZONES.map((tz) => (
                    <SelectItem key={tz} value={tz}>{tz}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="profile-bio">{t('general.bioLabel')}</Label>
            <Textarea
              id="profile-bio"
              rows={4}
              maxLength={getBioMax()}
              value={extras.bio}
              onChange={(e) => setExtras((p) => ({ ...p, bio: e.target.value }))}
            />
            <p className="text-xs text-muted-foreground text-right">{t('general.bioCharsLeft', { count: bioLeft })}</p>
          </div>

          <div className="flex justify-end">
            <Button onClick={handleSave} disabled={saving}>
              {saving ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" />{t('general.saving')}</> : t('general.save')}
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card className="border-border/60 shadow-none">
        <CardHeader className="bg-muted/30 border-b border-border/40 -mt-4 -mb-4 pt-4 pb-3">
          <CardTitle className="text-sm font-bold">{t('general.appearanceSection')}</CardTitle>
          <CardDescription>{t('general.appearanceHint')}</CardDescription>
        </CardHeader>
        <CardContent className="pt-4">
          <div className="grid grid-cols-3 gap-3">
            {([
              { id: 'system', label: t('general.appearance.system'), icon: Monitor },
              { id: 'light', label: t('general.appearance.light'), icon: Sun },
              { id: 'dark', label: t('general.appearance.dark'), icon: Moon },
            ] as const).map((opt) => {
              const Icon = opt.icon;
              const selected = theme === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setTheme(opt.id)}
                  className={`flex flex-col items-center gap-2 rounded-lg border p-4 transition-colors ${
                    selected ? 'border-primary bg-primary/5 ring-1 ring-primary/20' : 'border-border/60 hover:border-primary/40 hover:bg-muted/30'
                  }`}
                >
                  <Icon className={`h-5 w-5 ${selected ? 'text-primary' : 'text-muted-foreground'}`} />
                  <span className="text-sm font-medium">{opt.label}</span>
                </button>
              );
            })}
          </div>
        </CardContent>
      </Card>

      <Card className="border-border/60 shadow-none">
        <CardHeader className="bg-muted/30 border-b border-border/40 -mt-4 -mb-4 pt-4 pb-3">
          <CardTitle className="text-sm font-bold">{t('general.languageSection')}</CardTitle>
          <CardDescription>{t('general.languageHint')}</CardDescription>
        </CardHeader>
        <CardContent className="pt-4">
          <LanguageSwitcher />
        </CardContent>
      </Card>
    </>
  );
}

function ImageUploadField({
  label,
  preview,
  hint,
  formats,
  onChange,
}: {
  label: string;
  preview: React.ReactNode;
  hint: string;
  formats: string;
  onChange: (e: ChangeEvent<HTMLInputElement>) => void;
}) {
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      <div className="flex items-center gap-3">
        <div className="h-14 w-14 shrink-0 rounded-lg border border-border/60 bg-muted flex items-center justify-center overflow-hidden">
          {preview}
        </div>
        <label className="flex-1 flex flex-col items-center justify-center gap-0.5 rounded-lg border border-dashed border-border/60 hover:border-primary/40 hover:bg-muted/30 transition-colors cursor-pointer py-3 px-2 text-center">
          <Upload className="h-4 w-4 text-muted-foreground" />
          <span className="text-xs font-medium">{hint}</span>
          <span className="text-[10px] text-muted-foreground">{formats}</span>
          <input type="file" accept="image/*" className="hidden" onChange={onChange} />
        </label>
      </div>
    </div>
  );
}

// ── Conta ──────────────────────────────────────────────────────────────────

function AccountTab() {
  const { t } = useTranslation(['profile', 'common']);
  const { user } = useAuth();
  if (!user) return null;

  const roleBadgeVariant =
    user.role === 'admin' ? 'destructive' : user.role === 'standard' ? 'default' : 'secondary';
  const roleLabel = t(`common:roles.${user.role}`);

  return (
    <>
      <Card className="border-border/60 shadow-none">
        <CardHeader className="bg-muted/30 border-b border-border/40 -mt-4 -mb-4 pt-4 pb-3">
          <CardTitle className="text-sm font-bold">{t('profile:account.accountSection')}</CardTitle>
          <CardDescription>{t('profile:account.accountHint')}</CardDescription>
        </CardHeader>
        <CardContent className="pt-4">
          <dl className="divide-y divide-border/40">
            <div className="flex items-center justify-between py-2.5 text-sm">
              <dt className="text-muted-foreground">{t('profile:account.userIdLabel')}</dt>
              <dd className="font-mono text-xs">{user.id}</dd>
            </div>
            <div className="flex items-center justify-between py-2.5 text-sm">
              <dt className="text-muted-foreground">{t('profile:account.emailLabel')}</dt>
              <dd>{user.email}</dd>
            </div>
            <div className="flex items-center justify-between py-2.5 text-sm">
              <dt className="text-muted-foreground">{t('profile:account.roleLabel')}</dt>
              <dd>
                <Badge variant={roleBadgeVariant} className="text-[10px] uppercase tracking-wide font-bold">
                  {roleLabel}
                </Badge>
              </dd>
            </div>
          </dl>
        </CardContent>
      </Card>

      <Card className="border-border/60 shadow-none">
        <CardHeader className="bg-muted/30 border-b border-border/40 -mt-4 -mb-4 pt-4 pb-3">
          <CardTitle className="text-sm font-bold">{t('profile:account.passwordSection')}</CardTitle>
          <CardDescription>{t('profile:account.passwordHint')}</CardDescription>
        </CardHeader>
        <CardContent className="pt-4">
          <PasswordChangeDialog />
        </CardContent>
      </Card>

      <MfaCard />
    </>
  );
}

function MfaCard() {
  const { t } = useTranslation('profile');
  const { user, refreshUser } = useAuth();
  const [setupOpen, setSetupOpen] = useState(false);
  const [disableOpen, setDisableOpen] = useState(false);

  if (!user) return null;

  return (
    <Card className="border-border/60 shadow-none">
      <CardHeader className="bg-muted/30 border-b border-border/40 -mt-4 -mb-4 pt-4 pb-3">
        <div className="flex items-center justify-between">
          <div>
            <CardTitle className="text-sm font-bold flex items-center gap-2">
              {user.mfa_enabled ? <ShieldCheck className="h-4 w-4 text-primary" /> : <ShieldOff className="h-4 w-4 text-muted-foreground" />}
              {t('account.mfaSection')}
            </CardTitle>
            <CardDescription>{t('account.mfaHint')}</CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="pt-4">
        <div className="flex items-center justify-between gap-4">
          <div>
            <Badge variant={user.mfa_enabled ? 'default' : 'secondary'} className="text-[10px] uppercase tracking-wide font-bold mb-1">
              {user.mfa_enabled ? t('account.mfaEnabled') : t('account.mfaDisabled')}
            </Badge>
            <p className="text-xs text-muted-foreground">
              {user.mfa_enabled ? t('account.mfaEnabledHint') : t('account.mfaDisabledHint')}
            </p>
          </div>
          {user.mfa_enabled ? (
            <Button variant="outline" className="text-destructive hover:text-destructive hover:bg-destructive/10" onClick={() => setDisableOpen(true)}>
              {t('account.mfaDisable')}
            </Button>
          ) : (
            <Button onClick={() => setSetupOpen(true)}>{t('account.mfaEnable')}</Button>
          )}
        </div>
      </CardContent>

      <MfaSetupDialog open={setupOpen} onOpenChange={setSetupOpen} onEnabled={refreshUser} />
      <MfaDisableDialog open={disableOpen} onOpenChange={setDisableOpen} onDisabled={refreshUser} />
    </Card>
  );
}

type SetupStep = 'code' | 'recovery';

function MfaSetupDialog({
  open,
  onOpenChange,
  onEnabled,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onEnabled: () => Promise<void>;
}) {
  const { t } = useTranslation('profile');
  const [step, setStep] = useState<SetupStep>('code');
  const [secret, setSecret] = useState('');
  const [otpauthUrl, setOtpauthUrl] = useState('');
  const [code, setCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    setStep('code');
    setCode('');
    setError(null);
    setCopied(false);
    authApi.mfaSetup().then((res) => {
      setSecret(res.data.secret);
      setOtpauthUrl(res.data.otpauth_url);
    });
  }, [open]);

  const handleConfirm = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await authApi.mfaConfirm(code.trim());
      if (res.status !== 200) {
        setError(t('account.mfaSetup.invalidCode'));
        return;
      }
      setRecoveryCodes(res.data.recovery_codes);
      setStep('recovery');
    } finally {
      setBusy(false);
    }
  };

  const handleDone = async () => {
    onOpenChange(false);
    await onEnabled();
  };

  const copySecret = () => {
    navigator.clipboard.writeText(secret);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        {step === 'code' ? (
          <>
            <DialogHeader>
              <DialogTitle>{t('account.mfaEnable')}</DialogTitle>
              <DialogDescription>{t('account.mfaSetup.instructions')}</DialogDescription>
            </DialogHeader>
            <form onSubmit={handleConfirm} className="space-y-4">
              <div className="flex items-center gap-2">
                <code className="flex-1 font-mono text-sm bg-muted rounded-lg px-3 py-2 break-all" title={otpauthUrl}>
                  {secret || '…'}
                </code>
                <Button type="button" variant="outline" size="icon" onClick={copySecret} disabled={!secret}>
                  {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                </Button>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="mfa-setup-code">{t('account.mfaSetup.codeLabel')}</Label>
                <Input
                  id="mfa-setup-code"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder={t('account.mfaSetup.codePlaceholder')}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  autoFocus
                  required
                />
              </div>
              {error && <p className="text-sm text-destructive">{error}</p>}
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
                  {t('account.mfaSetup.cancel')}
                </Button>
                <Button type="submit" disabled={busy || !code.trim()}>
                  {busy ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" />{t('account.mfaSetup.confirming')}</> : t('account.mfaSetup.confirm')}
                </Button>
              </DialogFooter>
            </form>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{t('account.mfaRecovery.title')}</DialogTitle>
              <DialogDescription>{t('account.mfaRecovery.description')}</DialogDescription>
            </DialogHeader>
            <div className="grid grid-cols-2 gap-2">
              {recoveryCodes.map((rc) => (
                <code key={rc} className="font-mono text-xs bg-muted rounded px-2 py-1.5 text-center">{rc}</code>
              ))}
            </div>
            <DialogFooter>
              <Button onClick={handleDone}>{t('account.mfaRecovery.done')}</Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function MfaDisableDialog({
  open,
  onOpenChange,
  onDisabled,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDisabled: () => Promise<void>;
}) {
  const { t } = useTranslation('profile');
  const [method, setMethod] = useState<'password' | 'code'>('password');
  const [proof, setProof] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setMethod('password');
      setProof('');
      setError(null);
    }
  }, [open]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await authApi.mfaDisable(method === 'password' ? { password: proof } : { code: proof });
      if (res.status !== 204) {
        setError(t('account.mfaDisableDialog.invalidProof'));
        return;
      }
      onOpenChange(false);
      await onDisabled();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('account.mfaDisableDialog.title')}</DialogTitle>
          <DialogDescription>{t('account.mfaDisableDialog.description')}</DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <Tabs value={method} onValueChange={(v) => { setMethod(v as 'password' | 'code'); setProof(''); setError(null); }}>
            <TabsList className="w-full">
              <TabsTrigger value="password" className="flex-1">{t('account.mfaDisableDialog.withPassword')}</TabsTrigger>
              <TabsTrigger value="code" className="flex-1">{t('account.mfaDisableDialog.withCode')}</TabsTrigger>
            </TabsList>
          </Tabs>
          <div className="space-y-1.5">
            <Label htmlFor="mfa-disable-proof">
              {method === 'password' ? t('account.mfaDisableDialog.passwordLabel') : t('account.mfaDisableDialog.codeLabel')}
            </Label>
            <Input
              id="mfa-disable-proof"
              type={method === 'password' ? 'password' : 'text'}
              value={proof}
              onChange={(e) => setProof(e.target.value)}
              autoFocus
              required
            />
          </div>
          {error && <p className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
              {t('account.mfaDisableDialog.cancel')}
            </Button>
            <Button type="submit" variant="destructive" disabled={busy || !proof}>
              {busy ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" />{t('account.mfaDisableDialog.disabling')}</> : t('account.mfaDisableDialog.confirm')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
