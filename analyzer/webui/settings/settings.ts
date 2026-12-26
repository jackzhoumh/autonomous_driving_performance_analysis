import {bindingUnits} from '../../../components/analysis/statistics/signals';
import {createSettingsTabs,panelId,settingsTabs,tabLabel,type SettingsTab} from './settings-tabs';
import { chooseButtonFile, currentButton, duringButton, selectedButtonFile, trackButtonWork } from '../logging/button-timing';
import type { LogPanel } from '../logging/log-panel';
import { logFailure, recordLog, type LogSettings } from '../../../components/logging/runtime-log';
import { DEFAULT_PROFILE, profileName, readProfileDocument, validateProfile } from '../../common/profile';
import { integrationAnchors, integrationSettingKeys, type AnalysisProfile, type CycleView, type Message, type DatasetInfo, type ProjectProtoInput, type SchemaInfo, type IntegrationAnchor, type IntegrationSettings } from '../../../components/contracts/types';
import { normalizeTabLayout, type TabLayout } from '../../common/tab-layout';
import { get, json } from '../../../base/util';
import { appendHeaders, $, onDialogBackdropClick, text, inputById, selectById, buttonById, dialogById } from '../../../ui/ui';
import { download } from '../../../components/security/download';
import { SectionNavigation } from '../../../ui/section-navigation';
import { analysisTabLayout, appearancePreferences, defaultTabOrder, applyAnalysisTabLayout, applyStartupDiagnostics, showStatus } from '../appearance';
import { defaultText, errorNotice, message, t, translate, UiError } from '../../../base/i18n/i18n';
import { ProtoDirectory } from './proto-directory';
import { TabLayoutEditor } from './tab-layout-editor';
import { accessOperation, requireAccess } from '../../../components/security/access';
import {settingsCache} from '../../app/worker-asset';
import type {SettingsChange} from '../../common/settings-cache';
import { openProfileFile, sealProfileFile } from '../../common/profile-file';

import {leaveFlow,type Destination} from './leave-flow';
import {DraftForm} from './draft-form';
import { DEFAULT_MASCOT_CONFIG, normalizeMascotConfig } from '../../../components/mascot/types';
import type { MascotHostCoordinator } from '../mascot/coordinator';
interface PendingImport { afterRead?: () => void; cancelWait?: () => void }

function readLabel(id: string, stored: string, original?: string, applied?: string): string {
  const entered = inputById(id).value;
  if (entered === String(defaultText(stored, original))) return stored;
  return applied !== undefined && entered === defaultText(applied, original) ? applied : entered;
}

function sourceRoleCell(role: string) {
  const cell = document.createElement('td'), label = text('span', '', 'source-role');
  label.title = role;
  const letters = Array.from(role);
  // One optional break keeps the complete identifier readable even for custom roles.
  const camel = letters.findIndex((letter, i) => i >= 5 && /[A-Z]/.test(letter) && /[a-z]/.test(letters[i - 1]));
  const split = camel >= 0 ? camel : Math.max(5, Math.ceil(letters.length / 2));
  label.append(text('span', letters.slice(0, split).join('')));
  if (split < letters.length) label.append(document.createElement('wbr'), text('span', letters.slice(split).join('')));
  cell.append(label);
  return cell;
}

