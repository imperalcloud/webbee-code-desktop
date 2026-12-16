import React, { useState, useEffect, useRef } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Eye,
  EyeOff,
  ExternalLink,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { api, DEFAULT_PANEL_URL, DeviceAuthResponse } from '../../lib/api';
import { openExternalUrl } from '../../lib/bridge';
import { ImperalLogo } from '@imperal/ui-kit/shell';
import { usePlatformCapabilities } from '../mobile/platform';
import { UserAccount } from '@imperal/ui-kit/work';
import { DevicePairingCard } from '../../components/DevicePairingCard';
import { HiveAtmosphere } from '@imperal/ui-kit';
import { tx } from '../../lib/i18n';

interface LoginScreenProps {
  onSuccess: (account: UserAccount) => void;
  /** Shown above the form when the app itself asked for a fresh sign-in (e.g. an old unmarked session). */
  notice?: string | null;
}


/** A sign-in failure in plain words (owner 12-13): never a raw stack or status line. */
export function signInErrorText(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const status = /\b(401|403|429|5\d\d)\b/.exec(raw)?.[1];
  if (status === '401' || status === '403' || /invalid (credentials|email|password)|unauthori[sz]ed/i.test(raw))
    return tx('loginScreen.wrong_email_or_password');
  if (status === '429' || /too many|rate.?limit/i.test(raw))
    return tx('loginScreen.too_many_attempts_wait_a');
  if (status && status.startsWith('5'))
    return tx('loginScreen.the_sign_in_service_is');
  if (/failed to fetch|network|timeout|offline/i.test(raw))
    return tx('loginScreen.no_connection_to_imperal_check');
  return tx('loginScreen.could_not_sign_in_try');
}

