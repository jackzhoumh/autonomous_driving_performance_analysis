import {createHash} from 'node:crypto';
import {host} from '../components/security/feishu.ts';
import {defaultTreeAdapter as dom, parse, serializeOuter} from 'parse5';
import {formatShellAnchor, kdocsCspComment, maskedShellAnchor, readShellAnchor,
  releaseShells} from '../components/security/release-shell.ts';

/** Parse the small release head. All three hashes include the exact same sealed body bytes. */
function inspectShells(html) {
  const doctype = '<!doctype html>';
  const headEnd = html.indexOf('</head><body>');
  if (!html.startsWith(doctype) || headEnd < 0 || !html.endsWith('</body></html>')) {
    throw Error('Unexpected release document boundaries');
  }
  const split = headEnd + '</head>'.length;
  const body = Buffer.from(html.slice(split));
  const root = parse(html.slice(0, split)).childNodes[1];
  const [head, emptyBody] = root.childNodes;
  const attr = (node, name) => node?.attrs?.find(item => item.name === name)?.value;
  const policies = head.childNodes.filter(node => node.tagName === 'meta' &&
      attr(node, 'http-equiv')?.toLowerCase() === 'content-security-policy');
  const anchors = head.childNodes.filter(node => node.tagName === 'meta' && attr(node, 'name') === 'release-sha512');
  if (anchors.length !== 1 || policies.length !== 1 || policies[0] !== head.childNodes[1] ||
      attr(head.childNodes[0], 'charset') !== 'utf-8') throw Error('Unexpected release head layout');
  const content = anchors[0].attrs.find(item => item.name === 'content');
  const prefix = () => serializeOuter(root).slice(0, -'<body></body></html>'.length);
  if (!content || prefix() !== html.slice(doctype.length, split)) throw Error('Unexpected release head serialization');
  const recorded = content.value;
  content.value = maskedShellAnchor;
  const digest = () => createHash('sha512').update(prefix()).update(body).digest('hex');
  const full = digest();
  head.childNodes[1] = dom.createCommentNode(kdocsCspComment);
  const kdocs = digest();
  // Use the same two markers that the loader binds to the exact host fingerprint.
  const marker = text => dom.createCommentNode(text.slice(4, -3));
  head.childNodes.splice(1, 1);
  head.childNodes.unshift(marker(host.head));
  dom.insertBefore(root, marker(host.print), emptyBody);
  return {recorded, digests: {full, feishu: digest(), kdocs}};
}

export function verifyReleaseShells(html) {
  const {recorded, digests} = inspectShells(html);
  const refs = readShellAnchor(recorded);
  if (!refs || releaseShells.some(shell => refs[shell] !== digests[shell])) {
    throw Error('Release shell SHA-512 mismatch');
  }
  return digests;
}

export function sealReleaseShells(html) {
  const {recorded, digests} = inspectShells(html);
  if (recorded !== maskedShellAnchor) throw Error('Expected an empty release digest slot');
  const marker = 'name="release-sha512" content="';
  const final = html.replace(marker + recorded + '"', () => marker + formatShellAnchor(digests) + '"');
  verifyReleaseShells(final);
  return final;
}
