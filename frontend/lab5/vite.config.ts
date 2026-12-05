import analog from '@analogjs/platform';
import { defineConfig } from 'vite';

export default defineConfig(() => ({
  build: {
    target: ['es2022'],
  },
  resolve: {
    mainFields: ['module'],
  },
  css: {
    preprocessorOptions: {
      scss: {
        loadPaths: ['src/styles_include'],
      },
    },
  },
  server: {
    host: '0.0.0.0',
    port: 4000,
    allowedHosts: true,
  },
  plugins: [
    analog({
      ssr: true,
      apiPrefix: 'ssr',
      prerender: { routes: [] },
      nitro: {
        routeRules: {
          '/assets/**': { headers: { 'cache-control': 'public, max-age=31536000, immutable' } },
          '/assets/icons/**': { headers: { 'cache-control': 'public, max-age=604800' } },
          '/assets/images/**': { headers: { 'cache-control': 'public, max-age=604800' } },
        },
      },
    }),
  ],
}));
