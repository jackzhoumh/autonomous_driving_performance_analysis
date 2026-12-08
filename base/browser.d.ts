import type {AccessGate} from '../components/security/access';

declare global {
  const __MASCOT_BUNDLED__: boolean;
  interface Window { readonly centuryAccess: AccessGate; }
}
