import React from 'react';
import { LayoutDashboard } from 'lucide-react';
import { ImperalLogo } from './BrandIcons';
import { RailTooltip } from './RailTooltip';
import { AppIcon } from './AppIcon';
import { tx } from '../lib/i18n';

export interface NavRailProps {
  /** the apps pinned by hand, in their order (the host resolves the account's pins against what is installed) */
  pinnedApps: Array<{ id: string; name: string }>;
  /** the pinned app open now, if any */
  activeAppId?: string | null;
  /** the Start launcher is open */
  startOpen: boolean;
  /** Start's key on this system (⌘K on a Mac, Ctrl+K elsewhere) */
  startShortcut: string;
  onHome: () => void;
  onOpenApp: (appId: string) => void;
  onToggleStart: () => void;
}

/**
 * The rail as in the Panel (owner 12-16): Home on top, then only the apps pinned by hand, Start at the bottom.
 * Presentational (kit-ready, owner 12-16 "one ecosystem"): the host says what is pinned and what each press does.
 */
export const NavRail: React.FC<NavRailProps> = ({ pinnedApps, activeAppId = null, startOpen, startShortcut, onHome, onOpenApp, onToggleStart }) => (
  <nav
    aria-label={tx('nav.section_space')}
    data-compact-sidebar="true"
    className="flex flex-col justify-between items-center h-full min-h-0 w-full gap-2 py-0.5"
  >
    <div className="flex flex-col items-center gap-2 w-full min-h-0">
      {/* Home: nothing open, the day's digest - what waits for you (Chats with no chat, project or agent open) */}
      <RailTooltip
        label={tx('desktopShellSlots.home')}
        description={tx('desktopShellSlots.your_digest_what_waits_for')}
        side="right"
      >
        <button
          type="button"
          data-testid="rail-home"
          onClick={onHome}
          aria-label={tx('desktopShellSlots.home')}
          className="flex items-center h-10 w-10 justify-center mx-auto rounded-xl text-muted hover:text-body hover:bg-card/80 border border-transparent transition-colors"
        >
          <LayoutDashboard className="h-5 w-5 text-primary" />
        </button>
      </RailTooltip>

      {/* the apps pinned by hand, as in the Panel's rail (lib/pinnedApps) */}
      {pinnedApps.length > 0 && (
        <>
          <div className="w-7 border-t divide-hairline my-0.5" />
          <div data-testid="rail-pinned-apps" className="flex flex-col items-center gap-1.5 w-full overflow-y-auto min-h-0">
            {pinnedApps.map((app) => {
              const active = activeAppId === app.id;
              return (
                <RailTooltip key={app.id} label={app.name} side="right">
                  <button
                    type="button"
                    onClick={() => onOpenApp(app.id)}
                    aria-label={app.name}
                    aria-current={active ? 'page' : undefined}
                    data-testid={`rail-pinned-${app.id}`}
                    className={`flex items-center h-10 w-10 justify-center mx-auto rounded-xl transition-colors ${
 active
 ? 'bg-primary/14 border border-primary/35 shadow-xs'
 : 'hover:bg-card/80 border border-transparent'
 }`}
                  >
                    <AppIcon appId={app.id} name={app.name} />
                  </button>
                </RailTooltip>
              );
            })}
          </div>
        </>
      )}
    </div>

    <div className="flex flex-col items-center gap-2 pt-2 border-t divide-hairline w-full">
      {/* Bottom-left START button (matches Imperal Panel with official Imperal logo; opens launcher on click or ⌘K / Ctrl+K) */}
      <RailTooltip
        label="Start"
        shortcut={startShortcut}
        description={
          tx('desktopShellSlots.installed_apps_marketplace_launcher')
        }
        side="right"
      >
        {/* the panel's Start key 1:1 (owner 12-12; imperal-panel src/components/shell/StartButton.tsx): a raised
            44 px keycap, diagonal primary gradient, lit top rim, gloss, glow on hover, lift on hover, press-in */}
        <button
          type="button"
          data-testid="sidebar-start-btn"
          onClick={onToggleStart}
          aria-expanded={startOpen}
          aria-haspopup="dialog"
          aria-label={tx('desktopShellSlots.start_open_all_apps')}
          className={`group relative flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-[14px]
 transition-all duration-200 ease-out text-on-primary
 focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2
 focus-visible:ring-primary focus-visible:ring-offset-app
 hover:-translate-y-[1.5px] hover:shadow-lg active:translate-y-0 active:scale-[0.96]
 ${startOpen ? 'brightness-110 shadow-lg ring-2 ring-primary/50' : ''}`}
          style={{
            backgroundImage:
              'linear-gradient(135deg, color-mix(in srgb, var(--imp-color-primary) 88%, white) 0%, var(--imp-color-primary) 50%, color-mix(in srgb, var(--imp-color-primary) 80%, black) 100%)',
            boxShadow: startOpen
              ? '0 0 20px color-mix(in srgb, var(--imp-color-primary) 50%, transparent), inset 0 1px 0 0 rgba(255,255,255,0.45)'
              : '0 4px 14px color-mix(in srgb, var(--imp-color-primary) 35%, transparent), inset 0 1px 0 0 rgba(255,255,255,0.3)',
            border: '1px solid rgba(255,255,255,0.18)',
          }}
        >
          <span
            aria-hidden
            className="pointer-events-none absolute -inset-1 opacity-0 blur-sm transition-opacity duration-300 group-hover:opacity-100"
            style={{ background: 'radial-gradient(circle, color-mix(in srgb, var(--imp-color-primary) 60%, white) 0%, transparent 70%)' }}
          />
          <span
            aria-hidden
            className="pointer-events-none absolute inset-0 opacity-75 transition-opacity duration-200 group-hover:opacity-100"
            style={{ background: 'radial-gradient(120% 90% at 50% -20%, rgba(255,255,255,0.45), transparent 60%)' }}
          />
          {/* the panel's mark 1:1 (imperal-panel components/brand/ImperalMark.tsx BrandLogo interactive): 28 px, a
              coin flip on hover - rotateY 180deg over 0.7 s with 3D preserved */}
          <span className="relative inline-flex transition-transform duration-700 hover:[transform:rotateY(180deg)]" style={{ transformStyle: 'preserve-3d' }}>
            <ImperalLogo className="h-7 w-7 shrink-0" title="Imperal" />
          </span>
        </button>
      </RailTooltip>
    </div>
  </nav>
);
