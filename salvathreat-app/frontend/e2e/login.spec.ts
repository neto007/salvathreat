import { test, expect } from "@playwright/test";

// Unauthenticated — runs with no storageState (see playwright.config.ts;
// the "chromium" project's storageState only applies once "setup" has run,
// but a fresh browser context here still starts logged out).
test.use({ storageState: { cookies: [], origins: [] } });

test("shows an error on invalid credentials", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Email").fill("nobody@example.com");
  await page.getByLabel("Password").fill("wrong-password");
  await page.getByRole("button", { name: "Sign In" }).click();

  await expect(page.getByText(/incorrect email or password/i)).toBeVisible({
    timeout: 10_000,
  });
  await expect(page).toHaveURL(/\/login/);
});

test("redirects unauthenticated visitors to /login", async ({ page }) => {
  await page.goto("/products");
  await expect(page).toHaveURL(/\/login/);
});
