import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { index: 'src/index.ts', access: 'src/access.ts' },
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  clean: true,
  splitting: false,
  treeshake: true,
});
