import {createAccessForm} from './access-form';
import {reactRuntime} from './react-runtime';
import { decryptWorkspace, resourceCipher, decryptSealedSection, emptyPasswordMaterial, fromBase64, matchesCredential, passwordMaterial, unwrapContentKey, validRelease, type BusinessPayload, type Bytes, type Release, type Scope } from '../../components/security/format';
import { GrantStore, newGrant, validGrant, type Grant } from '../../components/security/grants';
import type { AccessGate } from '../../components/security/access';
import product from '../../base/i18n/product.json';
import {normalizeAppearance, SettingsCache} from '../common/settings-cache';
import {authCrypto, clearContentKey, type ContentKey} from '../../components/security/auth-crypto';
import type {ReleaseShell} from '../../components/security/release-shell';
import {shellNotice} from '../../base/i18n/release-shell';
import type {StartupFailure} from '../../base/i18n/startup';
import type {StartupStatus} from './startup-status';

import { readMascotPanel, readModelPack, type Expand } from '../../components/security/release-payload';
import type { MascotVaultBridge } from '../webui/mascot/protocol';
declare const __ACCESS_FORM__: string;
declare const __ACCESS_STYLE__: string;
const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const scopes = ['page', 'settings'] as const;
const checkpointMs = 60_000;
const copy = {
  'zh-CN': { product: product['zh-CN'], page: '解锁分析网页', settings: '解锁设置', pageLabel: '网页密码', settingsLabel: '设置密码',
    hint: '本次验证在此浏览器中最长有效 7 天。', memoryHint: '本次验证仅在当前页面有效，最长 7 天。刷新或重新打开网页后需再次输入密码。', submit: '解锁', busy: '正在验证…', cancel: '取消', wrong: '密码不正确，请重新输入。',
    empty: '请输入密码。', language: '语言' },
  en: { product: product.en, page: 'Unlock analysis', settings: 'Unlock settings', pageLabel: 'Page password', settingsLabel: 'Settings password',
    hint: 'Verification lasts up to 7 days in this browser.', memoryHint: 'Verification lasts up to 7 days on this page. Enter the password again after refreshing or reopening it.', submit: 'Unlock', busy: 'Verifying…', cancel: 'Cancel', wrong: 'Incorrect password. Try again.',
    empty: 'Enter a password.', language: 'Language' },
};

interface ActiveGrant { grant: Grant; monotonicEnd: number; lastSave: number; }

class GateFailure extends Error {
  constructor(readonly code: StartupFailure) { super(code); }
}

class PasswordGate {
  private readonly preferences = new SettingsCache();
  private vault?: GrantStore;
  private readonly passwordless = new Set<Scope>();
  private readonly grants = new Map<Scope, ActiveGrant>();
  private readonly listeners = new Set<(scope: Scope) => void>();
  private readonly dialog = element<HTMLDialogElement>('accessDialog');
  private readonly renderPrompt = createAccessForm(this.dialog);
  private readonly host = element('businessHost');
  private pendingSettings?: () => void;
  private prompt?: Scope;
  private generation = 0;
  private working = false;
  private failed = false;
  private mounted = false;
  private contentKey?: ContentKey;
  private readonly resourceCache = new Map<string, Promise<Blob>>();
  private timer?: ReturnType<typeof setTimeout>;
  private lastWall = Date.now();
  private locale: keyof typeof copy = 'zh-CN';
  private error?: 'wrong' | 'empty';

