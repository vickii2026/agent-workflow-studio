import { createConnection, createStore } from '../apps/server/src/mysql-store.mjs';

const id = process.argv[2];
if (!id || !/^[0-9a-f-]{36}$/i.test(id)) throw Error('Provide the reviewed successful Run ID');
const db = createConnection(process.env);
try { console.log('Accepted:', await createStore(db).acceptRun(id)); }
finally { await db.close(); }
