import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';

const loginPath = process.env.MYSQL_ROOT_LOGIN_PATH ?? 'local';
const run = (sql) => spawnSync('mysql', [`--login-path=${loginPath}`, '--batch', '--skip-column-names'], {
  input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
});
const socket = run('SELECT @@socket;');
if (socket.status !== 0) throw Error('Local MySQL login path is unavailable');
const password = randomBytes(24).toString('hex');
const setup = run(`CREATE DATABASE IF NOT EXISTS agent_workflow_studio CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS 'agent_workflow_local'@'localhost' IDENTIFIED BY '${password}';
ALTER USER 'agent_workflow_local'@'localhost' IDENTIFIED BY '${password}';
GRANT ALL PRIVILEGES ON agent_workflow_studio.* TO 'agent_workflow_local'@'localhost';`);
if (setup.status !== 0) throw Error('Could not create local MySQL database and user');
let preserved = '';
try { preserved = readFileSync('.env.local', 'utf8').split('\n').filter(line =>
  !/^(MYSQL_DATABASE|MYSQL_USER|MYSQL_PASSWORD|MYSQL_SOCKET|PORT)=/.test(line)).join('\n').trim(); }
catch { /* first local setup */ }
writeFileSync('.env.local', `MYSQL_DATABASE=agent_workflow_studio\nMYSQL_USER=agent_workflow_local\nMYSQL_PASSWORD=${password}\nMYSQL_SOCKET=${socket.stdout.trim()}\nPORT=4346\n${preserved ? `${preserved}\n` : ''}`, { mode: 0o600 });
chmodSync('.env.local', 0o600);
process.stdout.write('Local MySQL credentials written to ignored .env.local\n');
