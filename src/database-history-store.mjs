import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export function createDatabaseHistoryStore(filePath, maxRecords = 500) {
  if (typeof filePath !== 'string' || !filePath.trim()) throw new Error('A history file path is required');
  const limit = Math.min(5000, Math.max(50, Number(maxRecords) || 500));
  let writeQueue = Promise.resolve();
  return {
    async load() {
      try {
        const raw = await readFile(filePath, 'utf8');
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
        return Object.fromEntries(Object.entries(parsed).map(([id, events]) => [
          id, Array.isArray(events) ? events.slice(-limit) : []
        ]));
      } catch (error) {
        if (error.code === 'ENOENT') return {};
        throw new Error('Unable to read database history store');
      }
    },
    async save(snapshot) {
      const operation = writeQueue.then(async () => {
        await mkdir(dirname(filePath), { recursive: true, mode: 0o700 });
        const bounded = Object.fromEntries(Object.entries(snapshot).map(([id, events]) => [id, events.slice(-limit)]));
        const temp = filePath + '.tmp';
        await writeFile(temp, JSON.stringify(bounded), { encoding: 'utf8', mode: 0o600 });
        await rename(temp, filePath);
      });
      writeQueue = operation.catch(() => {});
      return operation;
    }
  };
}