export class Settings {
  private draft = structuredClone(DEFAULT_PROFILE); private selected = ''; private fields: string[] = []; private sample: any;
  private readonly dialog = dialogById('settingsDialog');
  private readonly sections = new SectionNavigation($('settingsSectionNav'), $('settingsBody'));
  private readonly confirmation = dialogById('settingsLeaveDialog');
  private activeTab:SettingsTab = 'profile';
  get helpChapter(): SettingsTab { return this.activeTab; }
  private readonly drawTabs = createSettingsTabs($('settingsTabs'),key=>this.requestLeave(key));
  private readonly draftFields = new DraftForm();
  private readonly navigation = leaveFlow({
    prompt:where=>{
      showStatus('settingsLeaveMessage', where === 'close' || where === 'float' ? message('退出设置前，是否保存修改？') :
        message('切换到「{0}」前，是否保存修改？',tabLabel(where)));
      this.confirmation.showModal();
    },
    closePrompt:()=>this.confirmation.close(),
    leave:(where,discard)=>this.leave(where,discard),
    save:where=>trackButtonWork(this.applyDraft(where)),
    restoreFocus:()=>$('settings-tab-'+this.activeTab)?.focus({preventScroll:true}),
  });
  private importing?: PendingImport;
  private readonly tabLayout = new TabLayoutEditor();
  private readonly proto = new ProtoDirectory();
  private previewVersion = 0;
  private applying = false;
  private committing = false;
  private submitting(active: boolean) {
    this.committing = active;
    this.dialog.setAttribute('aria-busy',String(active));
    for (const id of ['profileCancel','dismissSettings']) buttonById(id).disabled = active;
    if (active) {
      $('settingsProgress').hidden = false;
      showStatus('settingsProgress',message('正在保存，请稍候…'));
    }
  }
  private reload?: AbortController;
  constructor(private current: () => AnalysisProfile, private info: () => DatasetInfo | undefined, private snapshot: () => CycleView | undefined,
    private apply: (profile: AnalysisProfile, project: ProjectProtoInput | undefined, reload: boolean,
        signal: AbortSignal, save: () => Promise<void>, commitLocal: () => Promise<void>) => Promise<void>,
    private load: (channel: string) => Promise<{ fields: string[]; sample: any; schema?: SchemaInfo }>,
    private cancelReload: () => void,
    private refreshTabLayout: () => void,
    private redrawWorkspaceHeader: () => void,
    private raw: (cycle: CycleView, role: string) => Promise<Message | undefined>,
    private applyIntegrationAnchors: (anchors: IntegrationSettings) => void,
    private logs: LogPanel, private applyLogging: (value: LogSettings) => Promise<void>,
    private applyPoseDuration: () => void,
    private mascot?: MascotHostCoordinator) {
    $('logFloatButton').onclick = () => this.requestLeave('float');
    $('controlStateSettings').onclick = () => this.open('state');
    $('trajectoryModeSettings').onclick = () => this.open('planningDiagonal');
    $('replanSettings').onclick = () => this.open('planningReplan');
    const dialog = this.dialog;
    dialog.addEventListener('keydown',event=>{
      if (event.key === 'Escape' && event.target instanceof Element &&
          event.target.closest('[role="combobox"][aria-expanded="true"]')) event.preventDefault();
    },true);
    $('profileCancel').onclick = () => this.requestLeave('close');
    dialog.addEventListener('cancel', event => {
      event.preventDefault();
      this.requestLeave('close');
    });
    dialog.querySelector('form')!.addEventListener('submit', event => {
      event.preventDefault();
      this.requestLeave('close');
    });
    onDialogBackdropClick(dialog, () => this.requestLeave('close'));
    $('settingsLeaveSave').onclick = () => this.navigation.send({type:'SAVE'});
    $('settingsLeaveDiscard').onclick = () => this.navigation.send({type:'DISCARD'});
    const stay = () => this.navigation.send({type:'STAY'});
    $('settingsLeaveCancel').onclick = stay;
    this.confirmation.addEventListener('cancel', event => {
      event.preventDefault();
      event.stopPropagation();
      stay();
    });
    $('bindingKey').onchange = () => { this.captureBinding(); this.selected = selectById('bindingKey').value; this.binding(); };
    for (const id of ['bindingPath', 'bindingSource']) $(id).oninput = () => this.preview();
    $('fieldSearch').oninput = () => this.fieldTree();
    const channels = selectById('schemaChannel');
    channels.onchange = () => this.clearFieldTree();
    $('loadFields').onclick = () => trackButtonWork(this.loadFields());
    $('useField').onclick = () => { let path = selectById('fieldTree').value; if (inputById('bindingSource').value.endsWith('Point')) path = path.replace(/^.*?\[\]\./, ''); inputById('bindingPath').value = path; void trackButtonWork(this.preview()); };
    $('refreshJson').onclick = () => this.writeFormJson(this.formProfile());
    $('profileReset').onclick = () => {
      this.draft = structuredClone(DEFAULT_PROFILE);
      this.tabLayout.write(normalizeTabLayout(undefined, defaultTabOrder));
      this.mascot?.setDraft(structuredClone(DEFAULT_MASCOT_CONFIG));
      this.proto.clearDraft(); this.populate();
    };
    $('profileExport').onclick = () => trackButtonWork(this.exportProfile());
    $('profileImport').onclick = () => chooseButtonFile(inputById('profileFile'));
    const profileFile = inputById('profileFile');
    profileFile.onchange = () => selectedButtonFile(profileFile, async () => {
      const action = currentButton();
      const file = profileFile.files?.[0];
      if (!file) return;
      const pending: PendingImport = {};
      let imported = false;
      this.importing?.cancelWait?.();
      this.importing = pending;
      const active = () => this.importing === pending && file === profileFile.files?.[0] && dialog.open && !this.applying && window.centuryAccess.allowed('settings');
      try {
        const contents = await file.text();
        if (!active()) return;
        const { document, legacy } = await openProfileFile(contents);
        if (!active()) return;
        const { profile, tabLayout, mascot } = readProfileDocument(document, this.tabLayout.read(), defaultTabOrder);
        this.draft = profile;
        this.tabLayout.write(tabLayout);
        if (mascot !== undefined && this.mascot?.available) this.mascot.setDraft(normalizeMascotConfig(mascot));
        this.populate();
        imported = true;
        showStatus('profileImportStatus', legacy ? message('旧版配置，未附校验摘要。') : message('配置文件校验通过。'));
      } catch (e) {
        if (!active()) return;
        this.draft = structuredClone(DEFAULT_PROFILE);
        this.tabLayout.write(normalizeTabLayout(undefined, defaultTabOrder));
        if (this.mascot?.available) this.mascot.setDraft(structuredClone(DEFAULT_MASCOT_CONFIG));
        this.populate();
        action?.mark('failed'); logFailure(e, { operation: 'profileImport' });
        const cause = errorNotice(e);
        showStatus('settingsError', { ...message('已载入默认配置草稿，应用并保存后生效。{0}', cause), detail: cause.detail });
        return;
      } finally {
        if (!imported) pending.cancelWait?.();
        if (this.importing === pending) this.importing = undefined;
        if (file === profileFile.files?.[0]) profileFile.value = '';
      }
      pending.afterRead?.();
    });
    $('profileApply').onclick = () => { void trackButtonWork(this.applyDraft('close')); };
  }

