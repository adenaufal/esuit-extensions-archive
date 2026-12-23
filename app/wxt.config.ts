import { defineConfig } from 'wxt';
import preact from '@preact/preset-vite';
import { brand } from './src/brand';
import { platformMetas } from './src/platforms/meta';

export default defineConfig({
  srcDir: 'src',
  vite: () => ({ plugins: [preact()] }),
  manifest: {
    name: brand.name,
    description: brand.description,
    permissions: ['storage', 'unlimitedStorage', 'downloads'],
    host_permissions: platformMetas.flatMap((m) => m.matches),
  },
});
