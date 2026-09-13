import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Trans, useTranslation } from 'react-i18next';
import { Save, Eye, EyeOff, Loader2, Bot, CheckCircle2, Zap, ArrowDownToLine, ArrowUpFromLine, MessageSquare, RefreshCw, Plug, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Slider } from '@/components/ui/slider';
import { Badge } from '@/components/ui/badge';
import { aiConfigApi } from '@/lib/api';

interface AIConfigData {
  id: number;
  provider: string;
  model_name: string;
  api_key_masked: string;
  base_url: string | null;
  temperature: number;
  max_tokens: number;
  max_concurrency: number | null;
  max_queue: number | null;
  is_active: boolean;
}

// Mirrors backend `ai/generation-gate.ts` defaults — shown as placeholders
// when the admin leaves the field blank ("auto").
const DEFAULT_MAX_QUEUE = 3;
function defaultConcurrencyFor(provider: string): number {
  return provider === 'openai_compatible' ? 1 : 8;
}
/** '' = auto (null on the wire); otherwise a clamped integer. */
function parseOptionalInt(raw: string, min: number, max: number): number | null {
  if (raw.trim() === '') return null;
  const n = parseInt(raw, 10);
  if (Number.isNaN(n)) return null;
  return Math.min(max, Math.max(min, n));
}