  private async loadFields() {
    const action = currentButton();
    const channels = selectById('schemaChannel'), id = channels.value, info = this.info();
    try {
      const value = await this.load(id);
      if (this.info() !== info || channels.value !== id) return;
      this.fields = value.fields; this.sample = value.sample;
      this.renderSchema(value.schema ?? { source: 'recorded', notes: [] });
      this.fieldTree(); void trackButtonWork(this.preview(), action); showStatus('settingsError');
    } catch (error) { action?.mark('failed'); showStatus('settingsError', errorNotice(error)); }
  }

  private async exportProfile() {
    const action = currentButton();
    try {
      await this.mascot?.prepareForSave();
      const { profile, tabLayout } = this.readDraft(false);
      const payload = this.mascot?.available
        ? { ...profile, tabLayout, mascot: this.mascot.getDraft() }
        : { ...profile, tabLayout };
      const document = await sealProfileFile(payload);
      if (this.dialog.open) download('control-analysis-profile.json', json(document), 'application/json', 'settings');
    } catch (e) { action?.mark('failed'); logFailure(e, { operation: 'profileExport' }); showStatus('settingsError', errorNotice(e)); }
  }

  projectInput() { return this.proto.input(); }

  private writeFormJson(profile: AnalysisProfile) {
    const { labels, ...editable } = profile;
    this.draftFields.savedRaw = json({...editable,tabLayout:this.tabLayout.read()});
    this.draftFields.update({raw:this.draftFields.savedRaw});
  }

