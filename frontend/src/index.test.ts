import { describe, expect, it } from "vitest";
import productionIndex from "../index.html?raw";
import securityHeaders from "../public/_headers?raw";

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

  it("ships Pages security headers without blocking the Telegram bridge or API", () => {
    expect(securityHeaders).toContain("Content-Security-Policy:");
    expect(securityHeaders).toContain("script-src 'self' https://telegram.org");
    expect(securityHeaders).toContain("connect-src 'self' https://*.ngrok.dev https://*.ngrok-free.app");
    expect(securityHeaders).toContain("frame-ancestors https://web.telegram.org https://*.telegram.org");
    expect(securityHeaders).toContain("X-Content-Type-Options: nosniff");
    expect(securityHeaders).not.toContain("X-Frame-Options");
  });
});
