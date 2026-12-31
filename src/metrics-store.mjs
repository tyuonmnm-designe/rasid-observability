import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

const MAX_POINTS = 5000;
const MAX_EVENTS = 200;

export function createMetricsStore(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim()) throw new Error('A metrics store path is required');
  let writeQueue = Promise.resolve();
  return Object.freeze({
    async load() {
      try {
        const parsed = JSON.parse(await readFile(filePath, 'utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('invalid');
        return {
          points: Array.isArray(parsed.points) ? parsed.points.slice(-MAX_POINTS) : [],
          events: Array.isArray(parsed.events) ? parsed.events.slice(0, MAX_EVENTS) : [],
          alerts: Array.isArray(parsed.alerts) ? parsed.alerts.slice(0, 1000) : []
        };
      } catch (error) {
        if (error.code === 'ENOENT') return { points: [], events: [], alerts: [] };
        throw new Error('Unable to load persisted monitoring metrics');
      }
    },
    async save(snapshot) {
      const operation = writeQueue.then(async () => {
        await mkdir(dirname(filePath), { recursive: true, mode: 0o700 });
        const data = JSON.stringify({
          points: snapshot.points.slice(-MAX_POINTS),
          events: snapshot.events.slice(0, MAX_EVENTS),
          alerts: (snapshot.alerts || []).slice(0, 1000)
        });
        const temp = filePath + '.tmp';
        await writeFile(temp, data, { encoding: 'utf8', mode: 0o600 });
        await rename(temp, filePath);
      });
      writeQueue = operation.catch(() => {});
      return operation;
    }
  });
}
