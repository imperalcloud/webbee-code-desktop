import type { AgentMode, ModelTier } from '@imperal/ui-kit/work';
import { tx } from '../../lib/i18n';

export type CodeSlashCommand =
  | { type: 'help' }
  | { type: 'clear' }
  | { type: 'status' }
  | { type: 'cost' }
  | { type: 'new' }
  | { type: 'terminal' }
  | { type: 'diff' }
  | { type: 'mode'; value?: AgentMode; invalid?: string }
  | { type: 'model'; value?: ModelTier; invalid?: string }
  | { type: 'facts'; value?: boolean; invalid?: string }
  | { type: 'marathon'; value?: boolean; invalid?: string }
  | { type: 'rename'; name: string }
  | { type: 'unknown'; raw: string };

export interface SlashCommandSuggestion {
  cmd: string;
  usage: string;
  /** the key under codeCommands.cmd.* that holds the command's description */
  id: string;
}

/** a slash command's description in the language on screen */
export function slashCommandDesc(s: SlashCommandSuggestion): string {
  return tx(`codeCommands.cmd.${s.id}`);
}

export const CODE_SLASH_SUGGESTIONS: SlashCommandSuggestion[] = [
  { cmd: '/help', usage: '/help', id: 'help' },
  { cmd: '/mode', usage: '/mode [default|plan|autopilot]', id: 'mode' },
  { cmd: '/model', usage: '/model [auto|webbeesmart|supersmart|ultrasmart]', id: 'model' },
  { cmd: '/terminal', usage: '/terminal', id: 'terminal' },
  { cmd: '/diff', usage: '/diff', id: 'diff' },
  { cmd: '/status', usage: '/status', id: 'status' },
  { cmd: '/facts', usage: '/facts [on|off]', id: 'facts' },
  { cmd: '/marathon', usage: '/marathon [on|off]', id: 'marathon' },
  { cmd: '/cost', usage: '/cost', id: 'cost' },
  { cmd: '/new', usage: '/new', id: 'new' },
  { cmd: '/rename', usage: '/rename <title>', id: 'rename' },
  { cmd: '/clear', usage: '/clear', id: 'clear' },
];

export function parseCodeSlashCommand(input: string): CodeSlashCommand | null {
  const trimmed = input.trim();
  if (!trimmed.startsWith('/')) return null;

  const spaceIdx = trimmed.indexOf(' ');
  const cmd = (spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx)).toLowerCase();
  const arg = (spaceIdx === -1 ? '' : trimmed.slice(spaceIdx + 1)).trim();
  const argLower = arg.toLowerCase();

  switch (cmd) {
    case '/help':
      return { type: 'help' };
    case '/clear':
      return { type: 'clear' };
    case '/status':
      return { type: 'status' };
    case '/cost':
    case '/usage':
      return { type: 'cost' };
    case '/new':
      return { type: 'new' };
    case '/terminal':
    case '/pty':
    case '/shell':
      return { type: 'terminal' };
    case '/diff':
    case '/git':
      return { type: 'diff' };
    case '/mode': {
      if (!argLower) return { type: 'mode' };
      if (argLower === 'default' || argLower === 'plan' || argLower === 'autopilot') {
        return { type: 'mode', value: argLower };
      }
      return { type: 'mode', invalid: arg };
    }
    case '/model':
    case '/tier': {
      if (!argLower) return { type: 'model' };
      if (argLower === 'auto' || argLower === 'default') return { type: 'model', value: '' };
      if (argLower === 'smart' || argLower === 'webbeesmart') return { type: 'model', value: 'webbeesmart' };
      if (argLower === 'super' || argLower === 'supersmart') return { type: 'model', value: 'supersmart' };
      if (argLower === 'ultra' || argLower === 'ultrasmart') return { type: 'model', value: 'ultrasmart' };
      return { type: 'model', invalid: arg };
    }
    case '/facts': {
      if (!argLower) return { type: 'facts' };
      if (argLower === 'on' || argLower === 'true' || argLower === '1') return { type: 'facts', value: true };
      if (argLower === 'off' || argLower === 'false' || argLower === '0') return { type: 'facts', value: false };
      return { type: 'facts', invalid: arg };
    }
    case '/marathon': {
      if (!argLower) return { type: 'marathon' };
      if (argLower === 'on' || argLower === 'true' || argLower === '1') return { type: 'marathon', value: true };
      if (argLower === 'off' || argLower === 'false' || argLower === '0') return { type: 'marathon', value: false };
      return { type: 'marathon', invalid: arg };
    }
    case '/rename':
      return { type: 'rename', name: arg };
    default:
      return { type: 'unknown', raw: cmd };
  }
}

