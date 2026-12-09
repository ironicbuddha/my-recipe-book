import {
  publisherRedirects,
  retirementRedirects,
  withdrawalRoutes,
} from './src/lib/library.ts';

export const config = {
  buildCommand:
    process.env.VERCEL_ENV === 'preview' &&
    process.env.VERCEL_GIT_COMMIT_REF === 'preview/issue-61-review'
      ? 'pnpm release:verify && node scripts/preview-issue-61.mjs'
      : 'pnpm release:verify',
  outputDirectory: 'dist',
  redirects: [
    ...Object.entries({
      ...publisherRedirects(),
      ...retirementRedirects(),
    }).map(([source, redirect]) => ({
      destination: redirect.destination,
      source,
      statusCode: 301,
    })),
  ],
  routes: withdrawalRoutes().map((source) => ({
    dest: '/withdrawn-recipe/',
    src: source,
    status: 410,
  })),
};
