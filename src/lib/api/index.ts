/**
 * Domain Gateway API module barrel (`src/lib/api/*`).
 *
 * Consumers may import either the facade `api` from `../api` or individual
 * domain modules directly without circular dependencies.
 */

export * from './types';
export * from './agentsApi';
export * from './authSessionsApi';
export * from './billingApi';
export * from './byollmApi';
export * from './conversationsApi';
export * from './extensionsApi';
export * from './filesApi';
export * from './sharesApi';
