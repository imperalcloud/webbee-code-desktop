import type { AgentMode, ModelTier } from '../../types';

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
  descEn: string;
  descRu: string;
}

export const CODE_SLASH_SUGGESTIONS: SlashCommandSuggestion[] = [
  { cmd: '/help', usage: '/help', descEn: 'Show terminal commands & shortcuts', descRu: 'Показать команды и горячие клавиши' },
  { cmd: '/mode', usage: '/mode [default|plan|autopilot]', descEn: 'Switch or view consent mode', descRu: 'Переключить режим (default/plan/autopilot)' },
  { cmd: '/model', usage: '/model [auto|webbeesmart|supersmart|ultrasmart]', descEn: 'Switch or view coding brain tier', descRu: 'Выбрать уровень модели (Auto/Smart/Super/Ultra)' },
  { cmd: '/terminal', usage: '/terminal', descEn: 'Toggle embedded local PTY shell (⌘J)', descRu: 'Открыть/скрыть встроенный PTY-терминал (⌘J)' },
  { cmd: '/diff', usage: '/diff', descEn: 'Inspect git status & uncommitted diff', descRu: 'Показать git status и текущий diff проекта' },
  { cmd: '/status', usage: '/status', descEn: 'Show cwd, git branch, mode, RAM & tokens', descRu: 'Показать папку, ветку, режим, RAM и токены' },
  { cmd: '/facts', usage: '/facts [on|off]', descEn: 'Toggle kernel facts line under answers', descRu: 'Вкл/выкл строку фактов ядра под ответами' },
  { cmd: '/marathon', usage: '/marathon [on|off]', descEn: 'Toggle autonomous Marathon Mode', descRu: 'Вкл/выкл автономный Marathon Mode' },
  { cmd: '/cost', usage: '/cost', descEn: 'Show tokens & credits used in this tab', descRu: 'Показать расход токенов и кредитов в сессии' },
  { cmd: '/new', usage: '/new', descEn: 'Open a new local session tab (Ctrl+T)', descRu: 'Открыть новую вкладку сессии (Ctrl+T)' },
  { cmd: '/rename', usage: '/rename <title>', descEn: 'Rename the active session tab', descRu: 'Переименовать текущую вкладку сессии' },
  { cmd: '/clear', usage: '/clear', descEn: 'Clear current timeline and counters', descRu: 'Очистить историю и счётчики текущей вкладки' },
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

export function formatCodeHelpMarkdown(isRu: boolean): string {
  const header = isRu ? '**Команды терминала Webbee Code:**' : '**Webbee Code Terminal Commands:**';
  const lines = CODE_SLASH_SUGGESTIONS.map(
    (item) => `- \`${item.usage}\` — ${isRu ? item.descRu : item.descEn}`
  );
  const keysHeader = isRu ? '\n**Горячие клавиши:**' : '\n**Keyboard Shortcuts:**';
  const keys = isRu
    ? [
        '- `Shift+Tab` — переключить режим (`Default / Plan / Autopilot`)',
        '- `Ctrl+B / ⌘B` — переключить уровень модели',
        '- `Ctrl+Shift+B / ⌘⇧B` — отправить команду, которую ждёт агент, в фон',
        '- `Ctrl+D / ⌘D` — остановить работу агента',
        '- `Ctrl+Z / ⌘Z` — шаг назад в тексте поля',
        '- `Ctrl+T` — новая вкладка сессии',
        '- `⌘J / Ctrl+J` — открыть или скрыть встроенный PTY-терминал',
      ]
    : [
        '- `Shift+Tab` — cycle consent mode (`Default / Plan / Autopilot`)',
        '- `Ctrl+B / ⌘B` — cycle model tier',
        '- `Ctrl+Shift+B / ⌘⇧B` — send the command the agent waits for to the background',
        '- `Ctrl+D / ⌘D` — stop the agent\'s turn',
        '- `Ctrl+Z / ⌘Z` — step back in the field\'s text',
        '- `Ctrl+T` — open a new session tab',
        '- `⌘J / Ctrl+J` — toggle embedded local PTY terminal',
      ];
  return [header, ...lines, keysHeader, ...keys].join('\n');
}
