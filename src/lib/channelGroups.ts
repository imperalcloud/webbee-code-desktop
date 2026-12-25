import type { ConversationSummary, RoomGroup } from '@imperal/ui-kit/work';
import { tx } from './i18n';
import { classifySurfaceGroup, normalizeGatewaySurface } from './surfaces';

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

  const rawSurface = strVal(conv.surface) || strVal(conv.primary_surface) || strVal(conv.source);
  const rawKind = strVal(conv.kind) || strVal(conv.type);
  const group = classifySurfaceGroup(rawSurface, {
    conversationId: strVal(conv.id),
    kind: rawKind,
  });

  // an agent's own thread (an MCP session's conversation is "mcp-<user>-<tail>"): its own group, not "Other"
  // (owner 12-14: "the agents' chats and the others must be told apart")
  switch (group) {
    case 'agents':
      return {
        id: 'room_agents',
        name: tx('channelGroups.agents'),
        kind: 'agents',
        order: CHANNEL_ORDER.agents,
      };
    case 'automation':
      return {
        id: 'room_automations',
        name: tx('channelGroups.automations'),
        kind: 'automation',
        order: CHANNEL_ORDER.automation,
      };
    case 'terminal':
      return {
        id: 'room_terminal',
        name: tx('channelGroups.terminal'),
        kind: 'terminal',
        order: CHANNEL_ORDER.terminal,
      };
    case 'desktop':
      return {
        id: 'room_desktop',
        name: tx('channelGroups.desktop'),
        kind: 'desktop',
        order: CHANNEL_ORDER.desktop,
      };
    case 'panel':
      return {
        id: 'room_panel',
        name: tx('channelGroups.panel'),
        kind: 'panel',
        order: CHANNEL_ORDER.panel,
      };
    case 'telegram':
      return {
        id: 'room_telegram',
        name: 'Telegram',
        kind: 'telegram',
        order: CHANNEL_ORDER.telegram,
      };
    case 'ios':
    case 'watch':
      return {
        id: 'channel:ios',
        name: group === 'watch' ? 'Apple Watch' : 'iPhone',
        kind: 'ios',
        order: CHANNEL_ORDER.ios,
      };
    case 'android':
      return {
        id: 'channel:mobile',
        name: 'Android',
        kind: 'mobile',
        order: CHANNEL_ORDER.mobile,
      };
    default:
      return {
        id: 'room_general',
        name: tx('channelGroups.other'),
        kind: 'general',
        order: CHANNEL_ORDER.general,
      };
  }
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
  const norm = normalizeGatewaySurface(surface);
  if (!norm) return '';
  if (norm === 'ios' || norm === 'ios-phone' || norm === 'ios-ipad') {
    return 'iOS';
  }
  if (norm === 'ios-watch' || norm === 'watch') {
    return 'Apple Watch';
  }
  if (norm === 'android' || norm === 'android-phone') {
    return 'Android';
  }
  if (norm === 'web-panel') {
    return tx('channelGroups.panel');
  }
  if (norm === 'desktop') {
    return tx('channelGroups.desktop');
  }
  if (norm === 'telegram') {
    return 'Telegram';
  }
  if (norm === 'mcp') {
    return tx('channelGroups.agents');
  }
  if (norm === 'terminal') {
    return tx('channelGroups.terminal');
  }
  if (norm === 'background') {
    return tx('channelGroups.automations');
  }
  if (norm === 'discord') {
    return 'Discord';
  }
  if (norm === 'api') {
    return 'API';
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
