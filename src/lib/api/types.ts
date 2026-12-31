/**
 * Shared transport & domain contract types for modular `src/lib/api/*` clients.
 */

export type ApiRequestOptions = RequestInit & { silent?: boolean };

export type ApiRequester = <T = unknown>(
  path: string,
  options?: ApiRequestOptions
) => Promise<T>;

export interface ApiErrorLike {
  status: number;
  detail: string;
  errorCode?: string;
}

export type IsDoorMissingFn = (err: ApiErrorLike) => boolean;
