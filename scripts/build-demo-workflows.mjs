import { fileURLToPath } from 'node:url';
import { writeWorkflowSnapshot } from './draft-builder.mjs';

const output = fileURLToPath(new URL('../dist/demo-workflows/', import.meta.url));
for (const name of ['quiz-demo', 'creative-demo']) {
  const root = fileURLToPath(new URL(`../demos/${name}/draft/`, import.meta.url));
  const file = await writeWorkflowSnapshot(root, output);
  process.stdout.write(`Built ${file.split('/').at(-1)}\n`);
}
