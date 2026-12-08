import { decode91 } from '../../components/security/release-payload';
import { expand } from '../../components/security/xz';
import type {StartupFailure} from '../../base/i18n/startup';
import {StartupStatus} from './startup-status';
import {digestHex} from '../../components/security/crypto-platform';
import {kdocsCspComment, maskedShellAnchor, readShellAnchor,
  type ReleaseShell} from '../../components/security/release-shell';

declare const __FEISHU_PREVIEW_POLICY__: string;
declare const __INTEGRITY_FULL__: boolean;
declare const __INTEGRITY_FEISHU__: boolean;
declare const __INTEGRITY_KDOCS__: boolean;
declare const __STARTUP_DIAGNOSTICS_DEFAULT__: boolean;

function isPolicy(node: Node | undefined): node is HTMLMetaElement {
  return node instanceof HTMLMetaElement && node.httpEquiv.toLowerCase() === 'content-security-policy';
}

function shellSnapshot(meta: HTMLMetaElement, shell: ReleaseShell): Uint8Array<ArrayBuffer> {
  const expected = meta.content;
  const help = document.getElementById('startupHelp');
  // A reader can expand the signed help before the loader gets a chance to run.
  const helpOpened = help instanceof HTMLDetailsElement && help.getAttribute('open') === '';
  try {
    meta.content = maskedShellAnchor;
    if (helpOpened) help.removeAttribute('open');
    let html = document.documentElement.outerHTML;
    if (__INTEGRITY_FEISHU__ && shell === 'feishu') {
      // The capture records host CSP attributes in name order. Preserve every name and value.
      const policy = document.head.firstChild as HTMLMetaElement;
      const ordered = document.createElement('meta');
      for (const name of policy.getAttributeNames().sort()) ordered.setAttribute(name, policy.getAttribute(name)!);
      html = html.replace(policy.outerHTML, () => ordered.outerHTML);
    }
    return new TextEncoder().encode(html);
  } finally {
    meta.content = expected;
    if (helpOpened) help.setAttribute('open', '');
  }
}

function selectCheck(): {meta: HTMLMetaElement; shell: ReleaseShell; expected: string} | 'structure' | 'unsupported' {
  const anchors = document.querySelectorAll<HTMLMetaElement>('meta[name="release-sha512"]');
  const doctype = document.doctype;
  if (anchors.length !== 1 || doctype?.name !== 'html' || doctype.publicId || doctype.systemId ||
      document.childNodes.length !== 2 || document.firstChild !== doctype) return 'structure';
  const refs = readShellAnchor(anchors[0].content);
  if (!refs) return 'structure';
  const [first, second] = Array.from(document.head.childNodes);
  let shell: ReleaseShell;
  if (__INTEGRITY_FULL__ && isPolicy(second)) shell = 'full';
  else if (__INTEGRITY_KDOCS__ && second?.nodeType === Node.COMMENT_NODE && second.nodeValue === kdocsCspComment) shell = 'kdocs';
  else if (__INTEGRITY_FEISHU__ && isPolicy(first) && first.content === __FEISHU_PREVIEW_POLICY__) shell = 'feishu';
  else return 'unsupported';
  return {meta: anchors[0], shell, expected: refs[shell]};
}

async function checkRelease() {
  const startup = new StartupStatus(__STARTUP_DIAGNOSTICS_DEFAULT__);
  let failure: StartupFailure = 'structure';
  try {
    const check = selectCheck();
    if (typeof check === 'string') { startup.fail(check); return; }
    const packet = document.getElementById('sealedRelease');
    const original = packet?.textContent;
    if (!original || !startup.panel) { startup.fail('structure'); return; }
    failure = 'digest';
    // Keep the signed page and the ciphertext from the same synchronous snapshot.
    const bytes = shellSnapshot(check.meta, check.shell);
    startup.show('verify');
    startup.readPreferences();
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    if (await digestHex('SHA-512', bytes) !== check.expected) {
      startup.fail('mismatch');
      return;
    }
    failure = 'releaseData';
    startup.show('authEntry');
    startup.showPreview(check.shell);
    const {release, gate, gateBytes, gatePackedBytes} = JSON.parse(original);
    failure = 'authResource';
    const source = await expand(decode91(gate, gatePackedBytes), gateBytes);
    const script = Object.assign(document.createElement('script'), {expand, release, shell: check.shell, startup, started: false});
    script.textContent = new TextDecoder('utf-8', { fatal: true }).decode(source);
    failure = 'authScript';
    document.body.append(script); script.remove();
    if (!script.started) startup.fail('authScript');
  } catch {
    startup.fail(failure);
  }
}
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => { void checkRelease(); }, {once: true});
} else {
  void checkRelease();
}
