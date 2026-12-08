import { message, UiError } from '../../base/i18n/i18n';
import {digestHex} from '../../components/security/crypto-platform';

// JSON primitives use ECMAScript serialization. Object member order is UTF-16,
// including numeric-looking keys. Array order remains part of the document.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    return '{' + Object.keys(object).sort().map(key => JSON.stringify(key) + ':' + canonical(object[key])).join(',') + '}';
  }
  if (typeof value === 'number' && !Number.isFinite(value)) throw new UiError(message('配置包含无效数值。'));
  return JSON.stringify(value);
}

async function digest(value: unknown) {
  return digestHex('SHA-512', new TextEncoder().encode(canonical(value)));
}

export async function sealProfileFile(document: Record<string, unknown>) {
  const body = { ...JSON.parse(JSON.stringify(document)), profileFileVersion: 2, integrity: { algorithm: 'SHA-512' } };
  return { ...body, integrity: { ...body.integrity, digest: await digest(body) } };
}

export async function openProfileFile(text: string) {
  let parsed;
  try { parsed = JSON.parse(text); }
  catch (e) { throw new UiError(message('JSON 格式无效。{0}', String(e))); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new UiError(message('配置文件结构无效。'));
  // JSON.parse keeps the last duplicate. Detect ambiguous member names before
  // verifying so readers with different duplicate-key policies see the same data.
  const scopes: Set<string>[] = [];
  for (const token of text.matchAll(/"(?:\\[\s\S]|[^"\\])*"(\s*:)?|[{}]/g)) {
    if (token[0] === '{') scopes.push(new Set());
    else if (token[0] === '}') scopes.pop();
    else if (token[1]) {
      const key: string = JSON.parse(token[0].slice(0, -token[1].length));
      const keys = scopes.at(-1)!;
      if (keys.has(key)) throw new UiError(message('配置文件结构无效。'));
      keys.add(key);
    }
  }
  const { profileFileVersion, integrity, ...document } = parsed;
  if (!Object.hasOwn(parsed, 'profileFileVersion') && !Object.hasOwn(parsed, 'integrity')) return { document, legacy: true };
  if (profileFileVersion !== 2 || integrity?.algorithm !== 'SHA-512' || typeof integrity.digest !== 'string' ||
      !/^[a-f0-9]{128}$/.test(integrity.digest)) throw new UiError(message('配置文件校验信息缺失或无效。'));
  const { digest: expected, ...metadata } = integrity;
  if (await digest({ ...parsed, integrity: metadata }) !== expected) throw new UiError(message('配置文件 SHA-512 校验失败。'));
  return { document, legacy: false };
}
