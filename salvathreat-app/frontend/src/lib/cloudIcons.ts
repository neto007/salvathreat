import { CLOUD_ICON_SLUGS } from './cloudIconSlugs';

/** "AWS Lambda", "aws_lambda", "Amazon RDS" → "aws-lambda" / "amazon-rds" tokens. */
function normalize(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function tokensOf(slug: string): string[] {
  return slug.split('-').filter(Boolean);
}

const SLUG_TOKENS: [string, string[]][] = CLOUD_ICON_SLUGS.map((slug) => [slug, tokensOf(slug)]);

/**
 * AWS service acronyms the AI is very likely to emit (per `system-prompt.ts`'s
 * own examples) but that don't share a real word-level match with their icon's
 * actual (spelled-out) filename — e.g. "ecr" shares no prefix/suffix with
 * "elastic-container-registry", so the generic fuzzy matcher below would
 * either miss it or (worse) latch onto an unrelated icon. Checked before the
 * fuzzy pass; every value here is a verified slug in `cloudIconSlugs.ts`.
 */
const ACRONYM_ALIASES: Record<string, string> = {
  'aws-elb': 'aws-elastic-load-balancing',
  'aws-alb': 'aws-elastic-load-balancing',
  'aws-nlb': 'aws-elastic-load-balancing',
  'aws-ecs': 'aws-amazon-elastic-container-service',
  'aws-ecr': 'aws-amazon-elastic-container-registry',
  'aws-eks': 'aws-amazon-elastic-kubernetes-service',
  'aws-vpc': 'aws-amazon-virtual-private-cloud',
  'aws-iam': 'aws-aws-identity-and-access-management',
  'aws-sqs': 'aws-amazon-simple-queue-service',
  'aws-sns': 'aws-amazon-simple-notification-service',
  'aws-s3': 'aws-amazon-simple-storage-service',
  'aws-kms': 'aws-aws-key-management-service',
  'aws-ebs': 'aws-amazon-elastic-block-store',
  'aws-efs': 'aws-amazon-efs',
  'aws-ssm': 'aws-aws-systems-manager',
  'aws-waf': 'aws-aws-waf',
  'aws-route53': 'aws-amazon-route-53',
  // Component-library slugs (see `component_templates.slug`) that carry an
  // extra descriptive word the fuzzy matcher can't get past on its own.
  'docker-container': 'docker',
  'kubernetes-pod': 'kubernetes',
  'okta-auth0': 'okta',
};

/** One token "matches" another if equal, or one is a whole-word prefix of the other (handles function/functions, db/database) — NOT arbitrary substring, which would wrongly match e.g. "ecr" inside "secrets". */
function tokensMatch(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length >= 3 && b.length >= 3 && (a.startsWith(b) || b.startsWith(a))) return true;
  return false;
}

const resolveCache = new Map<string, string | null>();

/**
 * Best-effort match of a free-form `technology` string (as set by the AI, or
 * typed by a user) against the ~1,600 known AWS/Azure/GCP + common OSS icon
 * slugs bundled via `@thesvg/react`. Returns the slug to import, or `null`
 * when nothing scores well enough — callers should fall back to the generic
 * node-type icon in that case, never render a broken icon.
 */
export function resolveCloudIconSlug(technology: string | undefined | null): string | null {
  if (!technology) return null;
  const norm = normalize(technology);
  if (!norm) return null;

  if (resolveCache.has(norm)) return resolveCache.get(norm) ?? null;

  let result: string | null = null;

  // Exact match first — covers the common case where the AI (or a human)
  // already typed the canonical slug (e.g. "aws-amazon-rds", "postgresql").
  if (CLOUD_ICON_SLUGS.includes(norm)) {
    result = norm;
  } else if (ACRONYM_ALIASES[norm]) {
    result = ACRONYM_ALIASES[norm];
  } else {
    const inputTokens = tokensOf(norm);
    let bestScore = 0;
    let bestSlug: string | null = null;
    for (const [slug, slugTokens] of SLUG_TOKENS) {
      let matched = 0;
      for (const it of inputTokens) {
        if (slugTokens.some((st) => tokensMatch(it, st))) matched++;
      }
      if (matched === 0) continue;
      // Require every input token to find a match — otherwise "aws-lambda"
      // could tie with an unrelated "aws-*" icon that just happens to share
      // the provider prefix. Shorter/closer slugs break ties (fewer extra tokens).
      if (matched !== inputTokens.length) continue;
      const score = matched - slugTokens.length * 0.01;
      if (score > bestScore || bestSlug === null) {
        bestScore = score;
        bestSlug = slug;
      }
    }
    result = bestSlug;
  }

  resolveCache.set(norm, result);
  return result;
}

// `import.meta.glob` is a Vite build-time macro — it needs a static, literal
// pattern (no runtime-computed slug) so Rollup can create a lazy chunk per
// matched file. We restrict it to the AWS/Azure/GCP prefixes plus the
// curated OSS list in `cloudIconSlugs.ts`, instead of every one of the
// package's 6,549 brand icons, to keep the number of generated chunks sane.
// Keys aren't guaranteed to be the bare slug (Vite's exact key format has
// varied across versions), so we derive the slug from the filename instead
// of relying on the key shape.
// `import.meta.glob` requires literal string patterns (no runtime template
// interpolation) so Rollup can statically discover the matched files.
const iconLoaders = import.meta.glob(
  [
    '../../node_modules/@thesvg/react/dist/{aws,azure,gcp}-*.js',
    '../../node_modules/@thesvg/react/dist/{docker,kubernetes,postgresql,mysql,redis,mongodb,kafka,rabbitmq,nginx,elasticsearch,terraform,grafana,prometheus,jenkins,github,gitlab,python,nodejs,java,rust,react,vue,angular,graphql,linux,ubuntu,debian,apache,memcached,cassandra,influxdb,istio,envoy,vault,consul,keycloak,auth0,okta,cloudflare,stripe,twilio,helm,ansible,openshift,rancher,traefik,vercel,netlify,supabase,firebase,heroku,digitalocean,webpack,vite,typescript,javascript,go,mqtt}.js',
  ],
) as Record<string, () => Promise<{ default: unknown }>>;

const loaderBySlug = new Map<string, () => Promise<{ default: unknown }>>();
for (const [path, loader] of Object.entries(iconLoaders)) {
  const match = /([^/]+)\.js$/.exec(path);
  if (match) loaderBySlug.set(match[1] as string, loader);
}

/** Dynamically imports the resolved icon's React component (default export). Caller handles the loading/failure states (e.g. via `React.lazy`). */
export async function loadCloudIconComponent(slug: string) {
  const loader = loaderBySlug.get(slug);
  if (!loader) return null;
  const mod = await loader();
  return mod.default;
}
