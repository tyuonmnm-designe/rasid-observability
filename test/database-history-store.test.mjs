import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabaseHistoryStore } from '../src/database-history-store.mjs';

test('database history store persists bounded events and reloads after restart', async () => {
  const dir=await mkdtemp(join(tmpdir(),'rasid-history-'));
  const file=join(dir,'nested','history.json');
  try {
    const store=createDatabaseHistoryStore(file,50);
    const events=Array.from({length:55},(_,i)=>({type:'sample',at:String(i)}));
    await store.save({db:events,other:[{type:'disconnected',at:'x'}]});
    const restored=await createDatabaseHistoryStore(file,50).load();
    assert.equal(restored.db.length,50);
    assert.equal(restored.db[0].at,'5');
    assert.equal(restored.other[0].type,'disconnected');
    const mode=(await stat(file)).mode & 0o777;
    assert.equal(mode,0o600);
    const raw=await readFile(file,'utf8');
    assert.doesNotMatch(raw,/connectionString|password/i);
  } finally {
    await rm(dir,{recursive:true,force:true});
  }
});

test('database history store handles a missing file as empty history', async () => {
  const dir=await mkdtemp(join(tmpdir(),'rasid-history-empty-'));
  try {
    const store=createDatabaseHistoryStore(join(dir,'missing.json'));
    assert.deepEqual(await store.load(),{});
  } finally {
    await rm(dir,{recursive:true,force:true});
  }
});
