import {currentLanguage, t, type Language} from '../../../base/i18n/i18n';
import type {ResolutionEntry, DescriptorResolution} from '../../../components/conversion/descriptor-resolution';
import {$, text} from '../../../ui/ui';

export function methodLabel(method: DescriptorResolution['method']): string {
  return method === 'payload' ? '自身消息判定' : '同类型话题复用';
}

/** Keep keyboard focus and expanded topic rows across ordinary panel refreshes. */
export class ResolutionReport {
  private entries: readonly ResolutionEntry[] = [];
  private language?: Language;

  set(entries: readonly ResolutionEntry[]) {
    this.entries = entries;
    this.language = undefined;
    $<HTMLDetailsElement>('conversionResolutions').open = false;
    $('conversionResolutionRows').replaceChildren();
  }

  render() {
    const section = $('conversionResolutions');
    section.hidden = !this.entries.length;
    if (section.hidden || this.language === currentLanguage()) return;
    this.language = currentLanguage();
    $('conversionResolutionSummary').textContent = t('描述符恢复明细（{0}）', this.entries.length);
    const container = $('conversionResolutionRows');
    const expanded = [...container.querySelectorAll('details')].map(row => row.open);
    const rows = document.createDocumentFragment();
    let output: string | undefined;
    let inputIndex: number | undefined;
    for (const [index, entry] of this.entries.entries()) {
      if (output !== entry.output) {
        rows.append(text('strong', t('输出文件 {0}', entry.output)));
        output = entry.output;
        inputIndex = undefined;
      }
      if (inputIndex !== entry.inputIndex) {
        rows.append(text('p', t('输入分片 {0} · {1}', entry.inputIndex + 1, entry.source)));
        inputIndex = entry.inputIndex;
      }
      const row = document.createElement('details');
      row.open = expanded[index] ?? false;
      const proof = entry.evidence;
      row.append(text('summary', t('{0} · {1} · {2} 条原始消息', entry.topic, t(methodLabel(proof.method)), proof.message_count)),
        text('p', entry.type), text('p', t('选中定义 SHA-256 · {0}', proof.schema_sha256)));
      const witnesses = document.createElement('ul');
      for (const [topic, count] of Object.entries(proof.evidence_topics)) witnesses.append(text('li', t('{0} · {1} 条消息', topic, count)));
      row.append(text('p', t('判定依据话题')), witnesses, text('p', t('候选定义及来源话题')));
      const candidates = document.createElement('ul');
      for (const [digest, topics] of Object.entries(proof.candidates)) candidates.append(text('li', digest + ' · ' + topics.join(', ')));
      row.append(candidates);
      rows.append(row);
    }
    container.replaceChildren(rows);
  }
}
