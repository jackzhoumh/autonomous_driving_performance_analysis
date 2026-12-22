import type { Scope } from './format';

/** Implement in a trusted build when the enterprise OIDC unlock API is available. */
export interface SsoUnlockProvider {
  unlock(request: { applicationId: string; releaseId: string }, signal: AbortSignal): Promise<{
    issuer: string; subject: string; authenticatedAt: number; expiresAt: number; releaseId: string;
    /** Non-extractable AES-GCM key for this release only. */
    contentKey: CryptoKey;
  }>;
}

export interface AccessGate {
  allowed(scope: Scope): boolean;
  settings(action: () => void): void;
  onLock(listener: (scope: Scope) => void): void;
}


export function requireAccess(scope: Scope) {
  if (!window.centuryAccess.allowed(scope)) throw new DOMException('Authorization expired', 'AbortError');
}

const operations = new Map<Scope, AbortController>();
let observingLocks = false;

/** Keep asynchronous writes within the grant that admitted the operation. */
export function accessOperation(scope: Scope) {
  requireAccess(scope);
  if (!observingLocks) {
    window.centuryAccess.onLock(expired => {
      for (const [key, controller] of operations) {
        if (expired === 'page' || key === expired) {
          controller.abort();
          operations.delete(key);
        }
      }
    });
    observingLocks = true;
  }
  let controller = operations.get(scope);
  if (!controller) {
    controller = new AbortController();
    operations.set(scope, controller);
  }
  const {signal} = controller;
  return {signal, check() { signal.throwIfAborted(); requireAccess(scope); }};
}
