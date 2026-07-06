import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [sveltekit()],
  // Load the monorepo root .env (PUBLIC_API_URL) instead of a per-app one.
  envDir: '../../',
  server: {
    // Required: let Vite read the @finnever/types TS source from the workspace root.
    fs: { allow: ['../../'] },
  },
});
