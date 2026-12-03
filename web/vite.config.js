import { defineConfig } from 'vite';

// Configuration Vite : chemins relatifs (base './') pour fonctionner dans l'APK
// Capacitor comme sur n'importe quel hébergement statique.
export default defineConfig({
  base: './',
  build: {
    target: 'es2020',
    outDir: 'dist',
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 1500,
  },
  server: { port: 5173 },
});
