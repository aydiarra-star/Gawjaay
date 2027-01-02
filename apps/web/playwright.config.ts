import { defineConfig, devices } from '@playwright/test';

/**
 * E2E : vérifie les parcours réels contre l'API et le build de production du web.
 * Les deux serveurs sont démarrés automatiquement par Playwright.
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  retries: 0,
  // `github` produit des annotations lisibles dans l'interface Actions : sans
  // elles, un échec ne laisse que « exit code 1 » quand les journaux complets ne
  // sont pas accessibles.
  reporter: [['list'], ['github'], ['html', { open: 'never' }]],
  use: {
    baseURL: 'http://localhost:4173',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile', use: { ...devices['Pixel 5'] } },
    { name: 'webkit-desktop', use: { ...devices['Desktop Safari'] } },
    { name: 'iphone-safari', use: { ...devices['iPhone 13'] } },
  ],
  webServer: [
    {
      command: 'cd ../api && node dist/server.js',
      url: 'http://localhost:4000/api/v1/health',
      reuseExistingServer: true,
      timeout: 60_000,
      env: {
        // NODE_ENV=test désactive les limiteurs de débit et le logger (voir
        // apps/api/src/app.ts) : indispensable pour une suite E2E complète.
        NODE_ENV: 'test',
        PORT: '4000',
        // Prisma résout les chemins SQLite RELATIFS depuis le dossier du schéma
        // (apps/api/prisma/). `./dev.db` pointe donc bien sur apps/api/prisma/dev.db.
        DATABASE_URL: 'file:./dev.db',
        JWT_ACCESS_SECRET: 'e2e-access-secret-0123456789abcdef012345',
        JWT_REFRESH_SECRET: 'e2e-refresh-secret-0123456789abcdef01234',
        FRONTEND_URL: 'http://localhost:4173',
        PAYMENTS_MODE: 'disabled',
      },
    },
    {
      command: 'npm run preview -- --port 4173 --strictPort',
      url: 'http://localhost:4173',
      reuseExistingServer: true,
      timeout: 60_000,
    },
  ],
});
