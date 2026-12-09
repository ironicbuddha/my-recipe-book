// @ts-check
import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import { publisherRedirects, retirementRedirects } from './src/lib/library.ts';

// https://astro.build/config
export default defineConfig({
  build: { redirects: true },
  redirects: {
    ...publisherRedirects(),
    ...retirementRedirects(),
  },
  site: 'https://recipes.carlokruger.com',
  integrations: [
    sitemap(),
    {
      name: 'issue-61-review',
      hooks: {
        'astro:build:done': async () => {
          if (process.env.VERCEL_ENV === 'preview' &&
              process.env.VERCEL_GIT_COMMIT_REF === 'preview/issue-61-review') {
            await import('./scripts/preview-issue-61.mjs');
          }
        },
      },
    },
  ],
});
