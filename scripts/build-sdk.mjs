import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const root = fileURLToPath(new URL('../packages/workflow-sdk/', import.meta.url));
const base = { root, configFile: false, esbuild: { jsx: 'automatic' } };
await build({ ...base, build: { lib: { entry: { client: root + 'src/client.ts',
  WorkflowLauncher: root + 'src/WorkflowLauncher.tsx' }, formats: ['es'], fileName: (_, name) => name + '.js' },
  rollupOptions: { external: ['react', 'react/jsx-runtime'] } } });
await build({ ...base, build: { emptyOutDir: false, lib: { entry: root + 'src/client.ts',
  formats: ['umd'], name: 'WorkflowStudio', fileName: () => 'studio.umd.cjs' } } });