  constructor(private release: Release, private expand: Expand, private shell: ReleaseShell,
    private startup: StartupStatus) {
    this.dialog.addEventListener('cancel', event => { event.preventDefault(); this.dismissSettings(); });
    for (const name of ['keydown', 'drop', 'dragover']) this.dialog.addEventListener(name, event => event.stopPropagation());
    for (const name of ['click', 'submit', 'keydown', 'input', 'change', 'drop', 'dragover', 'pointerdown', 'wheel']) {
      window.addEventListener(name, event => {
        if (event.target instanceof Node && this.dialog.contains(event.target)) return;
        const settings = event.target instanceof Element && !!event.target.closest('#settingsDialog, #profileFile, #logFloat');
        if (this.allowed(settings ? 'settings' : 'page')) return;
        event.preventDefault(); event.stopImmediatePropagation();
      }, { capture: true, passive: false });
    }
    for (const name of ['focus', 'pageshow', 'pagehide']) window.addEventListener(name, () => this.check(true));
    document.addEventListener('visibilitychange', () => this.check(true));
    const bridge: AccessGate = {
      allowed: scope => this.allowed(scope),
      settings: action => {
        if (!this.allowed('page')) return;
        if (this.allowed('settings')) action();
        else { this.pendingSettings = action; this.display(); }
      },
      onLock: listener => { this.listeners.add(listener); },
    };
    Object.defineProperty(window, 'centuryAccess', { value: Object.freeze(bridge) });
  }

  async start() {
    await this.preferences.restore({appearance: normalizeAppearance});
    const saved = this.preferences.read('appearance');
    this.locale = saved?.locale === 'en' ? 'en' : 'zh-CN';
    this.startup.restoreAppearance(this.locale, saved?.startupDiagnostics);
    document.documentElement.dataset.theme = saved?.theme === 'dark' ? 'dark' : 'light';
    const {subtle} = await authCrypto();
    if (subtle && scopes.some(scope => !this.release.credentials[scope].passwordless)) {
      this.vault = new GrantStore(subtle);
    }
    const generation = this.generation;
    try {
      const [payload] = await Promise.all(scopes.map(scope => this.initializeScope(scope)));
      if (generation !== this.generation || this.failed) return;
      if (payload && this.allowed('page')) await this.mount(payload);
    } catch (reason) {
      if (generation === this.generation) this.fail(reason);
      return;
    }
    if (generation !== this.generation || this.failed) return;
    this.display();
    this.arm();
  }

  private async openPageResources(material: Bytes) {
    if (!this.mounted) {
      this.startup.show('resources');
      if (this.prompt) this.text();
    }
    let key: ContentKey | undefined;
    try {
      key = await unwrapContentKey(this.release, material);
      const payload = this.mounted ? undefined : await decryptWorkspace(this.release, key, this.expand);
      return {key, payload};
    } catch {
      clearContentKey(key);
      throw new GateFailure('resources');
    }
  }

  private async initializeScope(scope: Scope) {
    const generation = this.generation;
    const record = this.release.credentials[scope];
    let material: Bytes;
    if (record.passwordless === true) {
      material = await emptyPasswordMaterial(scope, record);
      if (this.failed || generation !== this.generation) { material.fill(0); return; }
      this.passwordless.add(scope);
    } else {
      const grant = await this.vault?.restore(scope, record);
      if (!grant || this.failed || generation !== this.generation) return;
      this.activate(grant);
      if (scope !== 'page' || !this.grants.has(scope)) return;
      material = fromBase64(grant.material);
    }
    let key: ContentKey | undefined;
    try {
      if (scope !== 'page') return;
      const opened = await this.openPageResources(material);
      key = opened.key;
      if ((this.release.mascot || this.release.resources) && this.allowed('page') && generation === this.generation) this.setContentKey(key);
      return opened.payload;
    } finally {
      if (key !== this.contentKey) clearContentKey(key);
      material.fill(0);
    }
  }

  private hasAccess(scope: Scope) { return this.passwordless.has(scope) || this.grants.has(scope); }

  private activate(grant: Grant) {
    const now = Date.now();
    if (!validGrant(grant, grant.scope, this.release.credentials[grant.scope], now)) return;
    this.grants.set(grant.scope, { grant, monotonicEnd: performance.now() + grant.expiresAt - now, lastSave: grant.seenAt });
  }

