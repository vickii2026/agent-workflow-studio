import { randomBytes } from 'node:crypto';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';

const file = '.env.local';
let content;
try { content = readFileSync(file, 'utf8'); }
catch { throw Error('Create .env.local from .env.example or run db:setup-local first'); }
const names = ['STUDIO_VIEWER_TOKEN', 'STUDIO_OPERATOR_TOKEN', 'STUDIO_ADMIN_TOKEN', 'STUDIO_SESSION_SECRET'];
for (const name of names) {
  const pattern = new RegExp(`^${name}=(.*)$`, 'm');
  const current = pattern.exec(content)?.[1];
  if (current && !current.startsWith('replace_')) continue;
  const line = `${name}=${randomBytes(32).toString('base64url')}`;
  if (current !== undefined) content = content.replace(pattern, line);
  else content += `${content.endsWith('\n') ? '' : '\n'}${line}\n`;
}
writeFileSync(file, content, { mode: 0o600 });
chmodSync(file, 0o600);
process.stdout.write('Local authentication credentials updated in ignored .env.local\n');
