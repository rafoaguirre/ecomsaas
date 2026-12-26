import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { main: 'src/main.ts', operations: 'src/operations/main.ts' },
  format: ['esm'],
  dts: false,
  splitting: false,
  sourcemap: true,
  clean: true,
  target: 'node22',
});
