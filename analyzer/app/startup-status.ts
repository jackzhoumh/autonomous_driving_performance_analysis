import {shellNotice} from '../../base/i18n/release-shell';
import {attachmentGuide, startupErrors, startupHelp, startupSteps, startupText, startupWaiting, type StartupFailure, type StartupLocale,
  type StartupStep} from '../../base/i18n/startup';
import type {ReleaseShell} from '../../components/security/release-shell';
import {readCachedAppearance} from '../common/settings-cache';

/** One status owner survives the handoff from the verified shell to the password gate. */
export class StartupStatus {
  readonly panel = document.getElementById('startupPanel')!;
  private readonly line = document.getElementById('integrityStatus');
  private readonly help = document.getElementById('startupHelp');
  private step: StartupStep = 'waiting';
  private locale?: StartupLocale;
  private previewShell?: Exclude<ReleaseShell, 'full'>;
  private previewLine?: HTMLElement;
  private earlyAppearance?: ReturnType<typeof readCachedAppearance>;
  private appearanceRestored = false;
  private diagnostics = false;
  private finished = false;
  private failed = false;

  constructor(readonly diagnosticsDefault: boolean) {}

  get diagnosticMessage() { return this.diagnostics ? startupText(startupSteps[this.step], this.locale) : undefined; }

  private readAppearance() { return this.earlyAppearance ??= readCachedAppearance(); }

  readPreferences() {
    void this.readAppearance().then(({appearance, read}) => {
      if (!read || this.appearanceRestored || this.finished || this.failed) return;
      this.diagnostics = appearance.startupDiagnostics ?? this.diagnosticsDefault;
      if (appearance.locale === 'zh-CN' || appearance.locale === 'en') this.setLocale(appearance.locale);
      else this.render();
    });
  }

  restoreAppearance(locale: StartupLocale, diagnostics?: boolean) {
    this.appearanceRestored = true;
    this.diagnostics = diagnostics ?? this.diagnosticsDefault;
    this.setLocale(locale);
  }

  show(step: StartupStep) {
    if (this.failed || this.finished) return;
    this.step = step;
    if (this.line) this.line.dataset.startupStage = step;
    this.render();
  }

  setLocale(locale: StartupLocale) {
    if (this.failed) return;
    this.locale = locale;
    if (this.finished) return;
    const summary = this.help?.querySelector('summary');
    const guide = this.help?.querySelector('p');
    if (summary) summary.textContent = startupText(startupHelp, locale);
    if (guide) guide.textContent = startupText(attachmentGuide, locale);
    this.render();
  }

  showPreview(shell: ReleaseShell) {
    if (shell === 'full' || this.previewShell) return;
    this.previewShell = shell;
    const warning = shellNotice[shell];
    console.warn(startupText([warning['zh-CN'], warning.en]));
    this.render();
  }

  private render() {
    if (this.failed || this.finished) return;
    const message = this.diagnosticMessage ?? startupText(startupWaiting, this.locale);
    if (this.line && this.line.textContent !== message) this.line.textContent = message;
    if (!this.diagnostics || !this.previewShell) {
      this.previewLine?.remove();
      this.previewLine = undefined;
      return;
    }
    const warning = shellNotice[this.previewShell];
    const text = startupText([warning['zh-CN'], warning.en], this.locale);
    if (this.previewLine) {
      if (this.previewLine.textContent !== text) this.previewLine.textContent = text;
      return;
    }
    const line = document.createElement('p');
    line.setAttribute('role', 'alert');
    line.style.borderInlineStart = '0.25rem solid #d89614';
    line.style.paddingInlineStart = '0.75rem';
    line.textContent = text;
    this.panel.append(line);
    this.previewLine = line;
  }

  finish() {
    if (this.failed || this.finished) return;
    this.finished = true;
    this.panel.remove();
  }

  fail(reason: StartupFailure) {
    if (this.failed) return;
    this.failed = true;
    const line = document.createElement('p');
    line.setAttribute('role', 'alert');
    line.dataset.startupError = reason;
    const copy = startupErrors[reason];
    line.textContent = startupText(copy, this.locale);
    document.body.replaceChildren(line);
    if (!this.locale) {
      void this.readAppearance().then(({appearance}) => {
        if (line.isConnected) line.textContent = startupText(copy, appearance.locale === 'en' ? 'en' : 'zh-CN');
      }).catch(() => { /* The bilingual error is already visible. */ });
    }
  }
}
