import type { ConversationSummary, RoomGroup } from '@imperal/ui-kit/work';
import { tx } from './i18n';

export type CanonicalChannelKind =
  | 'agents'
  | 'desktop'
  | 'terminal'
  | 'panel'
  | 'telegram'
  | 'ios'
  | 'mobile'
  | 'automation'
  | 'room'
  | 'general';

export interface ClassifiedChannel {
  id: string;
  /** the channel's name in the language on screen (a room keeps its own name) */
  name: string;
  kind: CanonicalChannelKind;
  order: number;
}

const CHANNEL_ORDER: Record<CanonicalChannelKind, number> = {
  agents: 0,
  desktop: 1,
  terminal: 2,
  panel: 3,
  telegram: 4,
  ios: 5,
  mobile: 6,
  automation: 7,
  room: 8,
  general: 9,
};

function strVal(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

/**
 * Normalizes a raw conversation object (which may carry `surface: null` alongside
 * `primary_surface`, `kind`, `room_id`, `group_id`, etc.) into a clean canonical
 * channel classification.
 */
export function classifyConversationChannel(conv: Partial<ConversationSummary> & Record<string, unknown>): ClassifiedChannel {
  const roomId = strVal(conv.room_id) || strVal(conv.group_id) || strVal(conv.channel_id);
  const roomName = strVal(conv.room_name) || strVal(conv.group_name) || strVal(conv.channel);

  if (roomId && !roomId.startsWith('room_')) {
    const label = roomName || `Room ${roomId.slice(0, 8)}`;
    return {
      id: roomId,
      name: label,
      kind: 'room',
      order: CHANNEL_ORDER.room,
    };
  }

  if (
    roomName &&
    !['general', 'desktop', 'terminal', 'web panel', 'panel', 'telegram', 'mobile', 'automations', 'coding & terminal'].includes(
      roomName.toLowerCase()
    )
  ) {
    return {
      id: roomId || `room_${roomName.toLowerCase().replace(/\s+/g, '_')}`,
      name: roomName,
      kind: 'room',
      order: CHANNEL_ORDER.room,
    };
  }

  const surface = (strVal(conv.surface) || strVal(conv.primary_surface) || strVal(conv.source)).toLowerCase();
  const kind = (strVal(conv.kind) || strVal(conv.type)).toLowerCase();

  // an agent's own thread (an MCP session's conversation is "mcp-<user>-<tail>"): its own group, not "Other"
  // (owner 12-14: "the agents' chats and the others must be told apart")
  if (strVal(conv.id).startsWith('mcp-') || ['mcp', 'agent', 'external-agent'].includes(surface) || kind === 'mcp') {
    return {
      id: 'room_agents',
      name: tx('channelGroups.agents'),
      kind: 'agents',
      order: CHANNEL_ORDER.agents,
    };
  }

  if (kind === 'automation' || ['background', 'automation', 'cron', 'scheduler'].includes(surface)) {
    return {
      id: 'room_automations',
      name: tx('channelGroups.automations'),
      kind: 'automation',
      order: CHANNEL_ORDER.automation,
    };
  }

  if (['terminal', 'cli', 'code', 'webbee-code', 'webbee_code'].includes(surface)) {
    return {
      id: 'room_terminal',
      name: tx('channelGroups.terminal'),
      kind: 'terminal',
      order: CHANNEL_ORDER.terminal,
    };
  }

  if (['desktop', 'webbee-desktop', 'webbee_desktop', 'macos', 'windows', 'linux'].includes(surface)) {
    return {
      id: 'room_desktop',
      name: tx('channelGroups.desktop'),
      kind: 'desktop',
      order: CHANNEL_ORDER.desktop,
    };
  }

  if (['web-panel', 'web_panel', 'panel', 'web'].includes(surface)) {
    return {
      id: 'room_panel',
      name: tx('channelGroups.panel'),
      kind: 'panel',
      order: CHANNEL_ORDER.panel,
    };
  }

  if (['telegram', 'tg', 'telegram-bot'].includes(surface)) {
    return {
      id: 'room_telegram',
      name: 'Telegram',
      kind: 'telegram',
      order: CHANNEL_ORDER.telegram,
    };
  }

  if (
    surface === 'ios' ||
    surface === 'ios-phone' ||
    surface === 'ios-pad' ||
    surface === 'ios-watch' ||
    surface === 'watchos'
  ) {
    return {
      id: 'channel:ios',
      name: 'iPhone',
      kind: 'ios',
      order: CHANNEL_ORDER.ios,
    };
  }
  if (
    surface === 'android' ||
    surface === 'android-phone' ||
    surface === 'mobile'
  ) {
    return {
      id: 'channel:mobile',
      name: 'Android',
      kind: 'mobile',
      order: CHANNEL_ORDER.mobile,
    };
  }

  return {
    id: 'room_general',
    name: tx('channelGroups.other'),
    kind: 'general',
    order: CHANNEL_ORDER.general,
  };
}

/**
 * Resolves a human-friendly localized surface label for a conversation row.
 */
export function formatSurfaceLabel(conv: Partial<ConversationSummary> & Record<string, unknown>): string {
  return classifyConversationChannel(conv).name;
}

/**
 * Groups conversations into clean, consistently ordered Channel groups, preserving
 * custom rooms and separating Desktop, Terminal, Web Panel, Telegram, Mobile,
 * Automations, and General accurately even when backend payloads omit `surface`
 * in favor of `primary_surface` or `kind`.
 */
export function buildChannelGroups(
  conversations: ConversationSummary[],
  backendRooms: RoomGroup[] = []
): RoomGroup[] {
  const buckets = new Map<string, { order: number; group: RoomGroup }>();

  // Preserve custom rooms from backend even if empty
  for (const room of backendRooms) {
    if (!room?.id) continue;
    const isSynthetic =
      room.id.startsWith('room_') ||
      ['general', 'desktop', 'terminal', 'panel', 'telegram', 'mobile', 'automation', 'coding & terminal'].includes(
        (room.name || '').trim().toLowerCase()
      );
    if (!isSynthetic) {
      buckets.set(room.id, {
        order: CHANNEL_ORDER.room,
        group: {
          id: room.id,
          name: room.name || room.id,
          kind: 'room',
          conversation_count: 0,
          conversations: [],
        },
      });
    }
  }

  for (const conv of conversations) {
    const ch = classifyConversationChannel(conv as Partial<ConversationSummary> & Record<string, unknown>);
    const existing = buckets.get(ch.id);
    if (existing) {
      existing.group.conversations.push(conv);
      existing.group.conversation_count = existing.group.conversations.length;
    } else {
      buckets.set(ch.id, {
        order: ch.order,
        group: {
          id: ch.id,
          name: ch.name,
          kind: ch.kind,
          conversation_count: 1,
          conversations: [conv],
        },
      });
    }
  }

  return Array.from(buckets.values())
    .sort((a, b) => a.order - b.order || a.group.name.localeCompare(b.group.name))
    .map((entry) => entry.group);
}

/**
 * Formats a raw Imperal gateway surface string into a crisp, human-readable badge label.
 * Always displays iOS devices specifically as "iOS" (or "Apple Watch" for watchOS),
 * never as a generic "mobile" or "phone".
 */
export function formatSurfaceBadge(surface: string | null | undefined): string {
  const s = (surface || '').trim().toLowerCase();
  if (!s) return '';
  if (s === 'ios' || s === 'ios-phone' || s === 'ios-pad' || s === 'iphone' || s === 'ipad') {
    return 'iOS';
  }
  if (s === 'ios-watch' || s === 'watchos' || s === 'apple-watch') {
    return 'Apple Watch';
  }
  if (s === 'android' || s === 'android-phone') {
    return 'Android';
  }
  if (s === 'web-panel' || s === 'panel' || s === 'web') {
    return tx('channelGroups.panel');
  }
  if (s === 'desktop' || s === 'macos' || s === 'windows' || s === 'linux') {
    return tx('channelGroups.desktop');
  }
  if (s === 'telegram' || s === 'tg' || s === 'telegram-bot') {
    return 'Telegram';
  }
  if (s === 'terminal' || s === 'cli' || s === 'webbee-code' || s === 'mcp') {
    return tx('channelGroups.terminal');
  }
  return surface ? surface.trim() : '';
}

/**
 * Where a chat or a message came from, as a person says it (owner 12-12: "Telegram, Desktop, General - непонятно
 * что это"): "from Telegram", "on the desktop", "from iPhone"... A chat with no particular source says nothing ('').
 */
export function originPhrase(kind: string, roomName?: string): string {
  switch (kind) {
    case 'telegram':
      return tx('channelGroups.from_telegram');
    case 'desktop':
      return tx('channelGroups.from_the_desktop');
    case 'panel':
      return tx('channelGroups.from_the_panel');
    case 'ios':
      return tx('channelGroups.from_iphone');
    case 'mobile':
      return tx('channelGroups.from_android');
    case 'terminal':
      return tx('channelGroups.from_the_terminal');
    case 'automation':
      return tx('channelGroups.automation');
    case 'agents':
      return tx('channelGroups.an_agent_s_chat');
    case 'room':
      return roomName ? (tx('channelGroups.room', { roomName })) : '';
    default:
      return '';
  }
}

/** The tooltip that says what the source means. */
export function originHint(kind: string): string {
  const where = originPhrase(kind);
  if (!where) return tx('channelGroups.a_chat_with_no_particular');
  return tx('channelGroups.chat_started', { where });
}

/** A message's source, or '' when it is the same as the message before it (no need to repeat it each time). */
export function messageOriginPhrase(surface: string | null | undefined, prevSurface: string | null | undefined): string {
  const kind = classifyConversationChannel({ surface: surface ?? '' } as Record<string, unknown>).kind;
  const prevKind = prevSurface ? classifyConversationChannel({ surface: prevSurface } as Record<string, unknown>).kind : null;
  if (prevKind === kind) return '';
  return originPhrase(kind);
}
