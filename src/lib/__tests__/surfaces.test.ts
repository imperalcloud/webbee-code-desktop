import { describe, expect, it } from 'vitest';
import {
  GATEWAY_ACTIVITY_SURFACES,
  GATEWAY_AGENT_CATEGORIES,
  GATEWAY_CHAT_SURFACES,
  GATEWAY_CONTROL_SURFACES,
  classifyGatewayAgentCategory,
  classifySurfaceGroup,
  isAllowedActivitySurface,
  isAllowedChatSurface,
  isAllowedControlSurface,
  normalizeGatewaySurface,
} from '../surfaces';
import { classifyConversationChannel, formatSurfaceBadge } from '../channelGroups';
import { resolveAgentCategory } from '../liveAgents';
import { getClientSurface, resolveChatSurface } from '../../features/mobile/platform';

describe('Canonical Imperal Gateway Surface Contract (SSoT)', () => {
  it('matches the exact gateway allowlists for chat, activity, control, and agent categories', () => {
    expect([...GATEWAY_CHAT_SURFACES]).toEqual([
      'web-panel',
      'desktop',
      'ios',
      'ios-phone',
      'ios-ipad',
      'ios-watch',
      'watch',
      'android',
      'android-phone',
    ]);
    expect([...GATEWAY_ACTIVITY_SURFACES]).toEqual([
      'web-panel',
      'terminal',
      'telegram',
      'discord',
      'api',
      'background',
      'desktop',
      'ios',
      'ios-phone',
      'ios-ipad',
      'ios-watch',
      'android',
      'android-phone',
    ]);
    expect([...GATEWAY_CONTROL_SURFACES]).toEqual([
      'web-panel',
      'telegram',
      'desktop',
      'ios',
      'watch',
    ]);
    expect([...GATEWAY_AGENT_CATEGORIES]).toEqual([
      'mcp',
      'terminal',
      'desktop',
      'cloud',
      'shared',
    ]);
  });

  it('normalizes legacy aliases to exact canonical gateway tokens without confusion', () => {
    expect(normalizeGatewaySurface('ios-pad')).toBe('ios-ipad');
    expect(normalizeGatewaySurface('iPad')).toBe('ios-ipad');
    expect(normalizeGatewaySurface('watchos')).toBe('ios-watch');
    expect(normalizeGatewaySurface('apple-watch')).toBe('ios-watch');
    expect(normalizeGatewaySurface('watch')).toBe('watch');
    expect(normalizeGatewaySurface('webbee-desktop')).toBe('desktop');
    expect(normalizeGatewaySurface('macos')).toBe('desktop');
    expect(normalizeGatewaySurface('web_panel')).toBe('web-panel');
    expect(normalizeGatewaySurface('webbee-code')).toBe('terminal');
    expect(normalizeGatewaySurface('tg')).toBe('telegram');
    expect(normalizeGatewaySurface('cron')).toBe('background');

    expect(isAllowedChatSurface('ios-ipad')).toBe(true);
    expect(isAllowedChatSurface('ios-pad')).toBe(true);
    expect(isAllowedChatSurface('watch')).toBe(true);
    expect(isAllowedChatSurface('terminal')).toBe(false);
    expect(isAllowedActivitySurface('terminal')).toBe(true);
    expect(isAllowedActivitySurface('discord')).toBe(true);
    expect(isAllowedControlSurface('watch')).toBe(true);
    expect(isAllowedControlSurface('terminal')).toBe(false);
  });

  it('never confuses MCP agents, terminal agents, desktop, web-panel, iOS, Watch, or Android in channel classification & badges', () => {
    expect(classifySurfaceGroup('ios-ipad')).toBe('ios');
    expect(classifySurfaceGroup('ios-watch')).toBe('watch');
    expect(classifySurfaceGroup('watch')).toBe('watch');
    expect(classifySurfaceGroup('android-phone')).toBe('android');
    expect(classifySurfaceGroup('mcp')).toBe('agents');
    expect(classifySurfaceGroup('terminal')).toBe('terminal');
    expect(classifySurfaceGroup('web-panel')).toBe('panel');
    expect(classifySurfaceGroup('desktop')).toBe('desktop');
    expect(classifySurfaceGroup('background')).toBe('automation');

    expect(classifyConversationChannel({ id: 'c1', surface: 'ios-ipad' }).kind).toBe('ios');
    expect(classifyConversationChannel({ id: 'c2', surface: 'watch' }).name).toBe('Apple Watch');
    expect(classifyConversationChannel({ id: 'c3', surface: 'mcp' }).kind).toBe('agents');
    expect(classifyConversationChannel({ id: 'c4', surface: 'terminal' }).kind).toBe('terminal');

    // MCP badge must NOT be collapsed into Terminal
    expect(formatSurfaceBadge('ios-ipad')).toBe('iOS');
    expect(formatSurfaceBadge('watch')).toBe('Apple Watch');
    expect(formatSurfaceBadge('ios-watch')).toBe('Apple Watch');
    expect(formatSurfaceBadge('android-phone')).toBe('Android');
    expect(formatSurfaceBadge('discord')).toBe('Discord');
    expect(formatSurfaceBadge('api')).toBe('API');
    expect(formatSurfaceBadge('mcp')).not.toBe(formatSurfaceBadge('terminal'));
  });

  it('mirrors gateway classify_agent_session for all 5 canonical categories', () => {
    expect(classifyGatewayAgentCategory({ id: 'mcp-u1-abc', surface: 'desktop' })).toBe('mcp');
    expect(classifyGatewayAgentCategory({ id: 'coding-u1-abc', surface: 'desktop' })).toBe('desktop');
    expect(classifyGatewayAgentCategory({ id: 'coding-u1-abc', surface: 'terminal' })).toBe('terminal');
    expect(classifyGatewayAgentCategory({ id: 'marathon-u1-abc' })).toBe('terminal');
    expect(classifyGatewayAgentCategory({ id: 'conv-u1-abc', surface: 'web-panel' })).toBe('cloud');
    expect(classifyGatewayAgentCategory({ id: 'conv-u1-abc', accessKind: 'shared' })).toBe('shared');
    expect(resolveAgentCategory({ id: 'ag_1', device: { client: 'Claude Code' } })).toBe('mcp');
    expect(resolveAgentCategory({ id: 'ag_2', surface: 'desktop' })).toBe('desktop');
  });

  it('ensures client runtime surface emission always produces an allowed gateway chat surface', () => {
    expect(isAllowedChatSurface(getClientSurface())).toBe(true);
    expect(isAllowedChatSurface(resolveChatSurface('ios', true))).toBe(true);
    expect(isAllowedChatSurface(resolveChatSurface('android', true))).toBe(true);
    expect(isAllowedChatSurface(resolveChatSurface('macos', true))).toBe(true);
    expect(isAllowedChatSurface(resolveChatSurface('web', false))).toBe(true);
  });
});
