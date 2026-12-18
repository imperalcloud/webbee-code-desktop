import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Copy, RefreshCw } from 'lucide-react';
import { Button } from '@imperal/ui-kit/controls';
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
    <div className="flex flex-col items-center gap-3 text-center" data-testid="device-pairing-card">
      {!link && (
        <div role="alert" className="w-full notice notice-danger p-2 text-xs text-danger">
          {tx('devicePairingCard.the_sign_in_address_is')}
        </div>
      )}

      {qr && (
        <div className="rounded-xl bg-white p-2 shadow-sm">
          <img src={qr} alt={tx('devicePairingCard.sign_in_qr_code')} width={132} height={132} />
        </div>
      )}

      <div className="flex flex-col items-center gap-1">
        <span className="text-2xs uppercase tracking-wider text-muted">{tx('devicePairingCard.confirmation_code')}</span>
        <Button
          size="lg"
          onClick={() => {
            void navigator.clipboard?.writeText(userCode).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            });
          }}
          title={tx('devicePairingCard.copy_the_code')}
          className="font-mono text-xl font-bold tracking-widest"
          trailing={<Copy className="h-3.5 w-3.5 text-muted" />}
        >
          {userCode}
        </Button>
        {copied && <span className="text-2xs text-success">{tx('devicePairingCard.copied')}</span>}
      </div>

      {/* one line, no steps to read (owner 12-18): the request is already on the person's open devices */}
      <p className="text-xs leading-relaxed text-muted">{tx('devicePairingCard.hint')}</p>

      <div className="flex items-center justify-center gap-2 text-xs text-muted">
        <RefreshCw className="h-3.5 w-3.5 animate-spin text-primary" />
        <span>{tx('devicePairingCard.waiting_for_approval')}</span>
      </div>
    </div>
  );
};
