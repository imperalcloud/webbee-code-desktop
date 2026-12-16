import { useAppIconSvg } from '../lib/appIconSvg';

/**
 * The one icon of an installed app (extension), everywhere in the desktop: the rail's pins, the Start launcher and
 * the kit's app icons (ImperalUIProvider appIconRenderer). Drawn as the Panel draws it (lib/appIconSvg): the store's
 * SVG inline, coloured by the theme's text - light in the dark theme, dark in the light one (owner 12-16). The app's
 * initials when it has no icon.
 */
export function AppIcon({
  appId,
  name,
  className = 'h-8 w-8 rounded-lg bg-app border border-hair p-1 shrink-0',
  fallbackClassName = 'h-8 w-8 rounded-lg bg-primary/14 border border-primary/28 inline-flex items-center justify-center text-xs font-semibold text-primary shrink-0',
}: {
  appId: string;
  name?: string;
  className?: string;
  fallbackClassName?: string;
}) {
  const icon = useAppIconSvg(appId);
  if (icon.status === 'svg') {
    return (
      <span
        role="img"
        aria-label={name || appId}
        // the theme's text colour flows into the icon's currentColor; the markup is cleaned (lib/appIconSvg)
        className={`${className} inline-flex items-center justify-center text-body [&_svg]:w-full [&_svg]:h-full`}
        dangerouslySetInnerHTML={{ __html: icon.svg }}
      />
    );
  }
  if (icon.status === 'loading') return <span className={`${className} inline-block`} aria-hidden="true" />;
  const initials =
    (name || appId || '?')
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase() ?? '')
      .join('') || '?';
  return (
    <span className={fallbackClassName} aria-hidden="true">
      {initials}
    </span>
  );
}