export function filterSlashSuggestions(input: string): SlashCommandSuggestion[] {
  const trimmed = input.trim();
  if (!trimmed.startsWith('/') || trimmed.includes(' ')) return [];
  const lower = trimmed.toLowerCase();
  return CODE_SLASH_SUGGESTIONS.filter((s) => s.cmd.startsWith(lower));
}

export const AGENT_MODEL_TIER_ORDER: readonly ModelTier[] = [
  '',
  'webbeesmart',
  'supersmart',
  'ultrasmart',
];

/** Tier names and colours as the terminal shows them (webbee tui.py:37-96); '' is the adaptive default. */
export const AGENT_MODEL_TIER_LOOK: Record<string, { label: string; color: string; bold: boolean }> = {
  '': { label: 'Auto', color: '#00afd7', bold: false },
  webbeesmart: { label: 'WebbeeSmart', color: '#5fd7af', bold: false },
  supersmart: { label: 'SuperSmart', color: '#5f87ff', bold: false },
  ultrasmart: { label: 'UltraSmart', color: '#ff5fd7', bold: true },
};

/** The terminal's shimmer stops per tier (webbee tui.py _TIER_GLOW): dark, base, light. Auto has none. */
export const AGENT_MODEL_TIER_GLOW: Record<string, readonly [string, string, string]> = {
  webbeesmart: ['#2f7a66', '#5fd7af', '#c8fff0'],
  supersmart: ['#33499e', '#5f87ff', '#d3e0ff'],
  ultrasmart: ['#9c2f95', '#ff5fd7', '#ffddf7'],
};

/** Mode colours as the terminal shows them (tui.py): default cyan, plan violet, autopilot amber and bold. */
export const AGENT_MODE_LOOK: Record<string, { color: string; bold: boolean }> = {
  default: { color: '#00afd7', bold: false },
  plan: { color: '#af87ff', bold: false },
  autopilot: { color: '#e8a317', bold: true },
};

/** The same modes in the kit's tones (ui-kit SegmentedControl): default info (cyan), plan accent (violet), autopilot
 * warning (amber) - the terminal's colours through the theme's tokens, never a hex of its own (owner 12-16). */
export const AGENT_MODE_TONE = { default: 'info', plan: 'accent', autopilot: 'warning' } as const;

export function agentModelTierLook(tier: ModelTier | string | null | undefined) {
  return AGENT_MODEL_TIER_LOOK[tier ?? ''] ?? { label: String(tier), color: '#00afd7', bold: false };
}

export function getNextAgentModelTier(current: ModelTier): ModelTier {
  const idx = AGENT_MODEL_TIER_ORDER.indexOf(current);
  return AGENT_MODEL_TIER_ORDER[(idx + 1) % AGENT_MODEL_TIER_ORDER.length];
}

export function isAgentModelCycleShortcut(
  e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>
): boolean {
  return (
    (e.ctrlKey || e.metaKey) &&
    !(e.ctrlKey && e.metaKey) &&
    !e.shiftKey &&
    !e.altKey &&
    e.key.toLowerCase() === 'b'
  );
}

export function handleAgentModelCycleShortcut(
  e: Pick<
    KeyboardEvent,
    'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'preventDefault' | 'stopPropagation'
  >,
  currentTier: ModelTier,
  onTierChange: (nextTier: ModelTier) => void | Promise<void>
): boolean {
  if (!isAgentModelCycleShortcut(e)) return false;
  e.preventDefault();
  e.stopPropagation();
  void onTierChange(getNextAgentModelTier(currentTier));
  return true;
}

export function formatCodeHelpMarkdown(): string {
  const header = tx('codeCommands.webbee_code_terminal_commands');
  const lines = CODE_SLASH_SUGGESTIONS.map((item) => `- \`${item.usage}\` — ${slashCommandDesc(item)}`);
  const keysHeader = tx('codeCommands.keyboard_shortcuts');
  const keys = (
    [
      ['Shift+Tab', 'codeCommands.key.cycle_consent_mode'],
      ['Ctrl+B / ⌘B', 'codeCommands.key.cycle_model_tier'],
      ['Ctrl+Shift+B / ⌘⇧B', 'codeCommands.key.send_the_command_the_agent_waits_for_to_the_background'],
      ['Ctrl+D / ⌘D', 'codeCommands.key.stop_the_agents_turn'],
      ['Ctrl+Z / ⌘Z', 'codeCommands.key.step_back_in_the_fields_text'],
      ['Ctrl+T', 'codeCommands.key.open_a_new_session_tab'],
      ['⌘J / Ctrl+J', 'codeCommands.key.toggle_embedded_local_pty_terminal'],
    ] as const
  ).map(([combo, key]) => `- \`${combo}\` — ${tx(key)}`);
  return [header, ...lines, keysHeader, ...keys].join('\n');
}
