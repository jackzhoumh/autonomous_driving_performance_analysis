import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {defaultTreeAdapter as dom, parse, serializeOuter} from 'parse5';
import {formatShellAnchor, kdocsCspComment, maskedShellAnchor, readShellAnchor,
  releaseShells} from '../components/security/release-shell.ts';

const capture = gunzipSync(readFileSync(new URL('./fixtures/feishu-shell.json.gz', import.meta.url)));
const captureDigest = 'f2f054aa32893f2c6126795bc449886e10efd3f605437de3387e6251ba0e34253134a8d03a8029672d938fc3646055f941e0ca00fa2f6d7a0fe42ec0662457ae';
if (createHash('sha512').update(capture).digest('hex') !== captureDigest) {
  throw Error('Feishu preview capture SHA-512 mismatch');
}
const {nodes} = JSON.parse(capture);
export const feishuPolicy = nodes[0][1].find(([name]) => name === 'content')[1];

function capturedElement([tag, attributes, children]) {
  const attrs = attributes.map(([name, value]) => ({name, value}));
  const element = dom.createElement(tag, 'http://www.w3.org/1999/xhtml', attrs);
  for (const text of children) dom.insertText(element, text);
  return element;
}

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
  const [policy, guard, style, printStyle] = nodes.map(capturedElement);
  head.childNodes.splice(1, 1);
  head.childNodes.unshift(policy, guard, style);
  dom.insertBefore(root, printStyle, emptyBody);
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