export const LoginScreen: React.FC<LoginScreenProps> = ({ onSuccess, notice }) => {
  const platformCaps = usePlatformCapabilities();
  const [mode, setMode] = useState<'password' | 'device'>('password');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [deviceFlow, setDeviceFlow] = useState<DeviceAuthResponse | null>(null);

  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelledRef = useRef(false);

  const clearPollTimer = () => {
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      cancelledRef.current = true;
      clearPollTimer();
    };
  }, []);

  const handleStartDeviceFlow = async () => {
    clearPollTimer();
    cancelledRef.current = false;
    setLoading(true);
    setError(null);
    try {
      const auth = await api.startDeviceFlow();
      if (cancelledRef.current) return;
      setDeviceFlow(auth);

      const intervalSec = Math.max(auth.interval || 5, 3);
      const poll = async () => {
        if (cancelledRef.current) return;
        try {
          const res = await api.pollDeviceToken(auth.device_code, auth.code_verifier || '');
          if (cancelledRef.current) return;

          if (res.tokens) {
            // zero-trust (owner 12-13): a session exists only with a profile the cloud confirmed - never an
            // invented one; a token without it is dropped
            try {
              api.setToken(res.tokens.access_token);
              const me = await api.getMe();
              const userId =
                me.user_id ||
                me.id ||
                (me as unknown as { imperal_id?: string }).imperal_id ||
                '';
              if (!me || !me.email || !userId) throw new Error('profile not confirmed');
              await api.saveCredentialsLocally(
                res.tokens.access_token,
                res.tokens.refresh_token,
                res.tokens.expires_in,
                me.email,
                userId
              );
              onSuccess(me);
            } catch (err) {
              api.setToken('');
              setDeviceFlow(null);
              setError(signInErrorText(err));
              setLoading(false);
            }
            return;
          }

          if (res.pending) {
            const nextDelay =
              res.error === 'slow_down' ? (intervalSec + 5) * 1000 : intervalSec * 1000;
            pollTimerRef.current = setTimeout(poll, nextDelay);
            return;
          } else if (res.error) {
            setError(
              res.error === 'expired_token'
                ? tx('loginScreen.the_code_expired_show_a')
                : res.error === 'access_denied'
                  ? tx('loginScreen.sign_in_was_declined_on')
                  : signInErrorText(new Error(String(res.error)))
            );
            setDeviceFlow(null);
            setLoading(false);
          }
        } catch (err: unknown) {
          if (!cancelledRef.current) {
            setError(signInErrorText(err));
            setLoading(false);
          }
        }
      };

      pollTimerRef.current = setTimeout(poll, intervalSec * 1000);
    } catch (err: unknown) {
      setError(signInErrorText(err));
      setLoading(false);
    }
  };

  const handleModeChange = (nextMode: 'password' | 'device') => {
    clearPollTimer();
    cancelledRef.current = false;
    setMode(nextMode);
    setError(null);
    if (nextMode === 'device' && !deviceFlow) {
      void handleStartDeviceFlow();
    }
  };

  const handlePasswordLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    clearPollTimer();
    cancelledRef.current = false;
    setLoading(true);
    setError(null);

    try {
      const tokens = await api.loginPassword(email.trim(), password);
      api.setToken(tokens.access_token);
      const me = await api.getMe();
      const userId =
        me.user_id ||
        (me as unknown as { imperal_id?: string }).imperal_id ||
        me.id ||
        '';
      await api.saveCredentialsLocally(
        tokens.access_token,
        tokens.refresh_token,
        tokens.expires_in,
        email.trim(),
        userId
      );
      setPassword('');
      onSuccess(me);
    } catch (err: unknown) {
      api.setToken('');
      setPassword('');
      setError(signInErrorText(err));
    } finally {
      setLoading(false);
    }
  };

  const handleConnectLocalCli = async () => {
    clearPollTimer();
    cancelledRef.current = false;
    setLoading(true);
    setError(null);
    try {
      const creds = await api.getStoredCredentials();
      if (!creds || !creds.token) {
        throw new Error('No saved credentials found in ~/.imperal/credentials.json or OS Keychain');
      }
      api.setToken(creds.token);
      const me = await api.getMe();
      onSuccess(me);
    } catch (err: unknown) {
      api.setToken('');
      setError(
        /No saved credentials/.test(err instanceof Error ? err.message : '')
          ? tx('loginScreen.no_webbee_terminal_sign_in')
          : signInErrorText(err)
      );
    } finally {
      setLoading(false);
    }
  };

  const forgotPasswordUrl = `${DEFAULT_PANEL_URL}/forgot-password`;

  return (
    <div
      data-testid="login-screen"
      className="relative flex min-h-[100dvh] w-screen flex-col items-center justify-center overflow-y-auto px-4 py-8"
    >
      {/* the same living hive as imperal.io, from the one UI kit (owner 12-13: signing in is entering the portal) */}
      {/* calm, and a veil in front of it: the hive is the room, the card is what to do (owner 12-13: with all the
          moving text and icons "Sign in" was hard to see and got lost) */}
      <HiveAtmosphere density="calm" />
      <div className="pointer-events-none fixed inset-0 z-[15] bg-app/70" aria-hidden="true" />
      {/* Drag region for macOS frameless window on login screen */}
      <div
        data-tauri-drag-region
        className="fixed inset-x-0 top-0 h-10 z-10"
        aria-hidden="true"
      />

      <div
        data-suppress-global-glow="true"
        className="relative z-20 w-full max-w-[392px] overflow-hidden rounded-2xl border border-white/15 bg-panel/95 backdrop-blur-xl shadow-[0_24px_80px_rgba(0,0,0,0.6)]"
      >
        {/* Signature Imperal Panel top blue accent bar */}
        <div className="h-[3px] w-full bg-primary" />

        <div className="px-7 py-8 sm:px-8">
          {/* Official Imperal Logo + Panel Login Heading */}
          <div className="mb-7 flex flex-col items-center text-center">
            <div className="mb-5 flex items-center justify-center text-body">
              <ImperalLogo className="h-[64px] w-[64px]" title="Imperal Cloud" />
            </div>
            <h1 className="text-[22px] font-semibold tracking-tight text-body">
              {mode === 'password' ? 'Sign in' : tx('loginScreen.sign_in_from_another_device')}
            </h1>
            <p className="mt-1 text-[13px] text-muted">
              {tx('loginScreen.to_imperal_cloud_your_ai')}
            </p>
          </div>

          {notice && !error && (
            <div
              role="status"
              data-testid="login-notice"
              className="mb-5 flex items-start gap-2.5 rounded-xl border border-primary/35 bg-primary/10 p-3 text-xs text-body"
            >
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
              <p className="leading-relaxed">{notice}</p>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="mb-5 flex items-start gap-2.5 rounded-xl border border-danger/35 bg-danger/10 p-3 text-xs text-danger"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <p className="leading-relaxed">{error}</p>
            </div>
          )}

          {mode === 'password' ? (
            <form onSubmit={handlePasswordLogin} className="space-y-4">
              <div>
                <label
                  htmlFor="imperal-login-email"
                  className="mb-1.5 block text-xs font-medium text-muted"
                >
                  Email
                </label>
                <input
                  id="imperal-login-email"
                  type="email"
                  autoComplete="email"
                  required
                  placeholder="your@email.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="control-base min-h-[44px] w-full"
                />
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label
                    htmlFor="imperal-login-password"
                    className="block text-xs font-medium text-muted"
                  >
                    Password
                  </label>
                  <a
                    href={forgotPasswordUrl}
                    target="_blank"
                    rel="noreferrer"
                    onClick={(e) => {
                      e.preventDefault();
                      void openExternalUrl(forgotPasswordUrl);
                    }}
                    className="inline-flex min-h-[28px] items-center text-xs font-medium text-primary hover:underline"
                  >
                    Forgot your password?
                  </a>
                </div>
                <div className="relative">
                  <input
                    id="imperal-login-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    required
                    placeholder="••••••••"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="control-base min-h-[44px] w-full pl-3.5 pr-11"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-1 top-1/2 -translate-y-1/2 inline-flex h-10 w-10 items-center justify-center rounded-lg text-muted hover:text-body transition-colors"
                  >
                    {showPassword ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                data-testid="login-submit-btn"
                className="button-base button-primary border text-sm mt-2 w-full transition-opacity"
              >
                {loading ? (
                  <RefreshCw className="h-4 w-4 animate-spin" />
                ) : (
                  <span>Sign In</span>
                )}
              </button>
            </form>
          ) : (
            <div className="space-y-4">
              {!deviceFlow ? (
                <button
                  type="button"
                  onClick={handleStartDeviceFlow}
                  disabled={loading}
                  className="button-base button-primary border text-sm w-full"
                >
                  {loading ? (
                    <RefreshCw className="h-4 w-4 animate-spin" />
                  ) : (
                    <>
                      <span>{tx('loginScreen.show_a_sign_in_code')}</span>
                      <ExternalLink className="h-3.5 w-3.5" />
                    </>
                  )}
                </button>
              ) : (
                <DevicePairingCard
                  userCode={deviceFlow.user_code}
                  verificationUri={deviceFlow.verification_uri}
                  verificationUriComplete={deviceFlow.verification_uri_complete}
                />
              )}

              <button
                type="button"
                onClick={() => handleModeChange('password')}
                className="button-base button-secondary text-sm w-full"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>{tx('loginScreen.back_to_email_password')}</span>
              </button>
            </div>
          )}

          {/* Subtle desktop-native SSO helpers (quiet, preserves 1:1 panel card clarity) */}
          {!platformCaps.isMobile && mode === 'password' && (
            <div className="mt-5 flex items-center justify-between gap-2 border-t divide-hairline pt-4 text-xs">
              <button
                type="button"
                onClick={() => handleModeChange('device')}
                disabled={loading}
                className="inline-flex min-h-[32px] items-center gap-1 text-muted hover:text-body transition-colors"
              >
                <ExternalLink className="h-3 w-3" />
                <span>{tx('loginScreen.sign_in_from_another_device_2')}</span>
              </button>
              <button
                type="button"
                onClick={handleConnectLocalCli}
                disabled={loading}
                className="inline-flex min-h-[32px] items-center gap-1 text-muted hover:text-body transition-colors"
              >
                <ShieldCheck className="h-3.5 w-3.5 text-success" />
                <span>Use CLI session</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Exact Imperal Panel footer */}
      <p className="relative z-20 mt-6 text-center text-[11px] text-subtle">
        Imperal Cloud · the ICNLI AI Cloud OS · © 2026 Imperal, Inc.
      </p>
    </div>
  );
};
