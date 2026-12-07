import { defineConfig } from "@playwright/test";
import { browserLaunchOptions } from "./scripts/verification/browser-options.mjs";
import { fixtureOrigin } from "./test/ui/fixture-environment.mjs";

const desktopProjects = [
  { name: "laptop-1100", viewport: { width: 1100, height: 600 }, grepInvert: /^(?!.*@repayment).*@behavior/ },
  { name: "desktop-1366", viewport: { width: 1366, height: 768 }, grepInvert: /@compact/ },
  { name: "desktop-1600", viewport: { width: 1600, height: 900 }, grepInvert: /@behavior|@compact/ },
  { name: "desktop-1920", viewport: { width: 1920, height: 1080 }, grepInvert: /@behavior|@compact/ },
];

export default defineConfig({
  testDir: "./test/ui",
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  workers: 1,
  timeout: 180_000,
  expect: {
    timeout: 8_000,
  },
  outputDir: ".runtime/playwright-results",
  reporter: "line",
  use: {
    baseURL: fixtureOrigin,
    browserName: "chromium",
    launchOptions: browserLaunchOptions(),
    colorScheme: "light",
    locale: "en-US",
    reducedMotion: "reduce",
    timezoneId: "UTC",
    screenshot: "off",
    trace: "off",
    video: "off",
  },
  projects: desktopProjects.map(({ name, viewport, grepInvert }) => ({
    name,
    grepInvert,
    use: { viewport },
  })),
  webServer: {
    command: "node test/ui/fixture-server.mjs",
    url: fixtureOrigin,
    reuseExistingServer: false,
    timeout: 15_000,
  },
});
