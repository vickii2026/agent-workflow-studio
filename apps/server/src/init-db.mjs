import { createConnection, initializeSchema } from './mysql-store.mjs';

const connection = createConnection(process.env);
try {
  await initializeSchema(connection);
  process.stdout.write('MySQL schema ready\n');
} finally {
  await connection.close();
}