const PROVIDER_MODELS: Record<string, { id: string; label: string }[]> = {
  openai: [
    // GPT-5.4 family (2026)
    { id: 'gpt-5.4',        label: 'GPT-5.4' },
    { id: 'gpt-5.4-mini',  label: 'GPT-5.4 Mini' },
    { id: 'gpt-5.4-nano',  label: 'GPT-5.4 Nano' },
  ],
  anthropic: [
    // Claude 4.x family (2025-2026)
    { id: 'claude-opus-4-7',           label: 'Claude Opus 4.7' },
    { id: 'claude-sonnet-4-6',         label: 'Claude Sonnet 4.6' },
    { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5' },
  ],
  openai_compatible: [],
  openrouter: [],
};

// Cost in USD per 1M tokens — prefix-matched (longest prefix wins, so list specific before general)
const TOKEN_PRICING: Array<{ prefix: string; input: number; output: number; label: string }> = [
  // ── OpenAI ──────────────────────────────────────────────────────────────────
  { prefix: 'gpt-5.5-pro',    input: 30.00, output: 180.00, label: 'GPT-5.5 Pro' },
  { prefix: 'gpt-5.5',        input: 5.00,  output: 30.00,  label: 'GPT-5.5' },
  { prefix: 'gpt-5.4-pro',    input: 30.00, output: 180.00, label: 'GPT-5.4 Pro' },
  { prefix: 'gpt-5.4-nano',   input: 0.20,  output: 1.25,   label: 'GPT-5.4 Nano' },
  { prefix: 'gpt-5.4-mini',   input: 0.75,  output: 4.50,   label: 'GPT-5.4 Mini' },
  { prefix: 'gpt-5.4',        input: 2.50,  output: 15.00,  label: 'GPT-5.4' },
  { prefix: 'gpt-4.1-nano',   input: 0.10,  output: 0.40,   label: 'GPT-4.1 Nano' },
  { prefix: 'gpt-4.1-mini',   input: 0.40,  output: 1.60,   label: 'GPT-4.1 Mini' },
  { prefix: 'gpt-4.1',        input: 2.00,  output: 8.00,   label: 'GPT-4.1' },
  { prefix: 'gpt-4o-mini',    input: 0.15,  output: 0.60,   label: 'GPT-4o Mini' },
  { prefix: 'gpt-4o',         input: 2.50,  output: 10.00,  label: 'GPT-4o' },
  { prefix: 'o4-mini',        input: 1.10,  output: 4.40,   label: 'o4 Mini' },
  { prefix: 'o3-mini',        input: 1.10,  output: 4.40,   label: 'o3 Mini' },
  { prefix: 'o3',             input: 10.00, output: 40.00,  label: 'o3' },
  { prefix: 'o1-mini',        input: 1.10,  output: 4.40,   label: 'o1 Mini' },
  { prefix: 'o1',             input: 15.00, output: 60.00,  label: 'o1' },
  // ── Anthropic ───────────────────────────────────────────────────────────────
  { prefix: 'claude-opus-4-7',   input: 5.00,  output: 25.00, label: 'Claude Opus 4.7' },
  { prefix: 'claude-sonnet-4-6', input: 3.00,  output: 15.00, label: 'Claude Sonnet 4.6' },
  { prefix: 'claude-haiku-4-5',  input: 1.00,  output: 5.00,  label: 'Claude Haiku 4.5' },
  // ── OpenAI-compatible (third-party / self-hosted) ───────────────────────────
  { prefix: 'deepseek-r1',          input: 0.55,  output: 2.19,  label: 'DeepSeek R1' },
  { prefix: 'deepseek-v3',          input: 0.27,  output: 1.10,  label: 'DeepSeek V3' },
  { prefix: 'deepseek-chat',        input: 0.14,  output: 0.28,  label: 'DeepSeek Chat' },
  { prefix: 'meta-llama/llama-3',   input: 0.18,  output: 0.18,  label: 'Llama 3' },
  { prefix: 'llama3',               input: 0.00,  output: 0.00,  label: 'Llama 3 (local)' },
  { prefix: 'llama-3',              input: 0.00,  output: 0.00,  label: 'Llama 3 (local)' },
  { prefix: 'mistral-large',        input: 2.00,  output: 6.00,  label: 'Mistral Large' },
  { prefix: 'mistral-small',        input: 0.10,  output: 0.30,  label: 'Mistral Small' },
  { prefix: 'mixtral',              input: 0.24,  output: 0.24,  label: 'Mixtral' },
  { prefix: 'mistral',              input: 0.25,  output: 0.25,  label: 'Mistral' },
  { prefix: 'qwen2.5-72b',          input: 0.23,  output: 0.40,  label: 'Qwen 2.5 72B' },
  { prefix: 'qwen2.5',              input: 0.07,  output: 0.12,  label: 'Qwen 2.5' },
  { prefix: 'gemma',                input: 0.00,  output: 0.00,  label: 'Gemma (local)' },
  { prefix: 'phi-4',                input: 0.00,  output: 0.00,  label: 'Phi-4 (local)' },
];

function lookupPricing(modelName: string) {
  if (!modelName) return null;
  const lower = modelName.toLowerCase();
  // Longest matching prefix wins (entries are ordered most-specific first)
  return TOKEN_PRICING.find((p) => lower.startsWith(p.prefix)) ?? null;
}

interface PerModelStats {
  provider: string;
  model_name: string;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  message_count: number;
}

interface TokenStats {
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  message_count: number;
  conversation_count: number;
  provider: string | null;
  model_name: string | null;
  per_model: PerModelStats[];
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function modelCost(input: number, output: number, modelName: string): number | null {
  const pricing = lookupPricing(modelName);
  if (!pricing) return null;
  return (input / 1_000_000) * pricing.input + (output / 1_000_000) * pricing.output;
}

function estimateTotalCost(stats: TokenStats): string | null {
  // Sum costs across each model's actual token counts for accuracy
  if (stats.per_model && stats.per_model.length > 0) {
    let total = 0;
    let anyPriced = false;
    for (const m of stats.per_model) {
      const c = modelCost(m.input_tokens, m.output_tokens, m.model_name);
      if (c !== null) { total += c; anyPriced = true; }
    }
    if (anyPriced) return total < 0.01 ? '<$0.01' : `$${total.toFixed(2)}`;
  }
  // Fallback: use active model price × total tokens (single-model case)
  if (!stats.model_name) return null;
  const c = modelCost(stats.input_tokens, stats.output_tokens, stats.model_name);
  if (c === null) return null;
  return c < 0.01 ? '<$0.01' : `$${c.toFixed(2)}`;
}

const PROVIDERS: Array<{
  id: 'openai' | 'anthropic' | 'openai_compatible' | 'openrouter';
  label: string;
  description: string;
  logo: string;
  logoPath: string;
  logoClass: string;
}> = [
  {
    id: 'openai',
    label: 'OpenAI',
    description: 'GPT models via OpenAI API',
    logo: 'OA',
    logoPath: '/images/ai-providers/openai.svg',
    logoClass: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    description: 'Claude models via Anthropic API',
    logo: 'AN',
    logoPath: '/images/ai-providers/anthropic.svg',
    logoClass: 'bg-orange-500/15 text-orange-700 dark:text-orange-300',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    description: 'One key, hundreds of models from every major lab',
    // No bundled logo yet — the missing-image handler below falls back to
    // this two-letter badge, same as any other provider without one.
    logo: 'OR',
    logoPath: '/images/ai-providers/openrouter.svg',
    logoClass: 'bg-violet-500/15 text-violet-700 dark:text-violet-300',
  },
  {
    id: 'openai_compatible',
    label: 'OpenAI-Compatible',
    description: 'Custom endpoint (Ollama, LiteLLM, etc.)',
    logo: 'OC',
    logoPath: '/images/ai-providers/ollama.svg',
    logoClass: 'bg-blue-500/15 text-blue-700 dark:text-blue-300',
  },
];

export default function AIConfigTab() {
  const { t } = useTranslation('settings');
  const [existing, setExisting] = useState<AIConfigData | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [tokenStats, setTokenStats] = useState<TokenStats | null>(null);
  const [statsLoading, setStatsLoading] = useState(false);
  const [testStatus, setTestStatus] = useState<'idle' | 'testing' | 'ok' | 'error'>('idle');
  const [testMessage, setTestMessage] = useState('');

  const [provider, setProvider] = useState('openai');
  const [modelName, setModelName] = useState('gpt-4o');
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  // Matches the backend's default (schemas/ai-config.ts) for a brand-new
  // config — threat modeling is analytical, not creative, so a lower
  // default favors consistent, diagram-grounded answers.
  const [temperature, setTemperature] = useState(0.3);
  const [maxTokens, setMaxTokens] = useState(4096);
  const [maxConcurrency, setMaxConcurrency] = useState('');
  const [maxQueue, setMaxQueue] = useState('');

  useEffect(() => {
    loadConfig();
    loadTokenStats();
  }, []);

  const loadTokenStats = async () => {
    try {
      setStatsLoading(true);
      const res = await aiConfigApi.tokenStats();
      setTokenStats(res.data);
    } catch {
      // silently ignore — non-critical
    } finally {
      setStatsLoading(false);
    }
  };

  // Local OpenAI-compatible servers (LM Studio, Ollama) ignore the key.
  const apiKeyOptional = provider === 'openai_compatible';

  const handleTest = async () => {
    if (!apiKey && !existing && !apiKeyOptional) {
      toast.error(t('aiConfigTab.enterApiKeyToTest'));
      return;
    }
    if (provider === 'openai_compatible' && !baseUrl) {
      toast.error(t('aiConfigTab.baseUrlRequired'));
      return;
    }
    try {
      setTestStatus('testing');
      setTestMessage('');
      await aiConfigApi.test({
        provider,
        model_name: modelName,
        api_key: apiKey || '____keep____',
        base_url: (provider === 'openai_compatible' || provider === 'openrouter') && baseUrl.trim() ? baseUrl : undefined,
        temperature,
        max_tokens: maxTokens,
      });
      setTestStatus('ok');
      setTestMessage(t('aiConfigTab.connectionSuccessful'));
    } catch (err: any) {
      setTestStatus('error');
      setTestMessage(err.response?.data?.detail || t('aiConfigTab.connectionFailed'));
    }
  };

  const loadConfig = async () => {
    try {
      setLoading(true);
      const res = await aiConfigApi.get();
      if (res.data) {
        const cfg: AIConfigData = res.data;
        setExisting(cfg);
        setProvider(cfg.provider);
        setModelName(cfg.model_name);
        setApiKey('');  // never pre-fill; user must re-enter to change
        setBaseUrl(cfg.base_url || '');
        setTemperature(cfg.temperature);
        setMaxTokens(cfg.max_tokens);
        setMaxConcurrency(cfg.max_concurrency == null ? '' : String(cfg.max_concurrency));
        setMaxQueue(cfg.max_queue == null ? '' : String(cfg.max_queue));
      }
    } catch (err: any) {
      if (err.response?.status !== 404) {
        toast.error(t('aiConfigTab.loadConfigError'));
      }
    } finally {
      setLoading(false);
    }
  };

  const handleSave = async () => {
    if (!apiKey && !existing && !apiKeyOptional) {
      toast.error(t('aiConfigTab.apiKeyRequired'));
      return;
    }
    if (provider === 'openai_compatible' && !baseUrl) {
      toast.error(t('aiConfigTab.baseUrlRequired'));
      return;
    }
    try {
      setSaving(true);
      const payload: any = {
        provider,
        model_name: modelName,
        temperature,
        max_tokens: maxTokens,
        max_concurrency: parseOptionalInt(maxConcurrency, 1, 32),
        max_queue: parseOptionalInt(maxQueue, 0, 50),
        base_url: (provider === 'openai_compatible' || provider === 'openrouter') && baseUrl.trim() ? baseUrl : undefined,
      };
      if (apiKey) payload.api_key = apiKey;

      if (existing) {
        await aiConfigApi.update(existing.id, payload);
      } else {
        await aiConfigApi.create(payload);
      }
      toast.success(t('aiConfigTab.saveSuccess'));
      setApiKey('');
      await loadConfig();
    } catch (err: any) {
      toast.error(err.response?.data?.detail || t('aiConfigTab.saveError'));
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-16">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const estimatedCost = tokenStats ? estimateTotalCost(tokenStats) : null;
  const pricingInfo = tokenStats?.model_name ? lookupPricing(tokenStats.model_name) : null;

  return (
    <div className="grid gap-6 lg:grid-cols-2 items-start">
      <Card className="border-border/60 shadow-none">
        <CardHeader className="bg-muted/30 border-b border-border/40 -mt-4 -mb-4 pt-4 pb-3">
          <CardTitle className="flex items-center gap-2 text-sm font-bold">
            <Bot className="h-4 w-4 text-primary" />
            {t('aiConfigTab.title')}
          </CardTitle>
          <CardDescription>
            {t('aiConfigTab.description')}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">

          {/* Provider */}
          <div className="space-y-2">
            <Label>{t('aiConfigTab.providerLabel')}</Label>
            <div className="grid gap-2 sm:grid-cols-3">
              {PROVIDERS.map((p) => {
                const selected = provider === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      setProvider(p.id);
                      setModelName(PROVIDER_MODELS[p.id]?.[0]?.id ?? '');
                      setTestStatus('idle');
                    }}
                    className={[
                      'rounded-lg border p-2.5 text-left transition-all',
                      'hover:border-primary/40 hover:bg-muted/30',
                      selected ? 'border-primary bg-primary/5 ring-1 ring-primary/20' : 'border-border/60',
                    ].join(' ')}
                    aria-pressed={selected}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className={`h-7 w-7 rounded-md flex items-center justify-center text-[10px] font-bold ${p.logoClass}`}>
                        <img
                          src={p.logoPath}
                          alt={`${p.label} logo`}
                          className="h-4 w-4 object-contain"
                          onError={(e) => {
                            const target = e.currentTarget;
                            target.style.display = 'none';
                            const fallback = target.nextElementSibling as HTMLElement | null;
                            if (fallback) fallback.style.display = 'inline';
                          }}
                        />
                        <span className="hidden">{p.logo}</span>
                      </div>
                      <CheckCircle2
                        className={`h-4 w-4 shrink-0 transition-opacity ${selected ? 'opacity-100 text-primary' : 'opacity-20 text-muted-foreground'}`}
                      />
                    </div>
                    <p className="mt-2 text-xs font-semibold">{p.label}</p>
                    <p className="text-[11px] text-muted-foreground leading-snug mt-0.5">{t(`aiConfigTab.providers.${p.id}.description`)}</p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Base URL (openai_compatible: required; openrouter: optional override) */}
          {(provider === 'openai_compatible' || provider === 'openrouter') && (
            <div className="space-y-2">
              <Label>
                {t('aiConfigTab.baseUrlLabel')}{' '}
                {provider === 'openrouter' && (
                  <span className="text-muted-foreground text-xs">{t('aiConfigTab.baseUrlOptionalHint')}</span>
                )}
              </Label>
              <Input
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder={provider === 'openrouter' ? t('aiConfigTab.baseUrlOpenRouterPlaceholder') : t('aiConfigTab.baseUrlPlaceholder')}
              />
              <p className="text-xs text-muted-foreground">
                {provider === 'openrouter' ? t('aiConfigTab.baseUrlOpenRouterHelp') : t('aiConfigTab.baseUrlHelp')}
              </p>
            </div>
          )}

          {/* Model */}
          <div className="space-y-2">
            <Label>{t('aiConfigTab.modelLabel')}</Label>
            {PROVIDER_MODELS[provider]?.length > 0 ? (
              <div className="grid gap-2 sm:grid-cols-3">
                {PROVIDER_MODELS[provider].map((m) => {
                  const selected = modelName === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setModelName(m.id)}
                      className={[
                        'rounded-lg border p-2.5 text-left transition-all',
                        'hover:border-primary/40 hover:bg-muted/30',
                        selected ? 'border-primary bg-primary/5 ring-1 ring-primary/20' : 'border-border/60',
                      ].join(' ')}
                      aria-pressed={selected}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-xs font-semibold leading-snug">{m.label}</p>
                        <CheckCircle2
                          className={`h-4 w-4 shrink-0 transition-opacity ${selected ? 'opacity-100 text-primary' : 'opacity-20 text-muted-foreground'}`}
                        />
                      </div>
                      <p className="mt-1 text-[11px] text-muted-foreground font-mono truncate">{m.id}</p>
                    </button>
                  );
                })}
              </div>
            ) : (
              <>
                <Input
                  value={modelName}
                  onChange={(e) => setModelName(e.target.value)}
                  placeholder={provider === 'openrouter' ? t('aiConfigTab.modelOpenRouterPlaceholder') : t('aiConfigTab.modelPlaceholder')}
                />
                {provider === 'openrouter' && (
                  <p className="text-xs text-muted-foreground">
                    <Trans
                      i18nKey="aiConfigTab.modelOpenRouterHelp"
                      t={t}
                      components={{
                        a: <a href="https://openrouter.ai/models" target="_blank" rel="noreferrer" className="underline hover:text-foreground" />,
                      }}
                    />
                  </p>
                )}
              </>
            )}
          </div>

          {/* API Key */}
          <div className="space-y-2">
            <Label>
              {t('aiConfigTab.apiKeyLabel')}{' '}
              {existing ? (
                <span className="text-muted-foreground text-xs">{t('aiConfigTab.apiKeyKeepHint')}</span>
              ) : apiKeyOptional ? (
                <span className="text-muted-foreground text-xs">{t('aiConfigTab.apiKeyOptionalHint')}</span>
              ) : null}
            </Label>
            <div className="relative">
              <Input
                type={showKey ? 'text' : 'password'}
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={existing ? existing.api_key_masked : apiKeyOptional ? t('aiConfigTab.apiKeyOptionalPlaceholder') : t('aiConfigTab.apiKeyPlaceholder')}
                className="pr-10"
              />
              <Button
                variant="ghost"
                size="icon"
                className="absolute right-1 top-1/2 -translate-y-1/2 h-7 w-7"
                onClick={() => setShowKey(!showKey)}
                type="button"
              >
                {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </Button>
            </div>
          </div>

          {/* Temperature */}
          <div className="space-y-2">
            <Label className="flex items-center justify-between">
              <span>{t('aiConfigTab.temperatureLabel')}</span>
              <span className="text-muted-foreground font-normal text-xs">{temperature.toFixed(1)}</span>
            </Label>
            <Slider
              min={0} max={2} step={0.1}
              value={[temperature]}
              onValueChange={([v]) => setTemperature(v)}
              className="w-full"
            />
            <p className="text-xs text-muted-foreground">{t('aiConfigTab.temperatureHelp')}</p>
          </div>

          {/* Max Tokens */}
          <div className="space-y-2">
            <Label>{t('aiConfigTab.maxTokensLabel')}</Label>
            <Input
              type="number"
              min={256}
              max={32000}
              value={maxTokens}
              onChange={(e) => setMaxTokens(parseInt(e.target.value) || 4096)}
            />
          </div>

          {/* Concurrency / queue — admission limits for generations */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>{t('aiConfigTab.maxConcurrencyLabel')}</Label>
              <Input
                type="number"
                min={1}
                max={32}
                value={maxConcurrency}
                placeholder={t('aiConfigTab.autoPlaceholder', { value: defaultConcurrencyFor(provider) })}
                onChange={(e) => setMaxConcurrency(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">{t('aiConfigTab.maxConcurrencyHelp')}</p>
            </div>
            <div className="space-y-2">
              <Label>{t('aiConfigTab.maxQueueLabel')}</Label>
              <Input
                type="number"
                min={0}
                max={50}
                value={maxQueue}
                placeholder={t('aiConfigTab.autoPlaceholder', { value: DEFAULT_MAX_QUEUE })}
                onChange={(e) => setMaxQueue(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">{t('aiConfigTab.maxQueueHelp')}</p>
            </div>
          </div>

          <div className="flex items-center gap-3 flex-wrap">
            <Button onClick={handleSave} disabled={saving} className="w-full sm:w-auto">
              {saving ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Save className="h-4 w-4 mr-2" />}
              {saving ? t('aiConfigTab.saving') : t('aiConfigTab.saveConfiguration')}
            </Button>
            <Button
              variant="outline"
              onClick={() => { setTestStatus('idle'); handleTest(); }}
              disabled={testStatus === 'testing'}
              className="w-full sm:w-auto"
            >
              {testStatus === 'testing'
                ? <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                : <Plug className="h-4 w-4 mr-2" />}
              {testStatus === 'testing' ? t('aiConfigTab.testing') : t('aiConfigTab.testConnection')}
            </Button>
            {testStatus === 'ok' && (
              <span className="flex items-center gap-1.5 text-sm font-medium" style={{ color: 'var(--risk-low)' }}>
                <CheckCircle2 className="h-4 w-4" />
                {testMessage}
              </span>
            )}
            {testStatus === 'error' && (
              <span className="flex items-center gap-1.5 text-sm font-medium text-destructive">
                <XCircle className="h-4 w-4" />
                {testMessage}
              </span>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Token Consumption Card */}
      <Card className="border-border/60 shadow-none">
        <CardHeader className="bg-muted/30 border-b border-border/40 -mt-4 -mb-4 pt-4 pb-3">
          <div className="flex items-center justify-between">
            <CardTitle className="flex items-center gap-2 text-sm font-bold">
              <Zap className="h-4 w-4 text-primary" />
              {t('aiConfigTab.tokenConsumption.title')}
            </CardTitle>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              onClick={loadTokenStats}
              disabled={statsLoading}
              title={t('aiConfigTab.tokenConsumption.refresh')}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${statsLoading ? 'animate-spin' : ''}`} />
            </Button>
          </div>
          <CardDescription>
            {t('aiConfigTab.tokenConsumption.description')}
            {pricingInfo && (
              <span className="ml-1">
                <Trans
                  i18nKey="aiConfigTab.tokenConsumption.costEstimateNote"
                  t={t}
                  values={{ model: pricingInfo.label, input: pricingInfo.input, output: pricingInfo.output }}
                  components={{ bold: <span className="font-medium" /> }}
                />
              </span>
            )}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {statsLoading && !tokenStats ? (
            <div className="flex items-center justify-center py-8">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            </div>
          ) : tokenStats ? (
            <div className="space-y-4">
              {/* Main stats grid */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-xl border border-border/60 px-4 py-3 space-y-1">
                  <div className="flex items-center gap-1.5 text-muted-foreground">
                    <ArrowDownToLine className="h-3.5 w-3.5" />
                    <span className="text-[11px] font-medium uppercase tracking-wide">{t('aiConfigTab.tokenConsumption.input')}</span>
                  </div>
                  <p className="text-xl font-semibold tabular-nums">{formatTokens(tokenStats.input_tokens)}</p>
                  <p className="text-[11px] text-muted-foreground">{t('aiConfigTab.tokenConsumption.tokens')}</p>
                </div>
                <div className="rounded-xl border border-border/60 px-4 py-3 space-y-1">
                  <div className="flex items-center gap-1.5 text-muted-foreground">
                    <ArrowUpFromLine className="h-3.5 w-3.5" />
                    <span className="text-[11px] font-medium uppercase tracking-wide">{t('aiConfigTab.tokenConsumption.output')}</span>
                  </div>
                  <p className="text-xl font-semibold tabular-nums">{formatTokens(tokenStats.output_tokens)}</p>
                  <p className="text-[11px] text-muted-foreground">{t('aiConfigTab.tokenConsumption.tokens')}</p>
                </div>
                <div className="rounded-xl border border-border/60 px-4 py-3 space-y-1">
                  <div className="flex items-center gap-1.5 text-muted-foreground">
                    <MessageSquare className="h-3.5 w-3.5" />
                    <span className="text-[11px] font-medium uppercase tracking-wide">{t('aiConfigTab.tokenConsumption.usage')}</span>
                  </div>
                  <p className="text-xl font-semibold tabular-nums">{tokenStats.conversation_count}</p>
                  <p className="text-[11px] text-muted-foreground">{t('aiConfigTab.tokenConsumption.aiReplies', { count: tokenStats.message_count })}</p>
                </div>
                <div className="rounded-xl border px-4 py-3 space-y-1" style={{ borderColor: 'color-mix(in srgb, var(--primary) 30%, transparent)', backgroundColor: 'color-mix(in srgb, var(--primary) 4%, transparent)' }}>
                  <div className="flex items-center gap-1.5" style={{ color: 'var(--primary)' }}>
                    <Zap className="h-3.5 w-3.5" />
                    <span className="text-[11px] font-medium uppercase tracking-wide">{t('aiConfigTab.tokenConsumption.estCost')}</span>
                  </div>
                  <p className="text-xl font-semibold tabular-nums" style={{ color: 'var(--primary)' }}>
                    {estimatedCost ?? '—'}
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    {estimatedCost ? t('aiConfigTab.tokenConsumption.usdLifetime') : t('aiConfigTab.tokenConsumption.pricingNA')}
                  </p>
                </div>
              </div>

              {/* Total bar */}
              {tokenStats.total_tokens > 0 && (tokenStats.input_tokens > 0 || tokenStats.output_tokens > 0) && (
                <div className="space-y-1.5">
                  <div className="flex justify-between text-[11px] text-muted-foreground">
                    <span>{t('aiConfigTab.tokenConsumption.inputOutputSplit')}</span>
                    <span>{t('aiConfigTab.tokenConsumption.total', { count: formatTokens(tokenStats.input_tokens + tokenStats.output_tokens) })}</span>
                  </div>
                  <div className="h-2 rounded-full overflow-hidden bg-muted flex">
                    <div
                      className="h-full rounded-l-full transition-all"
                      style={{
                        width: `${(tokenStats.input_tokens / (tokenStats.input_tokens + tokenStats.output_tokens)) * 100}%`,
                        backgroundColor: 'var(--primary)',
                      }}
                    />
                    <div
                      className="h-full rounded-r-full"
                      style={{ backgroundColor: 'color-mix(in srgb, var(--slushie-500) 70%, transparent)' }}
                    />
                  </div>
                  <div className="flex gap-4 text-[11px] text-muted-foreground">
                    <span className="flex items-center gap-1">
                      <span className="inline-block h-2 w-2 rounded-full" style={{ backgroundColor: 'var(--primary)' }} />
                      {t('aiConfigTab.tokenConsumption.input')}
                    </span>
                    <span className="flex items-center gap-1">
                      <span className="inline-block h-2 w-2 rounded-full" style={{ backgroundColor: 'color-mix(in srgb, var(--slushie-500) 70%, transparent)' }} />
                      {t('aiConfigTab.tokenConsumption.output')}
                    </span>
                  </div>
                </div>
              )}

              {/* Per-model breakdown */}
              {tokenStats.per_model && tokenStats.per_model.length > 0 && (
                <div className="space-y-2">
                  <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">{t('aiConfigTab.tokenConsumption.usageByModel')}</p>
                  <div className="rounded-xl border border-border/60 overflow-hidden divide-y divide-border/40">
                    {tokenStats.per_model.map((m) => {
                      const pricing = lookupPricing(m.model_name);
                      const cost = modelCost(m.input_tokens, m.output_tokens, m.model_name);
                      const totalUsed = tokenStats.input_tokens + tokenStats.output_tokens;
                      const modelUsed = m.input_tokens + m.output_tokens;
                      const pct = totalUsed > 0 ? Math.round((modelUsed / totalUsed) * 100) : 0;
                      return (
                        <div key={`${m.provider}-${m.model_name}`} className="flex items-center gap-3 px-4 py-2.5">
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-semibold truncate">{pricing?.label ?? m.model_name}</span>
                              <span className="text-[10px] text-muted-foreground capitalize shrink-0">{m.provider}</span>
                            </div>
                            <div className="flex items-center gap-3 mt-0.5 text-[11px] text-muted-foreground">
                              <span>{t('aiConfigTab.tokenConsumption.inTokensShort', { count: formatTokens(m.input_tokens) })}</span>
                              <span>{t('aiConfigTab.tokenConsumption.outTokensShort', { count: formatTokens(m.output_tokens) })}</span>
                              <span>{t('aiConfigTab.tokenConsumption.messageCount', { count: m.message_count })}</span>
                            </div>
                          </div>
                          <div className="text-right shrink-0 space-y-0.5">
                            <p className="text-xs font-semibold tabular-nums">{formatTokens(m.total_tokens)}</p>
                            <p className="text-[10px] text-muted-foreground">{t('aiConfigTab.tokenConsumption.percentOfTotal', { percent: pct })}</p>
                          </div>
                          {cost !== null && (
                            <div className="text-right shrink-0 min-w-[48px]">
                              <p className="text-xs font-semibold tabular-nums" style={{ color: 'var(--primary)' }}>
                                {cost < 0.01 ? '<$0.01' : `$${cost.toFixed(2)}`}
                              </p>
                              <p className="text-[10px] text-muted-foreground">{t('aiConfigTab.tokenConsumption.estimated')}</p>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {tokenStats.total_tokens === 0 && (
                <p className="text-sm text-muted-foreground text-center py-4">{t('aiConfigTab.tokenConsumption.noConversations')}</p>
              )}

              {!pricingInfo && tokenStats.model_name && (
                <p className="text-xs text-muted-foreground">
                  <Trans
                    i18nKey="aiConfigTab.tokenConsumption.noPricingData"
                    t={t}
                    values={{ model: tokenStats.model_name }}
                    components={{ badge: <Badge variant="outline" className="text-[10px] h-4 px-1.5 font-mono" /> }}
                  />
                </p>
              )}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground text-center py-4">{t('aiConfigTab.tokenConsumption.unableToLoad')}</p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
