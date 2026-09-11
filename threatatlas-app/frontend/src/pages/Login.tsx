import { useEffect, useState } from 'react';
import axios from 'axios';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Trans, useTranslation } from 'react-i18next';
import { useAuth } from '@/contexts/AuthContext';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent } from '@/components/ui/card';
import LanguageSwitcher from '@/components/LanguageSwitcher';
import { Network, AlertCircle, Loader2, KeyRound, ShieldCheck } from 'lucide-react';
import { authApi, oidcLoginUrl, type LDAPProviderInfo, type OIDCProviderInfo } from '@/lib/api';

export default function Login() {
  const { t } = useTranslation(['auth', 'misc']);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [ldapUsername, setLdapUsername] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [oidcProviders, setOidcProviders] = useState<OIDCProviderInfo[]>([]);
  const [ldapProviders, setLdapProviders] = useState<LDAPProviderInfo[]>([]);
  const [selectedLdap, setSelectedLdap] = useState<LDAPProviderInfo | null>(null);
  const [mfaChallenge, setMfaChallenge] = useState<string | null>(null);
  const [mfaCode, setMfaCode] = useState('');
  const { login, loginWithToken, verifyMfa } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  useEffect(() => {
    const callbackError = searchParams.get('error');
    if (callbackError) {
      setError(t('login.ssoFailed', { error: callbackError }));
    }

    Promise.allSettled([authApi.listOidcProviders(), authApi.listLdapProviders()]).then(([oidc, ldap]) => {
      setOidcProviders(oidc.status === 'fulfilled' ? oidc.value.data : []);
      setLdapProviders(ldap.status === 'fulfilled' ? ldap.value.data : []);
    });
  }, [searchParams, t]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      if (selectedLdap) {
        const response = await authApi.loginLdap(selectedLdap.name, ldapUsername, password);
        await loginWithToken(response.data.access_token);
        navigate('/');
      } else {
        const result = await login(email, password);
        if (result.mfaRequired) {
          setMfaChallenge(result.challenge);
        } else {
          navigate('/');
        }
      }
    } catch (err: unknown) {
      const detail = axios.isAxiosError(err) ? err.response?.data?.detail : null;
      setError(typeof detail === 'string' ? detail : t('login.genericError'));
    } finally {
      setLoading(false);
    }
  };

  const handleMfaSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mfaChallenge) return;
    setError('');
    setLoading(true);
    try {
      await verifyMfa(mfaChallenge, mfaCode.trim());
      navigate('/');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t('login.mfa.genericError'));
    } finally {
      setLoading(false);
    }
  };

  const handleSsoLogin = (provider: OIDCProviderInfo) => {
    window.location.href = oidcLoginUrl(provider.login_url);
  };

  return (
    <div className="relative min-h-screen flex flex-col lg:flex-row items-center justify-center gap-14 lg:gap-20 p-6 lg:p-10 bg-background">
      <div className="absolute top-6 right-6">
        <LanguageSwitcher compact />
      </div>

      {/* Hero — brand + pitch, split from the form card like the reference platform's auth page */}
      <div className="max-w-md text-center lg:text-left shrink-0">
        <div className="flex items-center justify-center lg:justify-start gap-2.5 mb-8 lg:mb-12">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary text-primary-foreground shrink-0">
            <Network className="h-4 w-4" />
          </div>
          <span className="font-serif font-bold text-lg">ThreatAtlas</span>
        </div>
        <h1 className="text-4xl lg:text-[44px] font-serif font-bold leading-[1.15] mb-6 whitespace-pre-line">
          {t('login.hero.headline')}
        </h1>
        <p className="text-lg text-muted-foreground leading-relaxed">
          {t('misc:about.hero.subtitle')}
        </p>
      </div>

      <Card className="w-full max-w-[380px] shrink-0 border-border/60 shadow-lg rounded-xl">
        <CardContent className="p-8 md:p-10 space-y-5">
          <h2 className="text-2xl font-serif font-bold">
            {mfaChallenge ? t('login.mfa.title') : t('login.signIn')}
          </h2>
          {mfaChallenge ? (
            <form onSubmit={handleMfaSubmit} className="space-y-5">
              <div className="flex items-center gap-2.5 text-sm text-muted-foreground bg-muted/40 p-3.5 rounded-lg border border-border/40">
                <ShieldCheck className="h-4 w-4 shrink-0 text-primary" />
                <span>{t('login.mfa.description')}</span>
              </div>
              <div className="space-y-2">
                <Label htmlFor="mfa-code" className="text-sm font-semibold">{t('login.mfa.codeLabel')}</Label>
                <Input
                  id="mfa-code"
                  value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value)}
                  placeholder={t('login.mfa.codePlaceholder')}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  autoFocus
                  required
                  disabled={loading}
                  className="h-11 rounded-lg border-border/60 text-center text-lg tracking-[0.3em] font-mono"
                />
              </div>
              {error && (
                <div className="flex items-center gap-2.5 text-sm text-destructive bg-destructive/10 p-3.5 rounded-lg border border-destructive/20 animate-fadeIn">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}
              <Button type="submit" className="w-full h-11" disabled={loading || !mfaCode.trim()}>
                {loading ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    {t('login.mfa.verifying')}
                  </>
                ) : (
                  t('login.mfa.verify')
                )}
              </Button>
              <Button
                type="button"
                variant="ghost"
                className="w-full"
                disabled={loading}
                onClick={() => { setMfaChallenge(null); setMfaCode(''); setError(''); }}
              >
                {t('login.mfa.back')}
              </Button>
            </form>
          ) : (
          <form onSubmit={handleSubmit} className="space-y-5">
            <div className="space-y-2">
              <Label htmlFor="login-identifier" className="text-sm font-semibold">
                {selectedLdap ? t('login.directoryUsernameLabel') : t('login.emailLabel')}
              </Label>
              <Input
                id="login-identifier"
                type={selectedLdap ? 'text' : 'email'}
                value={selectedLdap ? ldapUsername : email}
                onChange={(e) => selectedLdap ? setLdapUsername(e.target.value) : setEmail(e.target.value)}
                placeholder={selectedLdap ? t('login.directoryUsernamePlaceholder') : t('login.emailPlaceholder')}
                required
                disabled={loading}
                className="h-11 rounded-lg border-border/60"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="password" className="text-sm font-semibold">{t('login.passwordLabel')}</Label>
              <Input
                id="password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={t('login.passwordPlaceholder')}
                required
                disabled={loading}
                className="h-11 rounded-lg border-border/60"
              />
            </div>
            {error && (
              <div className="flex items-center gap-2.5 text-sm text-destructive bg-destructive/10 p-3.5 rounded-lg border border-destructive/20 animate-fadeIn">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}
            <Button type="submit" className="w-full h-11" disabled={loading}>
              {loading ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  {t('login.signingIn')}
                </>
              ) : (
                selectedLdap ? t('login.signInWith', { provider: selectedLdap.display_name }) : t('login.signIn')
              )}
            </Button>
          </form>
          )}

          {!mfaChallenge && (oidcProviders.length > 0 || ldapProviders.length > 0) && (
            <div className="mt-6 space-y-3">
              <div className="relative flex items-center">
                <div className="flex-grow border-t border-border/60" />
                <span className="mx-3 text-xs uppercase tracking-wider text-muted-foreground">{t('login.orContinueWith')}</span>
                <div className="flex-grow border-t border-border/60" />
              </div>
              <div className="grid gap-2">
                {selectedLdap && (
                  <Button
                    type="button"
                    variant="outline"
                    className="w-full h-11 rounded-lg justify-center gap-2"
                    onClick={() => { setSelectedLdap(null); setError(''); }}
                    disabled={loading}
                  >
                    {t('login.localAccount')}
                  </Button>
                )}
                {ldapProviders.map((provider) => (
                  <Button
                    key={`ldap-${provider.name}`}
                    type="button"
                    variant={selectedLdap?.name === provider.name ? 'default' : 'outline'}
                    className="w-full h-11 rounded-lg justify-center gap-2"
                    onClick={() => { setSelectedLdap(provider); setError(''); }}
                    disabled={loading}
                  >
                    <Network className="h-4 w-4" />
                    {provider.display_name}
                  </Button>
                ))}
                {oidcProviders.map((provider) => (
                  <Button
                    key={provider.name}
                    type="button"
                    variant="outline"
                    className="w-full h-11 rounded-lg justify-center gap-2"
                    onClick={() => handleSsoLogin(provider)}
                    disabled={loading}
                  >
                    <KeyRound className="h-4 w-4" />
                    {provider.display_name}
                  </Button>
                ))}
              </div>
            </div>
          )}

          <div className="mt-6 text-center text-sm">
            <p className="text-muted-foreground">
              {t('login.noAccount')}
            </p>
          </div>
        </CardContent>
      </Card>
      <div className="absolute bottom-4 left-0 right-0 text-center text-xs">
        <Trans
          i18nKey="login.projectLink"
          t={t}
          components={{
            link: (
              <a
                href="https://owasp.org/www-project-threatatlas/"
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary hover:underline font-semibold transition-all"
              />
            ),
          }}
        />
      </div>
    </div>
  );
}