  private readJson(contents: string) {
    let value: unknown;
    try { value = JSON.parse(contents); }
    catch (error) { throw new UiError(message('JSON 格式无效。{0}', error instanceof Error ? error.message : String(error))); }
    return readProfileDocument(value, this.tabLayout.read(), defaultTabOrder);
  }

  private readDraft(validateForm: boolean) {
    if (this.draftFields.value.applyRaw) return this.readJson(this.draftFields.value.raw);
    const profile = this.formProfile();
    return { profile: validateForm ? validateProfile(profile) : profile, tabLayout: this.tabLayout.read(), mascot: undefined };
  }

  private matchesApplied(profile: AnalysisProfile, layout: TabLayout) {
    return json(profile, 0) === json(this.current(), 0) && json(layout, 0) === json(analysisTabLayout(), 0);
  }

  private hasChanges() {
    if (this.mascot?.available && this.mascot.hasDraftChanges()) return true;
    if (this.draftFields.value.startupDiagnostics !== appearancePreferences().startupDiagnostics) return true;
    if (this.draftFields.value.raw !== this.draftFields.savedRaw || this.proto.selectionChanged()) return true;
    if (!this.matchesApplied(this.formProfile(), this.tabLayout.read())) return true;
    if (!inputById('useJson').checked) return false;
    try {
      const { profile, tabLayout } = this.readJson(this.draftFields.value.raw);
      return !this.matchesApplied(profile, tabLayout);
    } catch { return true; }
  }

  private afterImport(work: () => void | Promise<void>) {
    if (!this.importing) return false;
    this.importing.cancelWait?.();
    const action = currentButton(), end = action?.hold();
    this.importing.cancelWait = () => end?.('cancelled');
    this.importing.afterRead = () => {
      try {
        const result = duringButton(action, work);
        if (result) trackButtonWork(result, action);
      } finally { end?.(); }
    };
    return true;
  }
  private requestLeave(destination: Destination) {
    if (!this.dialog.open || this.confirmation.open || !window.centuryAccess.allowed('settings')) return;
    if (this.afterImport(() => this.requestLeave(destination))) return;
    if (this.applying) {
      if (destination === 'close' && !this.committing) this.cancel();
      return;
    }
    if (destination === this.activeTab) return;
    this.navigation.send({type:'LEAVE', destination, dirty:this.hasChanges()});
  }

  private leave(destination: Destination, restoreDraft = false) {
    if (destination === 'close' || destination === 'float') {
      this.dialog.close();
      if (destination === 'float') this.logs.float();
      return;
    }
    if (restoreDraft) this.restoreDraft(this.selected);
    this.showTab(destination);
    $('settings-tab-'+destination)?.focus({ preventScroll: true });
  }