  private check(checkpoint = false) {
    if (this.failed) return;
    const now = Date.now(), mono = performance.now(), rolledBack = now < this.lastWall;
    this.lastWall = now;
    const expired: Scope[] = [];
    for (const [scope, active] of this.grants) {
      const grant = active.grant;
      if (rolledBack || !validGrant(grant, scope, this.release.credentials[scope], now) || mono >= active.monotonicEnd) {
        this.grants.delete(scope);
        if (scope === 'page') this.setContentKey();
        void this.vault?.forget(scope, grant.credential, grant.id);
        expired.push(scope);
      } else if (checkpoint || now - active.lastSave >= checkpointMs) {
        grant.seenAt = active.lastSave = now;
        void this.vault?.save({ ...grant }, false);
      }
    }
    if (!expired.length) return;
    const settings = element<HTMLDialogElement>('settingsDialog');
    if (settings?.open) {
      settings.close();
      this.pendingSettings = () => { if (!settings.open) settings.showModal(); };
    }
    if (expired.includes('page')) {
      this.generation++;
      this.working = false;
      this.error = undefined;
    }
    if (expired.includes('page') || this.mounted || this.prompt) this.display();
    for (const scope of expired) for (const listener of this.listeners) listener(scope);
    this.arm();
  }

  private allowed(scope: Scope) {
    this.check();
    return !this.failed && this.hasAccess('page') && this.hasAccess(scope);
  }

  fail(reason: unknown) {
    if (this.failed) return;
    this.failed = true; this.generation++;
    this.host.hidden = this.host.inert = true;
    this.setContentKey();
    clearTimeout(this.timer); this.grants.clear(); this.pendingSettings = undefined;
    try {
      for (const listener of this.listeners) listener('page');
    } finally {
      this.startup.fail(reason instanceof GateFailure ? reason.code : 'authorization');
    }
  }

  private arm() {
    clearTimeout(this.timer);
    if (this.grants.size) {
      const delay = Math.min(checkpointMs, ...[...this.grants.values()].map(active =>
        Math.min(active.grant.expiresAt - Date.now(), active.monotonicEnd - performance.now())));
      this.timer = setTimeout(() => { this.check(true); this.arm(); }, Math.max(1, Math.ceil(delay)));
    }
  }

  private dismissSettings() {
    if (this.prompt !== 'settings') return;
    this.pendingSettings = undefined;
    this.display();
  }

  private text() {
    if (this.failed) return;
    const c = copy[this.locale], scope = this.prompt ?? 'page';
    if (!this.mounted) { document.documentElement.lang = this.locale; document.title = c.product; }
    this.dialog.lang = this.locale;
    if (!this.prompt) return;
    const diagnostics = this.preferences.read('appearance')?.startupDiagnostics ?? this.startup.diagnosticsDefault;
    this.renderPrompt({
      scope, locale:this.locale, product:c.product, title:c[scope],
      startup: scope === 'page' && !this.mounted ? this.startup.diagnosticMessage : undefined,
      warning: diagnostics && this.shell !== 'full' ? shellNotice[this.shell][this.locale] : undefined,
      label:scope === 'page' ? c.pageLabel : c.settingsLabel, hint:this.vault ? c.hint : c.memoryHint,
      error:this.error ? c[this.error] : '', submit:this.working ? c.busy : c.submit,
      cancel:c.cancel, language:c.language, working:this.working,
      dismiss:() => this.dismissSettings(), verify:value => { void this.submit(value); },
      changeLanguage:locale => {
        const previous = this.locale;
        this.locale = locale;
        this.startup.setLocale(locale);
        if (!this.mounted) {
          void this.preferences.save([{group: 'appearance', before: {locale: previous}, after: {locale}}]);
        }
        this.text();
      },
    });
  }

