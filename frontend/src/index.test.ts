import { describe, expect, it } from "vitest";
import productionIndex from "../index.html?raw";

describe("production index", () => {
  it("loads the Telegram Web App bridge before the application module", () => {
    const bridge = productionIndex.indexOf(
      'src="https://telegram.org/js/telegram-web-app.js"',
    );
    const appModule = productionIndex.indexOf('src="/src/main.tsx"');

    expect(bridge).toBeGreaterThan(-1);
    expect(bridge).toBeLessThan(appModule);
    expect(bridge).toBeLessThan(productionIndex.indexOf("</head>"));
  });
});
