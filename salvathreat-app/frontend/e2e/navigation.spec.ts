import { test, expect } from "@playwright/test";

test("dashboard loads after authentication", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("Dashboard").first()).toBeVisible();
});

test("can navigate to Products, Data Assets, and Component Library", async ({ page }) => {
  await page.goto("/");

  await page.getByRole("link", { name: "Products" }).click();
  await expect(page).toHaveURL(/\/products$/);
  await expect(page.getByRole("button", { name: /new product/i })).toBeVisible();

  await page.goto("/data-assets");
  await expect(page).toHaveURL(/\/data-assets$/);

  await page.goto("/component-library");
  await expect(page).toHaveURL(/\/component-library$/);
});