  private async applyDraft(destination: Destination) {
    const action = currentButton();
    if (this.applying || !window.centuryAccess.allowed('settings')) return;
    if (this.afterImport(() => this.applyDraft(destination))) return;
    const useJson = inputById('useJson');
    if (!useJson.checked && this.draftFields.value.raw !== this.draftFields.savedRaw) {
      action?.mark('failed');
      showStatus('settingsError', message('要保存编辑的 JSON，请勾选「应用时使用此 JSON 内容」。'));
      useJson.focus();
      return;
    }
    this.applying = true;
    const operation = new AbortController(); this.reload = operation;
    buttonById('profileApply').disabled = true;
    $('settingsBody').inert = $('settingsTabs').inert = true;
    showStatus('settingsError');
    try {
      const { profile, tabLayout, mascot: jsonMascot } = this.readDraft(true);
      const directory = await this.proto.selection();
      await this.mascot?.prepareForSave();
      operation.signal.throwIfAborted(); requireAccess('settings');
      const changedTabs = json(tabLayout, 0) !== json(analysisTabLayout(), 0);
      const currentDiagnostics = appearancePreferences().startupDiagnostics;
      const diagnostics = this.draftFields.value.startupDiagnostics;
      const diagnosticsChanged = diagnostics !== currentDiagnostics;
      const current = this.current();
      const anchorChanged = integrationSettingKeys.some(key => profile.defaults[key] !== current.defaults[key]);
      const renamed = profile.name !== current.name;
      const poseChanged = profile.defaults.localizationPoseDurationSec !== current.defaults.localizationPoseDurationSec;
      const dataProfile = { ...profile, name:current.name, defaults: { ...profile.defaults,
        localizationPoseDurationSec:current.defaults.localizationPoseDurationSec } };
      for (const key of integrationSettingKeys) dataProfile.defaults[key] = current.defaults[key];
      const delayChanged = profile.defaults.tooltipDelaySec !== current.defaults.tooltipDelaySec;
      dataProfile.defaults.tooltipDelaySec = current.defaults.tooltipDelaySec;
      const loggingChanged = json(profile.defaults.logging) !== json(current.defaults.logging);
      dataProfile.defaults.logging = current.defaults.logging;
      const mascotDraft = this.mascot?.available
        ? (jsonMascot !== undefined
          ? normalizeMascotConfig(jsonMascot)
          : this.mascot.hasDraftChanges()
            ? this.mascot.getDraft()
            : undefined)
        : undefined;
      const sameInputs = json(dataProfile, 0) === json(current, 0) && !this.proto.selectionChanged(directory);
      // Applying an unchanged profile also refreshes an externally edited or reauthorized directory.
      const checkDirectory = sameInputs && this.info() && directory && 'handle' in directory &&
        !renamed && !poseChanged && !changedTabs && !diagnosticsChanged && !anchorChanged && !delayChanged &&
        !loggingChanged && !mascotDraft;
      const displayOnly = sameInputs && !(checkDirectory &&
        await this.proto.changedOnDisk(this.info()?.projectProto?.directoryVersion,operation.signal));
      const changes: SettingsChange[] = [];
      if (!displayOnly || renamed || poseChanged || delayChanged || anchorChanged || loggingChanged) changes.push({group: 'profile', before: current, after: profile});
      if (changedTabs || diagnosticsChanged) changes.push({
        group: 'appearance',
        before: {...(changedTabs ? analysisTabLayout() : {}),
          ...(diagnosticsChanged && currentDiagnostics !== undefined ? {startupDiagnostics: currentDiagnostics} : {})},
        after: {...(changedTabs ? tabLayout : {}),
          ...(diagnosticsChanged && diagnostics !== undefined ? {startupDiagnostics: diagnostics} : {})},
      });
      if (mascotDraft && this.mascot) {
        // The live stage can have measured a model since the last persisted snapshot.
        changes.push({group: 'mascot', before: settingsCache.read('mascot') ?? this.mascot.getApplied(), after: mascotDraft});
      }
      const access = accessOperation('settings');
      const save = async () => {
        operation.signal.throwIfAborted();
        access.check();
        this.submitting(true);
        if (changes.length) await settingsCache.save(changes, access);
      };
      const commitLocal = () => {
        let stored = displayOnly ? Promise.resolve() : this.proto.commit(directory);
        if (displayOnly && renamed) this.current().name = profile.name;
        if (displayOnly && poseChanged) {
          this.current().defaults.localizationPoseDurationSec = profile.defaults.localizationPoseDurationSec;
          this.applyPoseDuration();
        }
        if (displayOnly && delayChanged) this.current().defaults.tooltipDelaySec = profile.defaults.tooltipDelaySec;
        if (displayOnly && anchorChanged) this.applyIntegrationAnchors(profile.defaults);
        if (changedTabs) { applyAnalysisTabLayout(tabLayout); this.refreshTabLayout(); }
        if (diagnosticsChanged) { applyStartupDiagnostics(diagnostics); this.redrawWorkspaceHeader(); }
        if (loggingChanged) stored = stored.then(() => this.applyLogging(profile.defaults.logging!));
        if (mascotDraft && this.mascot) stored = stored.then(() => this.mascot!.applyConfig(mascotDraft));
        return stored;
      };
      if (!displayOnly) {
        const refresh = this.proto.refreshRequired(directory) && !!this.info();
        if (refresh) {
          $('settingsProgress').hidden = false;
          showStatus('settingsProgress', message('正在准备重新解析录包…'));
        }
        const project = refresh ? await this.proto.input(directory, true) : undefined;
        operation.signal.throwIfAborted(); requireAccess('settings');
        await duringButton(action, () => this.apply(profile, project, refresh, operation.signal, save, commitLocal));
      } else if (changes.length) {
        await save();
        access.check();
        await commitLocal();
      }
      operation.signal.throwIfAborted(); requireAccess('settings');
      recordLog('INFO', message('已应用设置。'));
    } catch (reason) { action?.mark(operation.signal.aborted ? 'cancelled' : 'failed'); logFailure(reason, { operation: 'configure' }); showStatus('settingsError', errorNotice(reason)); return; }
    finally {
      this.reload = undefined;
      this.submitting(false);
      this.applying = false;
      $('settingsBody').inert = $('settingsTabs').inert = false;
      $('settingsProgress').hidden = true;
      showStatus('settingsProgress');
      buttonById('profileApply').disabled = false;
    }
    this.leave(destination, true);
  }

