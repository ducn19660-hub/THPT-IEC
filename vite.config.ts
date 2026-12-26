import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { localApiPlugin } from './server/localApiPlugin';

export default defineConfig({
  plugins: [react(), localApiPlugin(__dirname)],
  server: {
    port: 3000,
    host: true,
  },
});
