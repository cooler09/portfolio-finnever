import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [sveltekit()],
  server: {
    // Required: let Vite read the @finnever/types TS source from the workspace root.
    fs: { allow: ['../../'] },
  },
});
