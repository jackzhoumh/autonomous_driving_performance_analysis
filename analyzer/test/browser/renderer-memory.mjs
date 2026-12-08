import fs from 'node:fs/promises';

export async function rendererMemory(session) {
  if (process.platform !== 'linux') return null;
  const processes = (await session.send('SystemInfo.getProcessInfo')).processInfo.filter(p => p.type === 'renderer');
  try {
    const readings = await Promise.all(processes.map(async p => {
      const rollup = await fs.readFile('/proc/' + p.id + '/smaps_rollup', 'utf8');
      return Number(/^Pss:\s+(\d+)/m.exec(rollup)[1]) / 1024;
    }));
    return readings.length ? readings.reduce((a, b) => a + b, 0) : null;
  } catch { return null; }
}
