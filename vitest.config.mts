import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.toml' },
      miniflare: {
        bindings: {
          // Test values, so the suite does not depend on a developer's
          // .dev.vars (and therefore runs identically in CI). The Pinata API
          // is stubbed in the tests, so this JWT is never sent anywhere.
          PLUGIN_SECRET: 'test-plugin-secret-0123456789abcdef',
          PINATA_JWT: 'test-pinata-jwt',
        },
      },
    }),
  ],
});
