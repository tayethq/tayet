import { defineConfig, devices } from '@playwright/test'

// Browser E2E tier (ADR-060). Runs against the dev-stack (Synapse/MAS/Dex/escrow up) with the SPA
// served by `vite preview` from `dist/` on the port of the stack namespace (TAYET_SPA_PORT; default
// 5173, the redirect_uri of the MAS client in infra/dev-stack/mas/config.yaml; the 2a render shifts
// it along with the namespace — PLANO-CI-INTEGRACAO §8.R2). `dist/` must be built first with the VITE_* the stack
// expects — CI builds it in its own step; locally `npm run build` reads client/.env.local.
//
// Admission rule (ADR-060 D1): only scenarios that need a real browser live here. Selectors are
// role/text as the user sees them (D3). e2e/ imports only test/support (D4, enforced by eslint).
const CI = !!process.env.CI
const SPA_PORT = process.env.TAYET_SPA_PORT ?? '5173'
// How many spec files run at the same time against the one stack: TAYET_E2E_WORKERS, default 1. Anything
// other than a whole number from 1 to 4 is a config error, never a silent fallback.
const WORKERS = ((raw: string | undefined): number => {
  if (raw === undefined) return 1
  if (!/^[1-4]$/.test(raw)) throw new Error(`TAYET_E2E_WORKERS must be a whole number from 1 to 4, got "${raw}"`)
  return Number(raw)
})(process.env.TAYET_E2E_WORKERS)
// The agent specs share the tai/ugo pair (e2e/fixtures/users.ts) and the pair's rooms, so they get their own
// project, held to one worker: they run one after the other whatever WORKERS is.
const AGENT_PAIR_SPECS = [
  /agent-approval\.spec\.ts$/,
  /agent-approvers\.spec\.ts$/,
  /agent-commands\.spec\.ts$/,
  /agent-forms\.spec\.ts$/,
  /agent-group\.spec\.ts$/,
  /agent-panel\.spec\.ts$/,
  /agent-sidecar\.spec\.ts$/,
]

export default defineConfig({
  testDir: 'e2e',
  // Flake is registered (issue #7 rule), never masked.
  retries: 0,
  // One shared stack, and the scenarios log real users in. The unit of parallelism is the spec file: the
  // tests inside a file always run in order (no fullyParallel), and up to WORKERS files run at the same
  // time, each with its own users (e2e/fixtures/users.ts). The agent pair's project is held to one worker.
  // In CI the E2E runs beside the integration surface against that stack (PLANO-CI-INTEGRACAO §8.R5).
  workers: WORKERS,
  forbidOnly: CI,
  use: {
    baseURL: `http://localhost:${SPA_PORT}`,
    // ADR-060 D5: no trace in CI — it would carry the session blob from localStorage, the
    // Authorization headers and the IdP password POST. Local runs keep it on failure.
    // Exception (ADR-064, Aceito): the nightly soak job (never a PR gate) sets E2E_TRACE_IN_CI=1 and
    // keeps the trace on failure — dev-stack throwaway credentials only, short retention.
    trace: CI && process.env.E2E_TRACE_IN_CI !== '1' ? 'off' : 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  projects: [
    // The desktop suite. The narrow specs belong to the phone project only, the push specs to the push project,
    // the agent pair's specs to the agent-pair project.
    {
      name: 'chromium',
      testIgnore: [/\.narrow\.spec\.ts$/, /\.push\.spec\.ts$/, ...AGENT_PAIR_SPECS],
      use: { ...devices['Desktop Chrome'] },
    },
    // The desktop specs that share the tai/ugo pair, one at a time (see AGENT_PAIR_SPECS).
    { name: 'agent-pair', testMatch: AGENT_PAIR_SPECS, workers: 1, use: { ...devices['Desktop Chrome'] } },
    // A phone-sized Chromium with touch, running only the narrow specs (no WebKit, no second full suite).
    {
      name: 'phone',
      testMatch: /\.narrow\.spec\.ts$/,
      testIgnore: /\.push\.spec\.ts$/,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
        deviceScaleFactor: 3,
      },
    },
    // ADR-117 (PLANO-MOBILE §0.25 N2): only the push specs, on the full Chromium build — the headless shell above
    // keeps notifications denied, so neither the service worker's notifications nor a push can be seen there.
    { name: 'push', testMatch: /\.push\.spec\.ts$/, use: { ...devices['Desktop Chrome'], channel: 'chromium' } },
  ],
  webServer: {
    command: `npm run preview -- --port ${SPA_PORT} --strictPort`,
    url: `http://localhost:${SPA_PORT}`,
    reuseExistingServer: !CI,
  },
})
