/**
 * The account this app was last signed in to, kept on this computer only (owner 12-18: a sign-in request must
 * reach the person's open devices by itself, with nothing typed). When the app has to sign in again, the code
 * screen names this account to the gateway, so the person's signed-in devices show the request at once.
 */
const KEY = 'webbee.last_account';

export function rememberLastAccount(email: string | null | undefined): void {
  const v = (email || '').trim();
  if (!v || v.length > 254) return;
  try {
    window.localStorage.setItem(KEY, v);
  } catch {
    // no storage: the field stays empty and the person may type it
  }
}

export function lastAccount(): string {
  try {
    return window.localStorage.getItem(KEY) || '';
  } catch {
    return '';
  }
}