  cancel() {
    this.importing?.cancelWait?.(); this.importing = undefined;
    this.navigation.send({type:'RESET'});
    if (this.confirmation.open) this.confirmation.close();
    if (!this.reload || this.reload.signal.aborted) return;
    this.reload.abort();
    this.cancelReload();
  }
  /** Opens the current profile, optionally focusing an existing signal binding. */
  open(bindingKey?: string) {
    window.centuryAccess.settings(() => this.openAuthorized(bindingKey));
  }
  /** Opens a specific settings tab directly (e.g. Mascot settings from stage toolbar). */
  openTab(tab: SettingsTab) {
    window.centuryAccess.settings(() => {
      if (this.applying) return;
      this.restoreDraft();
      this.dialog.showModal();
      this.showTab(tab);
      $('settings-tab-' + tab)?.focus();
    });
  }
  syncSections() {
    if (this.dialog.open) this.sections.show($(panelId(this.activeTab)));
  }
  private openAuthorized(bindingKey?: string) {
    if (this.applying) return;
    this.restoreDraft(bindingKey);
    const hasBinding = bindingKey && this.draft.bindings[bindingKey];
    const tab = hasBinding ? 'signals' : 'profile';
    this.dialog.showModal();
    this.showTab(tab);
    (hasBinding ? $('bindingKey') : $('settings-tab-'+tab))?.focus();
  }
  private restoreDraft(bindingKey?: string) {
    this.proto.begin();
    this.draft = structuredClone(this.current());
    this.tabLayout.write(analysisTabLayout());
    this.draftFields.update({startupDiagnostics: appearancePreferences().startupDiagnostics});
    this.mascot?.restoreDraft();
    this.populate(bindingKey);
  }
  private showTab(selected:SettingsTab) {
    if (this.activeTab === 'logs' && selected !== this.activeTab) this.logs.leaveTab();
    this.activeTab = selected;
    this.drawTabs(selected);
    for (const key of settingsTabs) $(panelId(key)).hidden = key !== selected;
    $('settingsFooter').hidden = selected === 'licenses';
    $('settingsBody').scrollTop = 0;
    this.sections.show($(panelId(selected)));
    if (selected === 'logs') this.logs.show();
    if (selected === 'signals') void trackButtonWork(this.preview());
    if (selected === 'mascot' && this.mascot?.available) {
      const host = document.getElementById('mascotSettingsHost');
      if (host) {
        void this.mascot.openSettingsPanel(host).catch(reason => {
          showStatus('settingsError', errorNotice(reason));
        });
      }
    }
  }
  private populate(bindingKey?: string) {
    this.logs.write(this.draft.defaults.logging);
    showStatus('profileImportStatus');
    this.importing = undefined;
    inputById('profileFile').value = '';
    showStatus('settingsError'); this.draftFields.update({name:profileName(this.draft.name)});
    this.draftFields.update({delay:this.draft.defaults.tooltipDelaySec});
    for (const key of integrationSettingKeys) {
      const select = selectById(key);
      select.replaceChildren(...Object.entries(integrationAnchors).map(([value, label]) => new Option(t(label), value)));
      select.value = this.draft.defaults[key];
    }
    this.draftFields.update({applyRaw:false}); this.writeFormJson(this.draft);
    const table = document.createElement('table'), head = document.createElement('tr');
    appendHeaders(head, ['角色', '主题（逗号分隔）', '消息类型', '时间字段', '序号字段', '有效期（s）', '时间单位']); table.append(head);
    for (const [role, source] of Object.entries(this.draft.sources)) {
      const row = document.createElement('tr'); row.append(sourceRoleCell(role));
      for (const key of ['topics', 'type', 'timestamp', 'sequence', 'maxAge'] as const) {
        const cell = document.createElement('td'), input = document.createElement('input'); input.setAttribute('id', `src-${role}-${key}`); input.value = Array.isArray(source[key]) ? (source[key] as string[]).join(',') : String(source[key]);
        input.dataset.help = key; input.setAttribute('aria-label', role + ' · ' + key);
        if (key === 'maxAge') { input.type = 'number'; input.min = '0'; input.step = '.1'; } cell.append(input); row.append(cell);
      }
      const unitCell = document.createElement('td'), units = document.createElement('select'); units.setAttribute('id', `src-${role}-timeUnit`);
      units.dataset.help = 'timeUnit'; units.setAttribute('aria-label', role + ' · timeUnit');
      for (const name of ['s', 'ms', 'ns']) { const option = document.createElement('option'); option.value = name; option.textContent = name; units.append(option); } units.value = source.timeUnit ?? 's'; unitCell.append(units); row.append(unitCell);
      table.append(row);
    }
    $('sourceSettings').replaceChildren(table);
    const select = selectById('bindingKey'); select.replaceChildren();
    for (const key of Object.keys(this.draft.bindings)) select.add(new Option(key, key));
    this.selected = bindingKey && Object.hasOwn(this.draft.bindings, bindingKey) ? bindingKey : select.value;
    select.value = this.selected; this.binding();
    const channels = selectById('schemaChannel'); channels.replaceChildren();
    for (const c of this.info()?.channels ?? []) { const option = document.createElement('option'); option.value = c.id; option.textContent = c.topic + ' · ' + c.id + ' · ' + c.type; channels.append(option); }
    this.clearFieldTree();
  }
  private clearFieldTree() {
    this.fields = [];
    this.sample = undefined;
    this.fieldTree();
    void trackButtonWork(this.preview());
    this.renderSchema();
  }
  private renderSchema(schema?: SchemaInfo) {
    const id = selectById('schemaChannel').value;
    const channel = this.info()?.channels.find(c => c.id === id);
    const selected = schema ?? channel?.schema;
    const source = selected?.source ?? (!selected && channel?.encoding === 'protobuf' && !channel.error && channel.type ? 'recorded' : undefined);
    const names = { recorded: '录包', combined: '录包＋项目', project: '项目' };
    showStatus('schemaOrigin', source ? message('描述符来源：{0}', message(names[source])) : undefined);
    const notes = $('schemaNotes');
    notes.replaceChildren();
    for (const copy of selected?.notes ?? []) {
      if (copy.detail) {
        const item = document.createElement('details');
        item.append(text('summary', translate(copy)), text('pre', copy.detail));
        notes.append(item);
      } else notes.append(text('p', translate(copy)));
    }
  }
  private captureBinding(profile = this.draft) {
    const b = profile.bindings[this.selected]; if (!b) return;
    const original = DEFAULT_PROFILE.bindings[this.selected], applied = this.current().bindings[this.selected];
    const path = inputById('bindingPath').value;
    if (path !== b.path) b.path = path.trim();
    const source = inputById('bindingSource').value;
    if (source !== b.source) b.source = source.trim();
    b.label = readLabel('bindingLabel', b.label, original?.label, applied?.label);
    b.meaning = readLabel('bindingMeaning', b.meaning, original?.meaning, applied?.meaning);
    const unit = selectById('bindingUnit');
    if (unit.selectedIndex >= 0) b.unit = unit.value;
    b.frame = selectById('bindingFrame').value as typeof b.frame;
    const reverse = inputById('bindingReverse');
    if (reverse.value !== String((b.reverseOffset ?? 0) * 180 / Math.PI)) {
      if (reverse.valueAsNumber !== (applied?.reverseOffset ?? 0) * 180 / Math.PI) b.reverseOffset = reverse.valueAsNumber * Math.PI / 180;
      else if (applied?.reverseOffset === undefined) delete b.reverseOffset;
      else b.reverseOffset = applied.reverseOffset;
    }
  }
  private formProfile() {
    const profile = structuredClone(this.draft);
    this.captureBinding(profile);
    profile.defaults.logging = this.logs.read();
    profile.defaults.tooltipDelaySec = this.draftFields.value.delay ?? NaN;
    for (const key of integrationSettingKeys) profile.defaults[key] = selectById(key).value as IntegrationAnchor;
    const name = this.draftFields.value.name;
    if (name !== profileName(profile.name)) profile.name = name === profileName(this.current().name) ? this.current().name : name;
    for (const [role, source] of Object.entries(profile.sources)) {
      const topics = inputById(`src-${role}-topics`).value;
      if (topics !== source.topics.join(',')) source.topics = topics.split(',').map(s => s.trim()).filter(Boolean);
      for (const key of ['type', 'timestamp', 'sequence'] as const) {
        const value = inputById(`src-${role}-${key}`).value;
        if (value !== String(source[key])) source[key] = value.trim();
      }
      source.maxAge = inputById(`src-${role}-maxAge`).valueAsNumber;
      const timeUnit = selectById(`src-${role}-timeUnit`).value as 's' | 'ms' | 'ns';
      if (timeUnit !== (source.timeUnit ?? 's')) source.timeUnit = timeUnit;
    }
    return profile;
  }
  private binding() {
    const b = this.draft.bindings[this.selected]; if (!b) return;
    const original = DEFAULT_PROFILE.bindings[this.selected];
    const allowed = bindingUnits(original);
    for (const option of selectById('bindingUnit').options) option.disabled=!!allowed && !allowed.includes(option.value);
    for (const [id, value] of Object.entries({ bindingPath: b.path, bindingSource: b.source, bindingLabel: defaultText(b.label, original?.label), bindingMeaning: defaultText(b.meaning, original?.meaning), bindingUnit: b.unit, bindingFrame: b.frame, bindingReverse: String((b.reverseOffset ?? 0) * 180 / Math.PI) })) inputById(id).value = value;
    void trackButtonWork(this.preview());
  }
  async preview() {
    const version = ++this.previewVersion;
    if (!dialogById('settingsDialog').open || $('settings-signals').hidden) return;
    const current = this.snapshot(), source = inputById('bindingSource').value, path = inputById('bindingPath').value;
    const pointRoles: Record<string, [string, string]> = {
      planningPoint: ['planning', 'planningPoints'], targetPoint: ['control', 'targetPoints'], referencePoint: ['control', 'referencePoints'],
    };
    const point = Object.hasOwn(pointRoles, source) ? pointRoles[source] : undefined;
    try {
      let data = current ? await this.raw(current, point?.[0] ?? source) : undefined;
      if (version !== this.previewVersion || current !== this.snapshot() || !dialogById('settingsDialog').open) return;
      if (point) data = get(data, this.draft.bindings[point[1]]?.path ?? '')?.[0];
      const value = get(data ?? this.sample, path);
      $('bindingPreview').textContent = t('样本原始值：{0}', value === undefined ? t('未记录 / 字段未匹配') : json(value).slice(0, 2000));
    } catch (reason) {
      if (version === this.previewVersion && window.centuryAccess.allowed('settings')) showStatus('settingsError', errorNotice(reason));
    }
  }
  private fieldTree() {
    const filter = inputById('fieldSearch').value.toLowerCase(), select = selectById('fieldTree'); select.replaceChildren();
    const list = this.fields.filter(f => f.toLowerCase().includes(filter));
    for (const path of list.slice(0, 2000)) { const option = document.createElement('option'); option.value = path; option.textContent = path; select.append(option); }
    $('fieldOptions').replaceChildren();
    for (const path of list.slice(0, 300)) { const option = document.createElement('option'); option.value = path; $('fieldOptions').append(option); }
  }
}
