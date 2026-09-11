import { Shield, GitBranch, Brain, Users, Zap, Lock, Globe, BookOpen, ExternalLink, Star, Code2, Activity, CheckCircle2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Separator } from '@/components/ui/separator';
import { useTranslation } from 'react-i18next';

const FEATURES = [
  { icon: Brain,     key: 'aiAnalysis' },
  { icon: GitBranch, key: 'liveCollaboration' },
  { icon: BookOpen,  key: 'knowledgeBase' },
  { icon: Lock,      key: 'riskAcceptance' },
  { icon: Users,     key: 'teamSso' },
  { icon: Zap,       key: 'cicd' },
  { icon: Globe,     key: 'drawioImport' },
  { icon: Shield,    key: 'componentLibrary' },
];

const STACK = [
  { key: 'frontend', items: ['React 19', 'TypeScript', 'Vite', 'Tailwind CSS v4', 'shadcn/ui', 'ReactFlow v12'] },
  { key: 'backend',  items: ['FastAPI', 'Python 3.12', 'Pydantic-AI', 'SQLAlchemy', 'Alembic'] },
  { key: 'infra',    items: ['PostgreSQL', 'Redis', 'Docker Compose', 'Caddy (TLS)'] },
  { key: 'aiModels', items: ['GPT-5.4', 'GPT-5.4 mini', 'GPT-5.4 nano', 'Claude Sonnet 4.6', 'Claude Opus 4.7', 'Claude Haiku 4.5'] },
];


const STATS = [
  { value: '28+',  key: 'components' },
  { value: '15',   key: 'frameworks' },
  { value: '∞',    key: 'aiProposals' },
  { value: '100%', key: 'humanApproved' },
];

const RESOURCES = [
  { key: 'github',               href: 'https://github.com/OWASP/www-project-threatatlas' },
  { key: 'owaspProject',         href: 'https://owasp.org/www-project-threatatlas/' },
  { key: 'owaspThreatModeling',  href: 'https://owasp.org/www-project-threat-modeling/' },
  { key: 'owaspTop10',           href: 'https://owasp.org/www-project-top-ten/' },
  { key: 'strideMethodology',    href: 'https://learn.microsoft.com/en-us/azure/security/develop/threat-modeling-tool-threats' },
];

