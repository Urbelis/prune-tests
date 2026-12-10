import type { E2EConfig } from 'e2e';
import { web } from '@e2e-dev/web';

export default {
  tests: 'tests/**/*.spec.ts',
  targets: [{
    name: 'chromium',
    engine: web(),
    app: { url: process.env.APP_URL ?? 'http://127.0.0.1:18065' },
  }],
  credentials: {
    member: {
      username: process.env.MM_USERNAME ?? 'prune-member',
      password: process.env.MM_PASSWORD ?? '',
    },
  },
} satisfies E2EConfig;
