/** The order in the release-sha512 meta is part of the standalone HTML format. */
export const releaseShells = ['full', 'feishu', 'kdocs'] as const;
export type ReleaseShell = typeof releaseShells[number];
export type ShellDigests = Record<ReleaseShell, string>;
export const maskedShellAnchor = 'v3:::';
export const kdocsCspComment = ' [sanitized: meta CSP removed] ';

export function formatShellAnchor(digests: ShellDigests): string {
  return ['v3', ...releaseShells.map(shell => digests[shell])].join(':');
}

export function readShellAnchor(value: string): ShellDigests | undefined {
  const [version, ...hashes] = value.split(':');
  if (version !== 'v3' || hashes.length !== releaseShells.length ||
      !hashes.every(hash => /^[0-9a-f]{128}$/.test(hash)) ||
      new Set(hashes).size !== hashes.length) return undefined;
  const [full, feishu, kdocs] = hashes;
  return {full, feishu, kdocs};
}
