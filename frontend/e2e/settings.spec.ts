import { createHmac, randomUUID } from "node:crypto";

import { expect, test } from "@playwright/test";


const API_ORIGIN = "http://127.0.0.1:8000";


function signInitData(user: { id: number }, botToken: string): string {
  const fields = {
    auth_date: String(Math.floor(Date.now() / 1_000)),
    query_id: `e2e-${randomUUID()}`,
    user: JSON.stringify({
      ...user,
      first_name: "E2E",
      language_code: "ru",
    }),
  };
  const checkString = Object.entries(fields)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
  const secret = createHmac("sha256", "WebAppData").update(botToken).digest();
  const hash = createHmac("sha256", secret).update(checkString).digest("hex");
  return new URLSearchParams({ ...fields, hash }).toString();
}


test("persists an authenticated cross-origin Mini App settings journey", async ({ page }) => {
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  if (!botToken) throw new Error("TELEGRAM_BOT_TOKEN is required for E2E");

  const initData = signInitData({ id: 424242 }, botToken);
  let authenticatedApiRequests = 0;
  let crossOriginApiResponses = 0;
  let successfulPreflights = 0;
  const failedApiRequests: string[] = [];
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  cdp.on("Network.responseReceived", (event) => {
    const allowOrigin = Object.entries(event.response.headers).find(
      ([name]) => name.toLowerCase() === "access-control-allow-origin",
    )?.[1];
    if (
      event.type === "Preflight" &&
      event.response.url.startsWith(`${API_ORIGIN}/api/`) &&
      event.response.status === 200 &&
      allowOrigin === "http://127.0.0.1:4173"
    ) {
      successfulPreflights += 1;
    }
  });

  page.on("request", (request) => {
    if (!request.url().startsWith(`${API_ORIGIN}/api/`)) return;
    const headers = request.headers();
    if (
      request.method() !== "OPTIONS" &&
      headers.authorization?.startsWith("tma ") &&
      headers["ngrok-skip-browser-warning"] === "1"
    ) {
      authenticatedApiRequests += 1;
    }
  });
  page.on("response", (response) => {
    if (
      response.url().startsWith(`${API_ORIGIN}/api/`) &&
      response.headers()["access-control-allow-origin"] === "http://127.0.0.1:4173"
    ) {
      crossOriginApiResponses += 1;
    }
  });
  page.on("requestfailed", (request) => {
    if (request.url().startsWith(`${API_ORIGIN}/api/`)) {
      failedApiRequests.push(`${request.method()} ${new URL(request.url()).pathname}`);
    }
  });

  await page.addInitScript(({ initData: signedData }) => {
    window.Telegram = {
      WebApp: {
        initData: signedData,
        ready() {},
        expand() {},
        close() {},
        BackButton: { show() {}, hide() {}, onClick() {}, offClick() {} },
        MainButton: {
          show() {},
          hide() {},
          setText() {},
          onClick() {},
          offClick() {},
          enable() {},
          disable() {},
        },
        themeParams: {},
      },
    };
    Object.defineProperty(window.Telegram, "WebApp", {
      configurable: false,
      writable: false,
      value: window.Telegram.WebApp,
    });
  }, { initData });

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Мои отчёты" })).toBeVisible();

  await page.getByRole("button", { name: "Создать отчёт" }).click();
  await page.getByLabel("Название").fill("E2E report");
  await page.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(page.getByRole("button", { name: "Добавить источник" })).toBeVisible();

  await page.getByRole("button", { name: "Добавить источник" }).click();
  await page.getByLabel("Тип источника").selectOption("rss");
  const sourceEditor = page.locator("form.source-editor");
  await sourceEditor.getByLabel("Название").fill("E2E RSS");
  await sourceEditor.getByLabel("Адрес RSS-ленты").fill("https://example.com/e2e.xml");
  await sourceEditor.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(page.getByText("E2E RSS", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: /Расписание/ }).click();
  await page.getByLabel("Тип расписания").selectOption("weekdays");
  await page.getByLabel("Время").fill("08:30");
  await page.locator("form.report-editor").getByRole("button", {
    name: "Сохранить",
    exact: true,
  }).click();
  await expect(page.locator("form.report-editor").getByRole("button", {
    name: "Сохранить",
    exact: true,
  })).toBeDisabled();

  await page.reload();
  await expect(page.getByText("E2E report", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /E2E report/ }).click();
  await page.getByRole("button", { name: /Основное/ }).click();
  await expect(page.getByLabel("Название")).toHaveValue("E2E report");
  await page.getByRole("button", { name: /Расписание/ }).click();
  await expect(page.getByLabel("Тип расписания")).toHaveValue("weekdays");
  await expect(page.getByLabel("Время")).toHaveValue("08:30");
  await expect(page.getByLabel("Часовой пояс")).toHaveValue("Europe/Moscow");
  await expect(page.getByText("E2E RSS", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Назад" }).click();
  await expect(page.getByRole("button", { name: /E2E report/ })).toContainText("1 источник");
  await page.getByRole("button", { name: "API-ключи" }).click();
  await expect(page.getByText("Ключ не добавлен", { exact: true })).toBeVisible();
  await expect(page.locator(".credential-mask")).toHaveCount(0);

  expect(failedApiRequests).toEqual([]);
  expect(authenticatedApiRequests).toBeGreaterThanOrEqual(8);
  expect(crossOriginApiResponses).toBeGreaterThanOrEqual(8);
  expect(successfulPreflights).toBeGreaterThan(0);
});
