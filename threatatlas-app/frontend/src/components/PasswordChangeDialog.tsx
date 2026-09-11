import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Key, Loader2, Lock } from 'lucide-react';
import { Field, FieldLabel, FieldError } from '@/components/ui/field';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';

interface PasswordChangeDialogProps {
  collapsed?: boolean;
  trigger?: ReactNode;
}

export default function PasswordChangeDialog({ collapsed = false, trigger }: PasswordChangeDialogProps) {
  const { t } = useTranslation(['auth', 'common']);
  const [open, setOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(false);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess(false);

    // Validate passwords match
    if (newPassword !== confirmPassword) {
      setError(t('passwordChange.mismatch'));
      return;
    }

    // Validate password length
    if (newPassword.length < 8) {
      setError(t('passwordChange.tooShort'));
      return;
    }

    setLoading(true);

    try {
      await api.put('/users/me/password', {
        current_password: currentPassword,
        new_password: newPassword,
      });

      setSuccess(true);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');

      // Close dialog after 2 seconds
      setTimeout(() => {
        setOpen(false);
        setSuccess(false);
      }, 2000);
    } catch (err: any) {
      setError(err.response?.data?.detail || t('passwordChange.genericError'));
    } finally {
      setLoading(false);
    }
  };

  const handleOpenChange = (newOpen: boolean) => {
    setOpen(newOpen);
    if (!newOpen) {
      // Reset form when closing
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setError('');
      setSuccess(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        {trigger ?? (
          <Button variant="ghost" size="sm" className={collapsed ? "h-8 w-8 p-0" : "w-full justify-start"}>
            <Key className={`h-4 w-4 ${collapsed ? "" : "mr-2"}`} />
            {!collapsed && t('passwordChange.trigger')}
          </Button>
        )}
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('passwordChange.title')}</DialogTitle>
          <DialogDescription>
            {t('passwordChange.description')}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit}>
          <div className="space-y-4 py-4">
            <Field>
              <FieldLabel htmlFor="current-password">{t('passwordChange.currentPasswordLabel')}</FieldLabel>
              <InputGroup>
                <InputGroupAddon>
                  <Lock className="h-4 w-4" />
                </InputGroupAddon>
                <InputGroupInput
                  id="current-password"
                  type="password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  placeholder={t('passwordChange.currentPasswordPlaceholder')}
                  required
                  disabled={loading}
                />
              </InputGroup>
            </Field>

            <Field>
              <FieldLabel htmlFor="new-password">{t('passwordChange.newPasswordLabel')}</FieldLabel>
              <InputGroup>
                <InputGroupAddon>
                  <Lock className="h-4 w-4" />
                </InputGroupAddon>
                <InputGroupInput
                  id="new-password"
                  type="password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder={t('passwordChange.newPasswordPlaceholder')}
                  required
                  disabled={loading}
                />
              </InputGroup>
              <FieldError>{error === t('passwordChange.mismatch') ? error : ''}</FieldError>
            </Field>

            <Field>
              <FieldLabel htmlFor="confirm-password">{t('passwordChange.confirmPasswordLabel')}</FieldLabel>
              <InputGroup>
                <InputGroupAddon>
                  <Lock className="h-4 w-4" />
                </InputGroupAddon>
                <InputGroupInput
                  id="confirm-password"
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder={t('passwordChange.confirmPasswordPlaceholder')}
                  required
                  disabled={loading}
                />
              </InputGroup>
            </Field>

            {error && error !== t('passwordChange.mismatch') && (
              <div className="text-sm text-destructive bg-destructive/10 p-3 rounded-lg border border-destructive/20 animate-in fade-in zoom-in duration-200">
                {error}
              </div>
            )}
            {success && (
              <div className="text-sm p-3 rounded-lg animate-in fade-in zoom-in duration-200" style={{
                color: 'var(--element-mitigation)',
                backgroundColor: 'color-mix(in srgb, var(--element-mitigation) 5%, transparent)',
                borderWidth: '1px',
                borderColor: 'color-mix(in srgb, var(--element-mitigation) 30%, transparent)'
              }}>
                {t('passwordChange.success')}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => handleOpenChange(false)}
              disabled={loading}
            >
              {t('common:actions.cancel')}
            </Button>
            <Button
              type="submit"
              disabled={loading || !currentPassword || !newPassword || !confirmPassword}
            >
              {loading ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  {t('passwordChange.changing')}
                </>
              ) : (
                t('passwordChange.submit')
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
