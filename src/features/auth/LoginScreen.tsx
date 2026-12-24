import React, { useState, useEffect, useRef } from 'react';
import { AlertCircle, Eye, EyeOff, RefreshCw, ShieldCheck } from 'lucide-react';
import { api, DEFAULT_PANEL_URL, DeviceAuthResponse } from '../../lib/api';
import { isAuthRejectionError } from '../../lib/authBootstrap';
import { openExternalUrl } from '../../lib/bridge';
import { ImperalLogo } from '@imperal/ui-kit/shell';
import { UserAccount } from '@imperal/ui-kit/work';
import { DevicePairingCard } from '../../components/DevicePairingCard';
import { PortalDots } from '../../components/PortalLoader';
import { HiveAtmosphere } from '@imperal/ui-kit';
import { tx } from '../../lib/i18n';
import { lastAccount } from '../../lib/lastAccount';
import { Button, IconButton, Input } from '@imperal/ui-kit/controls';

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
  if (
    /failed to fetch|network|timeout|offline|gateway transport error|gateway request failed|\btransient:|dns|connect|certificate|tls|ssl|proxy|econn|etimedout/i.test(
      raw
    )
  )
    return tx('loginScreen.no_connection_to_imperal_check');
  return tx('loginScreen.could_not_sign_in_try');
}

/**
 * One way in, nothing to choose first (owner 12-18: "very clear, very simple, works at once"):
 *  1. the email (filled in when this computer knows it) -> Continue;
 *  2. the request goes to the person's open devices by itself: confirm there (the code, a QR for a phone);
 *  "sign in with password" stays one quiet link for when no other device is at hand.
 * A known account skips step 1: the request is on its way the moment the screen opens.
 */
type Step = 'email' | 'device' | 'password';

