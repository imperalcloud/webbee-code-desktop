import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Copy, ExternalLink, RefreshCw, ShieldCheck, Smartphone, Monitor } from 'lucide-react';
import { openExternalUrl } from '../lib/bridge';
import { tx } from '../lib/i18n';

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
}> = ({ userCode, verificationUri, verificationUriComplete }) => {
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
    <div className="surface border p-4 flex flex-col items-center gap-3 text-center" data-testid="device-pairing-card">
      <div className="flex items-center gap-1.5 text-xs font-semibold text-body">
        <ShieldCheck className="h-3.5 w-3.5 text-success" />
        {tx('devicePairingCard.approve_this_sign_in_from')}
      </div>

      {!link && (
        <div role="alert" className="w-full rounded-lg border border-danger/35 bg-danger/10 p-2 text-xs text-danger">
          {tx('devicePairingCard.the_sign_in_address_is')}
        </div>
      )}

      {qr && (
        <div className="rounded-xl bg-white p-2 shadow-sm">
          <img src={qr} alt={tx('devicePairingCard.sign_in_qr_code')} width={176} height={176} />
        </div>
      )}

      <div className="flex flex-col items-center gap-1">
        <span className="text-2xs uppercase tracking-wider text-muted">{tx('devicePairingCard.confirmation_code')}</span>
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard?.writeText(userCode).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            });
          }}
          title={tx('devicePairingCard.copy_the_code')}
          className="inline-flex items-center gap-2 rounded-lg border border-hair bg-panel px-4 py-2 font-mono text-xl font-bold tracking-widest text-body hover:border-primary"
        >
          {userCode}
          <Copy className="h-3.5 w-3.5 text-muted" />
        </button>
        {copied && <span className="text-2xs text-success">{tx('devicePairingCard.copied')}</span>}
      </div>

      <ol className="w-full text-left text-xs text-muted flex flex-col gap-1.5">
        <li className="flex items-start gap-2">
          <Smartphone className="h-3.5 w-3.5 text-primary shrink-0 mt-0.5" />
          <span>{tx('devicePairingCard.point_your_phone_s_camera')}</span>
        </li>
        <li className="flex items-start gap-2">
          <Monitor className="h-3.5 w-3.5 text-primary shrink-0 mt-0.5" />
          <span>
            {tx('devicePairingCard.or_on_another_device_of')}
          </span>
        </li>
        {link && <li className="flex items-start gap-2">
          <ExternalLink className="h-3.5 w-3.5 text-primary shrink-0 mt-0.5" />
          <span>
            {tx('devicePairingCard.or_open_the_link_in')}
            <a
              href={link}
              onClick={(e) => {
                e.preventDefault();
                void openExternalUrl(link);
              }}
              className="font-medium text-primary hover:underline whitespace-nowrap"
            >
              {verificationUri}
            </a>
          </span>
        </li>}
      </ol>

      <div className="flex items-center justify-center gap-2 text-xs text-muted">
        <RefreshCw className="h-3.5 w-3.5 animate-spin text-primary" />
        <span>{tx('devicePairingCard.waiting_for_approval')}</span>
      </div>
    </div>
  );
};
