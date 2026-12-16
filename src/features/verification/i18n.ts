import type { ResolvedLocale } from '../../lib/ui-helpers';
import { textGroup } from '../../lib/i18n';

export interface VerificationCopy {
  title: string;
  subtitle: string;
  previewBadge: string;
  allClear: string;
  lastUpdated: string;
  refresh: string;
  refreshing: string;
  authRequiredTitle: string;
  authRequiredMessage: string;
  kpi: {
    pendingApprovals: string;
    activeDevices: string;
    liveAgents: string;
  };
  tabs: {
    all: string;
    approvals: string;
    device: string;
    sessions: string;
    agents: string;
  };
  approvals: {
    title: string;
    subtitle: string;
    emptyTitle: string;
    emptyDesc: string;
    moneyBannerTitle: string;
    moneyBannerDesc: string;
    openPanelBtn: string;
    approvedOk: string;
    rejectedOk: string;
    panelOnlyError: string;
    alreadyResolved: string;
  };
  device: {
    title: string;
    subtitle: string;
    inputLabel: string;
    inputPlaceholder: string;
    approveBtn: string;
    approvingBtn: string;
    denyBtn: string;
    denyingBtn: string;
    helperText: string;
    invalidCode: string;
    successTitle: string;
    successDesc: string;
    deniedTitle: string;
    deniedDesc: string;
    denyUnavailable: string;
  };
  sessions: {
    title: string;
    subtitle: string;
    emptyTitle: string;
    emptyDesc: string;
    unknownDevice: string;
    currentBadge: string;
    lastActive: string;
    revokeBtn: string;
    confirmRevokeBtn: string;
    revokeOthersBtn: string;
    confirmRevokeOthersBtn: string;
    cancelBtn: string;
    revokedOk: string;
    revokedOthersOk: string;
  };
  agents: {
    title: string;
    subtitle: string;
    roomsLabel: string;
    emptyTitle: string;
    emptyDescription: string;
    stateWork: string;
    stateWait: string;
    stateFail: string;
    stateIdle: string;
    needsLabel: string;
  };
}

// The texts live in the language files (src/locales, keys "verification.*"), so a new language file gives this
// centre its texts too; a key a language lacks is shown in English.
export function getVerificationCopy(locale: ResolvedLocale): VerificationCopy {
  return textGroup<VerificationCopy>(locale, 'verification.');
}