  private display() {
    if (this.failed) return;
    const page = this.hasAccess('page');
    this.host.hidden = this.host.inert = !page || !this.mounted;
    const scope = !page ? 'page' : this.pendingSettings && !this.hasAccess('settings') ? 'settings' : undefined;
    if (this.prompt !== scope) {
      this.generation++; this.prompt = scope; this.working = false; this.error = undefined;
      if (this.mounted) {
        this.locale = document.documentElement.lang === 'en' ? 'en' : 'zh-CN';
        this.startup.setLocale(this.locale);
      }
    }
    if (this.mounted && page) this.startup.finish();
    if (!this.mounted) {
      if (scope === 'page' && !this.working) this.startup.show('password');
      this.startup.panel.hidden = Boolean(scope);
    }
    if (scope) {
      this.dialog.dataset.scope = scope;
      if (!this.dialog.open) this.dialog.showModal();
      this.text();
    } else {
      if (this.dialog.open) { this.renderPrompt(); this.dialog.close(); }
      const resume = this.pendingSettings;
      this.pendingSettings = undefined;
      if (this.mounted) resume?.();
    }
  }

  private setContentKey(key?: ContentKey) {
    this.resourceCache.clear();
    clearContentKey(this.contentKey);
    this.contentKey = key;
  }

  private async loadResource(id: string, tool?: 'analysis' | 'conversion'): Promise<Blob> {
    const key = this.contentKey;
    if (!this.allowed('page') || !key) throw new DOMException('Authorization expired', 'AbortError');
    const directory = this.release.resources;
    const section = directory && Object.hasOwn(directory, id) ? directory[id] : undefined;
    if (!section || (tool && !(section.tools?.includes(tool) || id === 'recordWasm' ||
        (tool === 'analysis' && id === 'solverWasm')))) throw Error('Unknown resource: ' + id);
    let pending = this.resourceCache.get(id);
    if (!pending) {
      pending = decryptSealedSection(this.release.id, id, section, key, this.expand, resourceCipher)
        .then(bytes => { try { return new Blob([bytes]); } finally { bytes.fill(0); } });
      this.resourceCache.set(id, pending);
    }
    try {
      const value = await pending;
      if (!this.allowed('page') || key !== this.contentKey) throw new DOMException('Authorization expired', 'AbortError');
      return value;
    } catch (error) {
      if (this.resourceCache.get(id) === pending) this.resourceCache.delete(id);
      throw error;
    }
  }

  private createMascotBridge(): MascotVaultBridge | undefined {
    const sealed = this.release.mascot;
    if (!sealed) return undefined;
    const requireKey = (scope: Scope) => {
      if (!this.allowed(scope) || !this.contentKey) throw Error('Access denied');
      return this.contentKey;
    };
    return Object.freeze({
      decryptPanel: async () => {
        const key = requireKey('settings');
        const raw = await decryptSealedSection(this.release.id, 'panel', sealed.panel, key, this.expand);
        try { return readMascotPanel(raw); } finally { raw.fill(0); }
      },
      decryptRuntime: async () => {
        const key = requireKey('page');
        const raw = await decryptSealedSection(this.release.id, 'runtime', sealed.runtime, key, this.expand);
        try { return new TextDecoder('utf-8', { fatal: true }).decode(raw); } finally { raw.fill(0); }
      },
      decryptModel: async (id: string) => {
        const key = requireKey('page');
        const section = Object.hasOwn(sealed.models, id) ? sealed.models[id] : undefined;
        if (!section) throw Error('Unknown built-in mascot model: ' + id);
        const raw = await decryptSealedSection(this.release.id, 'model:' + id, section, key, this.expand);
        try { return readModelPack(raw); } finally { raw.fill(0); }
      },
    });
  }

  private async mount(payload: BusinessPayload) {
    this.startup.show('workspace');
    if (this.prompt) this.text();
    const generation = this.generation;
    try {
      await this.loadWorkspace(payload, generation);
      if (!this.allowed('page') || generation !== this.generation) return;
      const open = element<HTMLButtonElement>('import');
      if (!(open instanceof HTMLButtonElement) || !this.host.contains(open) || open.disabled) {
        throw new GateFailure('workspace');
      }
      this.mounted = true;
    } catch (reason) {
      if (this.allowed('page') && generation === this.generation) {
        throw reason instanceof GateFailure ? reason : new GateFailure('workspace');
      }
    }
  }

