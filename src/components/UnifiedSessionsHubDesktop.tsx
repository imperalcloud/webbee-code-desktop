import React from 'react';
import { UnifiedSessionsHub, type UnifiedSessionsHubProps } from '@imperal/ui-kit/work';
import { LocalTasksPanel, localRunningCount } from './LocalTasksPanel';
import { ServersQuickList } from './ServersQuickList';
import { RemoteControlPanel, remoteSummary } from './RemoteControlPanel';
import { AgentReplyBox } from './AgentReplyBox';
import { routeForSession, useRemoteStatus } from '../lib/remoteControl';
import { useLocalWork } from '../lib/localJobs';
import { canReleaseOnThisDevice } from '../lib/deviceRelease';

type HostFed = 'localWork' | 'remote' | 'renderRemotePanel' | 'serversPanel' | 'tasksPanel' | 'renderReplyBox';

/**
 * The Sessions hub as this desktop shows it: the presentational hub (kit-ready, owner 12-16 "one ecosystem") fed
 * with the desktop's own data - work on this computer, control from afar, servers and the agent answer box.
 */
export const UnifiedSessionsHubDesktop: React.FC<Omit<UnifiedSessionsHubProps, HostFed>> = (props) => {
  const { variant = 'popover', onManageServers, backgroundTasks = [], agents, onSelectAgent } = props;
  const work = useLocalWork(variant !== 'sheet');
  const { status: remoteStatus } = useRemoteStatus(Boolean(onManageServers), true);
  return (
    <UnifiedSessionsHub
      {...props}
      localWork={{ running: localRunningCount(work), held: work.held.length }}
      remote={{
        accountOn: Boolean(remoteStatus?.account.enabled),
        accountSummary: remoteStatus ? remoteSummary(remoteStatus.account) : null,
        routeFor: (sessionId) => {
          if (!remoteStatus?.tabs.some((t) => t.session_id === sessionId)) return null;
          const route = routeForSession(remoteStatus, sessionId);
          return route?.enabled && route.places.length ? remoteSummary(route) : null;
        },
      }}
      renderRemotePanel={(onDone) => <RemoteControlPanel compact onDone={onDone} />}
      serversPanel={onManageServers ? <ServersQuickList onManage={onManageServers} /> : null}
      tasksPanel={<LocalTasksPanel work={work} cloud={backgroundTasks} agents={agents} onOpenAgent={onSelectAgent} />}
      renderReplyBox={(sessionId) => <AgentReplyBox sessionId={sessionId} />}
      canReleaseHere={canReleaseOnThisDevice()}
    />
  );
};