export const LoginScreen: React.FC<LoginScreenProps> = ({ onSuccess, notice }) => {
  const [email, setEmail] = useState(() => lastAccount());
  const [step, setStep] = useState<Step>(() => (lastAccount() ? 'device' : 'email'));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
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

  const stopDeviceFlow = () => {
    cancelledRef.current = true;
    clearPollTimer();
    setDeviceFlow(null);
    setLoading(false);
  };

  useEffect(() => {
    return () => {
      cancelledRef.current = true;
      clearPollTimer();
    };
  }, []);

  // nothing remembered yet (an earlier version kept no account): the saved sign-in on this computer still names
  // it, so the email is there without anything typed (owner 12-18)
  useEffect(() => {
    if (email) return;
    let gone = false;
    void api
      .getStoredCredentials()
      .then((saved) => {
        const known = saved?.email?.trim();
        if (!gone && known) setEmail((typed) => typed || known);
      })
      .catch(() => {});
    return () => {
      gone = true;
    };
    // once, on opening
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const startDeviceFlow = async (account: string) => {
    clearPollTimer();
    cancelledRef.current = false;
    setLoading(true);
    setError(null);
    try {
      // the account rides with the request: without it no open device of the person can be told (owner 12-18)
      // a request that never answers ends in words and a way to try again, never a QR that spins forever
      // (owner 12-18, Windows 11)
      const auth = await Promise.race([
        api.startDeviceFlow(account),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 20_000)),
      ]);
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
              await api.saveCredentialsLocally(
                res.tokens.access_token,
                res.tokens.refresh_token,
                res.tokens.expires_in
              );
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
              // Zero-Trust (imperal-auth-v2): clear credentials ONLY on confirmed 401/AuthTerminal,
              // never on transient network/5xx errors after login.
              if (isAuthRejectionError(err)) {
                await api.clearStoredCredentials().catch(() => {});
              }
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

  // a known account: the request is on its way as the screen opens - nothing to press
  useEffect(() => {
    if (step === 'device' && email.trim() && !deviceFlow) void startDeviceFlow(email.trim());
    // once, on opening
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const goTo = (next: Step) => {
    stopDeviceFlow();
    setError(null);
    setStep(next);
  };

  const handleContinue = (e: React.FormEvent) => {
    e.preventDefault();
    const account = email.trim();
    if (!account) return;
    setStep('device');
    void startDeviceFlow(account);
  };

  const handlePasswordLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    stopDeviceFlow();
    cancelledRef.current = false;
    setLoading(true);
    setError(null);

    try {
      const tokens = await api.loginPassword(email.trim(), password);
      await api.saveCredentialsLocally(
        tokens.access_token,
        tokens.refresh_token,
        tokens.expires_in,
        email.trim()
      );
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
      // Zero-Trust (imperal-auth-v2): clear credentials ONLY on confirmed 401/AuthTerminal,
      // never on transient network/5xx errors on getMe() after password login.
      if (isAuthRejectionError(err)) {
        await api.clearStoredCredentials().catch(() => {});
      }
      setPassword('');
      setError(signInErrorText(err));
    } finally {
      setLoading(false);
    }
  };

  const forgotPasswordUrl = `${DEFAULT_PANEL_URL}/forgot-password`;

  const title =
    step === 'device'
      ? tx('loginScreen.confirm_title')
      : step === 'password'
        ? tx('loginScreen.password_title')
        : tx('loginScreen.title');

  const quietLink = 'text-xs font-medium text-muted';

  return (
    <div
      data-testid="login-screen"
      data-theme="dark"
      className="imp-portal-stage relative flex min-h-[100dvh] w-screen flex-col items-center justify-center overflow-y-auto px-4 py-8"
    >
      {/* Canonical Lit Hive atmosphere (same living comb & neural packets as imperal.io) with a soft radial focus veil */}
      <HiveAtmosphere density="calm" />
      <div className="imp-portal-veil pointer-events-none fixed inset-0 z-[15]" aria-hidden="true" />
      {/* Drag region for the frameless window */}
      <div data-tauri-drag-region className="fixed inset-x-0 top-0 h-10 z-10" aria-hidden="true" />

      <div
        data-suppress-global-glow="true"
        data-theme="dark"
        className="imp-portal-card relative z-20 w-full max-w-[400px] overflow-hidden"
      >
        <div className="imp-portal-card-rim" aria-hidden="true" />

        <div className="px-7 py-8 sm:px-8">
          <div className="mb-6 flex flex-col items-center text-center">
            <div className="imp-portal-emblem mb-4">
              <ImperalLogo className="relative h-[52px] w-[52px]" title="Imperal" />
            </div>
            <h1 className="text-xl font-semibold tracking-tight text-body" data-testid="login-title">
              {title}
            </h1>
            {step !== 'email' && email.trim() && (
              <p className="mt-1.5 flex items-center justify-center gap-2 text-xs text-muted">
                <span className="truncate max-w-[220px]" data-testid="login-account">{email.trim()}</span>
                <Button variant="link" size="xs" onClick={() => goTo('email')} data-testid="login-change-account">
                  {tx('loginScreen.change_account')}
                </Button>
              </p>
            )}
          </div>

          {notice && !error && (
            <div
              role="status"
              data-testid="login-notice"
              className="mb-5 flex items-start gap-2.5 notice notice-info p-3 text-xs text-body"
            >
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
              <p className="leading-relaxed">{notice}</p>
            </div>
          )}

          {error && (
            <div role="alert" className="mb-5 flex items-start gap-2.5 notice notice-danger p-3 text-xs text-danger">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <p className="leading-relaxed">{error}</p>
            </div>
          )}

          {step === 'email' && (
            <form onSubmit={handleContinue} className="space-y-4">
              <Input
                id="imperal-login-email"
                type="email"
                autoComplete="email"
                autoFocus
                required
                aria-label={tx('loginScreen.email_label')}
                placeholder={tx('loginScreen.email_label')}
                value={email}
                maxLength={254}
                onChange={(e) => setEmail(e.target.value)}
                className="min-h-[44px] w-full"
              />
              <Button
                variant="primary"
                type="submit"
                disabled={!email.trim()}
                data-testid="login-continue-btn"
                className="text-sm w-full"
              >
                {tx('loginScreen.continue')}
              </Button>
            </form>
          )}

          {step === 'device' && (
            <div className="space-y-4">
              {deviceFlow ? (
                <DevicePairingCard
                  userCode={deviceFlow.user_code}
                  verificationUri={deviceFlow.verification_uri}
                  verificationUriComplete={deviceFlow.verification_uri_complete}
                />
              ) : loading ? (
                <div className="flex justify-center py-6">
                  <PortalDots />
                </div>
              ) : (
                <Button
                  variant="primary"
                  onClick={() => void startDeviceFlow(email.trim())}
                  data-testid="login-new-code-btn"
                  className="text-sm w-full"
                >
                  {tx('loginScreen.new_code')}
                </Button>
              )}
            </div>
          )}

          {step === 'password' && (
            <form onSubmit={handlePasswordLogin} className="space-y-4">
              {!email.trim() && (
                <Input
                  id="imperal-login-email"
                  type="email"
                  autoComplete="email"
                  required
                  aria-label={tx('loginScreen.email_label')}
                  placeholder={tx('loginScreen.email_label')}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="min-h-[44px] w-full"
                />
              )}
              <div className="relative">
                <Input
                  id="imperal-login-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  autoFocus
                  required
                  aria-label={tx('loginScreen.password_label')}
                  placeholder={tx('loginScreen.password_label')}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="min-h-[44px] w-full pl-3.5 pr-11"
                />
                <IconButton
                  size="lg"
                  onClick={() => setShowPassword((prev) => !prev)}
                  pressed={showPassword}
                  label={showPassword ? tx('loginScreen.hide_password') : tx('loginScreen.show_password')}
                  icon={showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  className="absolute right-1 top-1/2 -translate-y-1/2 text-muted"
                />
              </div>
              <Button
                variant="primary"
                type="submit"
                disabled={loading}
                data-testid="login-submit-btn"
                className="text-sm w-full"
              >
                {loading ? <RefreshCw className="h-4 w-4 animate-spin" /> : <span>{tx('loginScreen.sign_in')}</span>}
              </Button>
              <div className="flex justify-center">
                <a
                  href={forgotPasswordUrl}
                  onClick={(e) => {
                    e.preventDefault();
                    void openExternalUrl(forgotPasswordUrl);
                  }}
                  className={`${quietLink} hover:underline`}
                >
                  {tx('loginScreen.forgot_password')}
                </a>
              </div>
            </form>
          )}

          {/* the other way in: one quiet link, never a choice to make first */}
          <div className="mt-5 flex justify-center border-t divide-hairline pt-4">
            {step === 'password' ? (
              <Button variant="ghost" size="xs" className="text-muted" onClick={() => goTo(email.trim() ? 'device' : 'email')}>
                {tx('loginScreen.use_other_device')}
              </Button>
            ) : (
              <Button variant="ghost" size="xs" className="text-muted" onClick={() => goTo('password')} data-testid="login-use-password">
                {tx('loginScreen.use_password')}
              </Button>
            )}
          </div>
        </div>
      </div>

      {/* the maker, quietly at the very bottom */}
      <p className="imp-portal-footnote fixed inset-x-0 bottom-3 z-20 text-center text-2xs">© Imperal, Inc.</p>
    </div>
  );
};
