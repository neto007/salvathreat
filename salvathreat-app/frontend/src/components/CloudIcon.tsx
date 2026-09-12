import { useEffect, useState, type ComponentType, type SVGProps } from 'react';
import { loadCloudIconComponent, resolveCloudIconSlug } from '@/lib/cloudIcons';

interface CloudIconProps extends SVGProps<SVGSVGElement> {
  /** Free-form technology string (e.g. "aws-lambda", "postgresql") — resolved against the known icon slugs. */
  technology?: string;
  /** Rendered when there's no match (or while loading) — pass the existing generic lucide icon here. */
  fallback: React.ReactNode;
}

type IconComponent = ComponentType<SVGProps<SVGSVGElement>>;

const componentCache = new Map<string, IconComponent | null>();

/**
 * Renders the real AWS/Azure/GCP (or common OSS) architecture icon for a
 * node's `technology` field when one resolves, falling back to the existing
 * generic type icon otherwise — never blocks rendering or throws on an
 * unrecognized/misspelled value from the AI.
 */
export function CloudIcon({ technology, fallback, ...svgProps }: CloudIconProps) {
  const slug = resolveCloudIconSlug(technology);
  const [Icon, setIcon] = useState<IconComponent | null>(slug ? (componentCache.get(slug) ?? null) : null);

  useEffect(() => {
    if (!slug) {
      setIcon(null);
      return;
    }
    if (componentCache.has(slug)) {
      setIcon(componentCache.get(slug) ?? null);
      return;
    }
    let cancelled = false;
    loadCloudIconComponent(slug)
      .then((component) => {
        const resolved = (component as IconComponent | null) ?? null;
        componentCache.set(slug, resolved);
        if (!cancelled) setIcon(resolved);
      })
      .catch(() => {
        componentCache.set(slug, null);
        if (!cancelled) setIcon(null);
      });
    return () => {
      cancelled = true;
    };
  }, [slug]);

  if (!slug || !Icon) return <>{fallback}</>;
  return <Icon {...svgProps} />;
}