export default function About() {
  const { t } = useTranslation('misc');
  return (
    <div className="w-full">

      {/* ── Hero ─────────────────────────────────────────────────────────── */}
      <div className="relative overflow-hidden border-b border-border/50">
        <div className="absolute inset-0 bg-gradient-to-br from-primary/8 via-transparent to-primary/4 pointer-events-none" />
        <div className="absolute -top-24 -right-24 h-96 w-96 rounded-full bg-primary/5 blur-3xl pointer-events-none" />
        <div className="px-8 py-16 flex items-center gap-6 relative">
          <div className="flex h-20 w-20 items-center justify-center rounded-3xl bg-primary/10 border border-primary/20 shadow-lg shrink-0">
            <Shield className="h-10 w-10 text-primary" />
          </div>
          <div className="space-y-2">
            <h1 className="text-4xl font-bold tracking-tight">ThreatAtlas</h1>
            <p className="text-muted-foreground text-lg max-w-2xl leading-relaxed">
              {t('about.hero.subtitle')}
            </p>
          </div>
        </div>
      </div>

      {/* ── Stats bar ────────────────────────────────────────────────────── */}
      <div className="border-b border-border/50 bg-muted/20">
        <div className="grid grid-cols-2 sm:grid-cols-4 divide-x divide-border/50">
          {STATS.map(({ value, key }) => (
            <div key={key} className="flex flex-col items-center py-6 px-4 gap-1">
              <span className="text-3xl font-bold text-primary">{value}</span>
              <span className="text-xs text-muted-foreground font-medium tracking-wide uppercase">{t(`about.stats.${key}`)}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="px-8 py-12 space-y-14">

        {/* ── About ────────────────────────────────────────────────────── */}
        <section className="space-y-4">
          <h2 className="text-xl font-semibold flex items-center gap-2">
            <Activity className="h-5 w-5 text-primary" />
            {t('about.sections.about')}
          </h2>
          <p className="text-muted-foreground leading-relaxed">
            {t('about.aboutText.paragraph1')}
          </p>
          <p className="text-muted-foreground leading-relaxed">
            {t('about.aboutText.paragraph2')}
          </p>
        </section>

        <Separator />

        {/* ── Features ─────────────────────────────────────────────────── */}
        <section className="space-y-5">
          <h2 className="text-xl font-semibold flex items-center gap-2">
            <Star className="h-5 w-5 text-primary" />
            {t('about.sections.features')}
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            {FEATURES.map(({ icon: Icon, key }) => (
              <Card key={key} className="border-border/60 hover:border-primary/30 hover:shadow-md transition-all duration-200 group">
                <CardContent className="p-5 space-y-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 group-hover:bg-primary/15 transition-colors">
                    <Icon className="h-5 w-5 text-primary" />
                  </div>
                  <div>
                    <p className="text-sm font-semibold">{t(`about.features.${key}.title`)}</p>
                    <p className="text-xs text-muted-foreground mt-1 leading-relaxed">{t(`about.features.${key}.desc`)}</p>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        </section>

        <Separator />

        {/* ── Tech stack ───────────────────────────────────────────────── */}
        <section className="space-y-5">
          <h2 className="text-xl font-semibold flex items-center gap-2">
            <Code2 className="h-5 w-5 text-primary" />
            {t('about.sections.stack')}
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            {STACK.map(({ key, items }) => (
              <Card key={key} className="border-border/60">
                <CardContent className="p-5">
                  <p className="text-[11px] font-bold text-muted-foreground uppercase tracking-widest mb-3">{t(`about.stack.${key}`)}</p>
                  <div className="flex flex-wrap gap-1.5">
                    {items.map(item => (
                      <Badge key={item} variant="secondary" className="text-xs font-normal">{item}</Badge>
                    ))}
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        </section>

        <Separator />

        {/* ── Team & Contributors ──────────────────────────────────────── */}
        <section className="space-y-5">
          <h2 className="text-xl font-semibold flex items-center gap-2">
            <Users className="h-5 w-5 text-primary" />
            {t('about.sections.team')}
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 max-w-2xl">
            <Card className="border-border/60 hover:border-primary/30 hover:shadow-md transition-all duration-200">
              <CardContent className="p-6 flex items-center gap-4">
                <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/10 border border-primary/20 shrink-0 text-xl font-bold text-primary">
                  AY
                </div>
                <div className="min-w-0">
                  <p className="font-semibold text-sm">Ali Yazdani</p>
                  <p className="text-xs text-muted-foreground mt-0.5">{t('about.team.leaderRole')}</p>
                  <a
                    href="mailto:ali.yazdani@owasp.org"
                    className="text-xs text-primary hover:underline mt-1 inline-flex items-center gap-1"
                  >
                    ali.yazdani@owasp.org
                  </a>
                </div>
              </CardContent>
            </Card>

            <a
              href="https://github.com/OWASP/www-project-threatatlas/graphs/contributors?all=1"
              target="_blank"
              rel="noopener noreferrer"
              className="group block"
            >
              <Card className="border-border/60 hover:border-primary/30 hover:shadow-md transition-all duration-200 h-full">
                <CardContent className="p-6 flex items-center gap-4">
                  <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/10 border border-primary/20 shrink-0 text-primary">
                    <Users className="h-6 w-6" />
                  </div>
                  <div className="min-w-0">
                    <p className="font-semibold text-sm flex items-center gap-1">
                      {t('about.team.contributorsTitle')}
                      <ExternalLink className="h-3 w-3 text-muted-foreground group-hover:text-primary transition-colors" />
                    </p>
                    <p className="text-xs text-muted-foreground mt-0.5">{t('about.team.contributorsDesc')}</p>
                    <span className="text-xs text-primary group-hover:underline mt-1 inline-flex items-center gap-1">
                      {t('about.team.viewOnGithub')}
                    </span>
                  </div>
                </CardContent>
              </Card>
            </a>
          </div>
        </section>

        <Separator />

        {/* ── Resources ────────────────────────────────────────────────── */}
        <section className="space-y-4">
          <h2 className="text-xl font-semibold flex items-center gap-2">
            <Globe className="h-5 w-5 text-primary" />
            {t('about.sections.resources')}
          </h2>
          <div className="flex flex-wrap gap-3">
            {RESOURCES.map(({ key, href }) => (
              <a
                key={key}
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-1.5 text-sm px-4 py-2 rounded-lg border border-border/60 hover:border-primary/40 hover:bg-primary/5 text-muted-foreground hover:text-foreground transition-all"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                {t(`about.resources.${key}`)}
              </a>
            ))}
          </div>
        </section>

        {/* ── Footer note ──────────────────────────────────────────────── */}
        <div className="flex items-center gap-2 pt-2 text-xs text-muted-foreground">
          <CheckCircle2 className="h-3.5 w-3.5 text-primary shrink-0" />
          <span>{t('about.footerNote')}</span>
        </div>

      </div>
    </div>
  );
}