  private async loadWorkspace(payload: BusinessPayload, generation: number) {
    const style = document.createElement('style'); style.textContent = payload.css; document.head.append(style);
    this.host.innerHTML = payload.body;
    const { analysis, conversion, recordWasm, solverWasm, logging, glogWasm, binaries } = payload;
    const historyScope = scopes.map(scope => this.release.credentials[scope].verifier).join('-');
    const mascot = this.createMascotBridge();
    const script = Object.assign(document.createElement('script'), {reactRuntime, ready: undefined as Promise<void> | undefined,
      reveal: () => { if (this.allowed('page') && generation === this.generation) this.host.hidden = false; },
      assets: {analysis, conversion, recordWasm, solverWasm, logging, glogWasm, binaries, historyScope, mascot,
        features:payload.features, loadResource: this.release.resources ? this.loadResource.bind(this) : undefined,
        settingsCache: this.preferences, shell: this.shell, startupDiagnosticsDefault: this.startup.diagnosticsDefault}});
    script.textContent = payload.js; document.body.append(script); script.remove();
    if (!script.ready) throw new GateFailure('workspaceScript');
    await script.ready;
  }

  private async submit(password: string) {
    this.check();
    const scope = this.prompt, generation = this.generation;
    if (!scope || this.working) return;
    if (!password) { this.error = 'empty'; this.text(); return; }
    this.working = true; this.error = undefined;
    if (scope === 'page' && !this.mounted) this.startup.show('authorize');
    this.text();
    const record = this.release.credentials[scope];
    const deriving = passwordMaterial(password, record.salt);
    password = '';
    let material: Uint8Array<ArrayBuffer> | undefined;
    let key: ContentKey | undefined;
    try {
      material = await deriving;
      const matches = await matchesCredential(scope, record, material);
      if (generation !== this.generation) return;
      if (!matches) { this.error = 'wrong'; return; }
      let payload: BusinessPayload | undefined;
      if (scope === 'page' && (!this.mounted || this.release.mascot || this.release.resources)) {
        ({key, payload} = await this.openPageResources(material));
      }
      this.check();
      if (generation !== this.generation) return;
      const grant = newGrant(scope, record, material, Date.now());
      await this.vault?.save(grant, true);
      this.check();
      if (generation !== this.generation) { await this.vault?.forget(scope, grant.credential, grant.id); return; }
      this.activate(grant);
      if (key && (this.release.mascot || this.release.resources) && this.allowed('page')) this.setContentKey(key);
      if (payload && this.allowed('page')) await this.mount(payload);
      this.display(); this.arm();
    } catch (reason) { if (generation === this.generation) this.fail(reason); }
    finally {
      if (key !== this.contentKey) clearContentKey(key);
      material?.fill(0);
      if (generation === this.generation) {
        this.working = false;
        if (scope === 'page' && !this.mounted) this.startup.show('password');
        this.text();
      }
    }
  }
}

const entry = document.currentScript as HTMLScriptElement & {
  started: boolean; release: Release; expand: Expand; shell: ReleaseShell; startup: StartupStatus;
};
async function boot() {
  entry.started = true;
  const {release, expand, shell, startup} = entry;
  if (!validRelease(release)) { startup.fail('releaseData'); return; }
  startup.show('authorize');
  const style = document.createElement('style'); style.textContent = __ACCESS_STYLE__; document.head.append(style);
  const host = document.createElement('div'); host.setAttribute('id', 'businessHost'); host.hidden = host.inert = true;
  document.body.replaceChildren(startup.panel, host);
  document.body.insertAdjacentHTML('beforeend', __ACCESS_FORM__);
  const gate = new PasswordGate(release, expand, shell, startup);
  await gate.start().catch(reason => gate.fail(reason));
}
void boot().catch(() => entry.startup.fail('authorization'));
