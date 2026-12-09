// @ts-check
import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import { publisherRedirects, retirementRedirects } from './src/lib/library.ts';

// https://astro.build/config
export default defineConfig({
  image: {
    remotePatterns: [{
      protocol: 'https',
      hostname: 'github.com',
      pathname: '/user-attachments/assets/364fc95d-a2df-4e1b-93d1-868bb2f789ce',
    }],
  },
  build: { redirects: true },
  redirects: {
    ...publisherRedirects(),
    ...retirementRedirects(),
  },
  site: 'https://recipes.carlokruger.com',
  integrations: [sitemap()],
});
