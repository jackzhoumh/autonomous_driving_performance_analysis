/** Stateless release names. A derived name can extend an already encoded DOM id
 * (SVG clip paths, accessible labels and navigation destinations do this). */
export function mapDom(value, kind = 'id') {
  if (typeof value !== 'string' || !value) return value;
  const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  function name(word) {
    if (!word) return word;
    let hash = 2166136261, start = 0;
    if (/^_[0-9A-Za-z]{6}/.test(word)) {
      hash = 0;
      for (let i = 1; i <= 6; i++) hash = hash * 62 + alphabet.indexOf(word[i]);
      if (word.length === 7) return word;
      start = 7;
    }
    for (let i = start; i < word.length; i++) hash = Math.imul(hash ^ word.charCodeAt(i), 16777619) >>> 0;
    let out = '';
    for (let i = 0; i < 6; i++) { out = alphabet[hash % 62] + out; hash = Math.floor(hash / 62); }
    return '_' + out;
  }
  if (kind === 'id') return name(value);
  if (['tokens','class','for','aria-controls','aria-labelledby','aria-describedby','aria-owns','headers'].includes(kind)) return value.replace(/\S+/g, name);
  if (['fragment','clip-path','marker-start','marker-end'].includes(kind)) return value.replace(/url\(#([^)]+)\)/g, (_, id) => 'url(#' + name(id) + ')');
  if (kind !== 'selector') return value;
  // DOM and Playwright selectors. Quoted text and ordinary attribute values are data.
  return value.replace(/\[[^\]]*\]|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|([.#])([A-Za-z_][\w-]*)/g, (token, prefix, word) => {
    if (prefix) return prefix + name(word);
    if (/^\[(?:clip-path|marker-start|marker-end)=/.test(token))
      return token.replace(/url\(#([^)]+)\)/g, (_, id) => 'url(#' + name(id) + ')');
    if (/^\[href=["']#/.test(token)) return token.replace(/#([^"']+)/, (_, id) => '#' + name(id));
    return token.replace(/^(\[(?:id|class|for|aria-controls|aria-labelledby|aria-describedby)[~]?=["'])([^"']+)(["']\])$/, (_, open, ids, close) =>
      open + ids.replace(/\S+/g, name) + close);
  });
}
