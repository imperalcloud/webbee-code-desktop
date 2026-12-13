import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Copy, ExternalLink, RefreshCw, ShieldCheck, Smartphone, Monitor } from 'lucide-react';
import { openExternalUrl } from '../lib/bridge';

/**
 * Sign in on this device from one you are already signed in on (spec section 6, owner's choice "a"): this device
 * shows a code and a QR; the other device approves it - the phone's camera on the QR, Security Center ("Connect a
 * device") with the code, or the link in a browser where the panel is open. The same device-code flow the terminal
 * uses (/v1/auth/cli/device/*) - one mechanism for every client.
 */
export function isImperalHttpsUrl(raw: string | undefined | null): boolean {
  try {
    const u = new URL(String(raw ?? ''));
    const host = u.hostname.toLowerCase();
    return u.protocol === 'https:' && (host === 'imperal.io' || host.endsWith('.imperal.io'));
  } catch {
    return false;
  }
}

export const DevicePairingCard: React.FC<{
  userCode: string;
  verificationUri: string;
  verificationUriComplete?: string;
  isRu: boolean;
}> = ({ userCode, verificationUri, verificationUriComplete, isRu }) => {
  const raw = verificationUriComplete || verificationUri;
  // zero-trust (owner 12-13): the QR and the link may only lead to our own sign-in page over https
  const link = isImperalHttpsUrl(raw) ? raw : '';
  const [qr, setQr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let stop = false;
    if (!link) {
      setQr(null);
      return;
    }
    QRCode.toDataURL(link, { margin: 1, width: 176, errorCorrectionLevel: 'M', color: { dark: '#0b0f17', light: '#ffffff' } })
      .then((url) => !stop && setQr(url))
      .catch(() => !stop && setQr(null));
    return () => {
      stop = true;
    };
  }, [link]);

  return (
    <div className="rounded-xl border border-hair bg-app p-4 flex flex-col items-center gap-3 text-center" data-testid="device-pairing-card">
      <div className="flex items-center gap-1.5 text-xs font-semibold text-body">
        <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
        {isRu ? 'Одобри вход с устройства, где ты уже вошёл' : 'Approve this sign-in from a device you are signed in on'}
      </div>

      {!link && (
        <div role="alert" className="w-full rounded-lg border border-[var(--imp-color-danger)]/35 bg-[var(--imp-color-danger)]/10 p-2 text-xs text-[var(--imp-color-danger)]">
          {isRu
            ? 'Адрес входа пришёл не от Imperal - QR и ссылку не показываю. Войди по почте и паролю.'
            : 'The sign-in address is not Imperal’s - no QR or link is shown. Sign in with email and password.'}
        </div>
      )}

      {qr && (
        <div className="rounded-xl bg-white p-2 shadow-sm">
          <img src={qr} alt={isRu ? 'QR-код для входа' : 'Sign-in QR code'} width={176} height={176} />
        </div>
      )}

      <div className="flex flex-col items-center gap-1">
        <span className="text-2xs uppercase tracking-wider text-muted">{isRu ? 'Код подтверждения' : 'Confirmation code'}</span>
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard?.writeText(userCode).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            });
          }}
          title={isRu ? 'Скопировать код' : 'Copy the code'}
          className="inline-flex items-center gap-2 rounded-lg border border-hair bg-panel px-4 py-2 font-mono text-xl font-bold tracking-widest text-body hover:border-[var(--imp-color-primary)]"
        >
          {userCode}
          <Copy className="h-3.5 w-3.5 text-muted" />
        </button>
        {copied && <span className="text-2xs text-emerald-500">{isRu ? 'Скопировано' : 'Copied'}</span>}
      </div>

      <ol className="w-full text-left text-xs text-muted flex flex-col gap-1.5">
        <li className="flex items-start gap-2">
          <Smartphone className="h-3.5 w-3.5 text-primary shrink-0 mt-0.5" />
          <span>{isRu ? 'Наведи камеру телефона на QR - откроется одобрение входа.' : 'Point your phone’s camera at the QR - the approval opens.'}</span>
        </li>
        <li className="flex items-start gap-2">
          <Monitor className="h-3.5 w-3.5 text-primary shrink-0 mt-0.5" />
          <span>
            {isRu
              ? 'Или на другом своём устройстве: Security Center → «Подключить устройство» → введи код.'
              : 'Or on another device of yours: Security Center → “Connect a device” → enter the code.'}
          </span>
        </li>
        {link && <li className="flex items-start gap-2">
          <ExternalLink className="h-3.5 w-3.5 text-primary shrink-0 mt-0.5" />
          <span>
            {isRu ? 'Или открой ссылку в браузере, где ты вошёл в панель: ' : 'Or open the link in a browser signed in to the panel: '}
            <a
              href={link}
              onClick={(e) => {
                e.preventDefault();
                void openExternalUrl(link);
              }}
              className="font-medium text-[var(--imp-color-primary,#4f86f7)] hover:underline whitespace-nowrap"
            >
              {verificationUri}
            </a>
          </span>
        </li>}
      </ol>

      <div className="flex items-center justify-center gap-2 text-xs text-muted">
        <RefreshCw className="h-3.5 w-3.5 animate-spin text-[var(--imp-color-primary,#4f86f7)]" />
        <span>{isRu ? 'Жду одобрения…' : 'Waiting for approval…'}</span>
      </div>
    </div>
  );
};
