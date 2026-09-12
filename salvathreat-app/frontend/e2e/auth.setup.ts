import { test as setup, expect } from "@playwright/test";

const authFile = "e2e/.auth/user.json";

const email = process.env.E2E_EMAIL ?? "e2e-test@salvathreat.local";
const password = process.env.E2E_PASSWORD;

setup("authenticate", async ({ page }) => {
  if (!password) {
    throw new Error(
      "E2E_PASSWORD is required — run scripts/ensure-e2e-user.ts against the " +
        "target backend first, then export the same password here.",
    );
  }

  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign In" }).click();

  await expect(page.getByText("Dashboard").first()).toBeVisible({ timeout: 15_000 });
  await page.context().storageState({ path: authFile });
});
