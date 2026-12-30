// Read all workout records in one read-only transaction, including other lifters’ rows.
export const dbName = 'JackedAndTan2_LocalDB';
export const readRecords = page => page.evaluate(async dbName => {
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open(dbName);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const names = ['profiles', 'activeSessions', 'sessions', 'runs', 'demoSessions'];
  const tx = db.transaction(names);
  const result = Object.fromEntries(await Promise.all(names.map(name => new Promise((resolve, reject) => {
    const req = tx.objectStore(name).getAll();
    req.onsuccess = () => resolve([name, req.result]);
    req.onerror = () => reject(req.error);
  }))));
  db.close();
  return result;
}, dbName);
