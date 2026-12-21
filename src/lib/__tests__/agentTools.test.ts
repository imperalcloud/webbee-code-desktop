import { describe, it, expect } from 'vitest';
import { versionButtonLabel } from '../../components/AppVersionChip';
import { isOwnImperalMcp } from '../../features/mcp/McpTab';
import { AGENT_TOOL_PACKAGES } from '../agentTools';

describe('the update button says what is happening now (owner 12-21)', () => {
  const base = { isReady: false, downloading: false, busy: false, note: null, actionLabel: 'Check for updates' };

  it('a download in progress shows its progress, never the earlier click note', () => {
    expect(
      versionButtonLabel({ ...base, downloading: true, note: 'Found 0.2.27 - downloading', actionLabel: 'Downloading 0.2.27 · 40%' })
    ).toBe('Downloading 0.2.27 · 40%');
  });

  it('a ready update and a check in progress win over a note', () => {
    expect(versionButtonLabel({ ...base, isReady: true, note: 'x', actionLabel: 'Restart to install 0.2.27' })).toBe(
      'Restart to install 0.2.27'
    );
    expect(versionButtonLabel({ ...base, busy: true, note: 'x', actionLabel: 'Checking…' })).toBe('Checking…');
  });

  it("the click's answer shows only while nothing happens", () => {
    expect(versionButtonLabel({ ...base, note: 'This is the latest version (0.2.26)' })).toBe(
      'This is the latest version (0.2.26)'
    );
    expect(versionButtonLabel(base)).toBe('Check for updates');
  });
});

describe("the MCP tab's own imperal-mcp", () => {
  const server = (command?: string, url?: string) =>
    ({ id: 'x', name: 'imperal-mcp', type: url ? 'sse' : 'stdio', command, url, args: [], enabled: true }) as never;

  it('is the bare imperal-mcp only', () => {
    expect(isOwnImperalMcp(server('imperal-mcp'))).toBe(true);
    expect(isOwnImperalMcp(server(' imperal-mcp '))).toBe(true);
    expect(isOwnImperalMcp(server('imperal-mcp.exe'))).toBe(true);
  });

  it("never someone's own server: a typed path, another command or a URL", () => {
    expect(isOwnImperalMcp(server('/opt/bin/imperal-mcp'))).toBe(false);
    expect(isOwnImperalMcp(server('npx'))).toBe(false);
    expect(isOwnImperalMcp(server(undefined, 'https://mcp.example.com/sse'))).toBe(false);
  });

  it('shows the three packages of the agent tools in one order', () => {
    expect([...AGENT_TOOL_PACKAGES]).toEqual(['webbee', 'imperal-mcp', 'imperal-sdk']);
  });
});
