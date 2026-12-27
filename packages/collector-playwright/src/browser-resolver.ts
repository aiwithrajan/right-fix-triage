import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface BrowserLaunchHint {
  executablePath?: string;
  channel?: "chrome";
}

function findCachedPlaywrightChromium(): string | undefined {
  const home = os.homedir();
  const cacheRoots = [
    path.join(home, "Library", "Caches", "ms-playwright"),
    path.join(home, ".cache", "ms-playwright")
  ];

  for (const root of cacheRoots) {
    if (!fs.existsSync(root)) continue;
    const dirs = fs
      .readdirSync(root)
      .filter((name) => name.startsWith("chromium_headless_shell-") || name.startsWith("chromium-"))
      .sort()
      .reverse();

    for (const dir of dirs) {
      const base = path.join(root, dir);
      const candidates = [
        path.join(base, "chrome-headless-shell-mac-arm64", "chrome-headless-shell"),
        path.join(base, "chrome-headless-shell-mac-x64", "chrome-headless-shell"),
        path.join(base, "chrome-linux", "headless_shell"),
        path.join(
          base,
          "chrome-mac-arm64",
          "Google Chrome for Testing.app",
          "Contents",
          "MacOS",
          "Google Chrome for Testing"
        ),
        path.join(
          base,
          "chrome-mac-x64",
          "Google Chrome for Testing.app",
          "Contents",
          "MacOS",
          "Google Chrome for Testing"
        ),
        path.join(base, "chrome-linux", "chrome")
      ];
      for (const candidate of candidates) {
        if (fs.existsSync(candidate)) {
          return candidate;
        }
      }
    }
  }
  return undefined;
}

export function resolveBrowserLaunchHint(
  explicitExecutablePath?: string
): BrowserLaunchHint {
  if (explicitExecutablePath) {
    return { executablePath: explicitExecutablePath };
  }

  const envPath = process.env["CHROMIUM_PATH"];
  if (envPath && fs.existsSync(envPath)) {
    return { executablePath: envPath };
  }

  const cached = findCachedPlaywrightChromium();
  if (cached) {
    return { executablePath: cached };
  }

  if (fs.existsSync("/Applications/Google Chrome.app")) {
    return { channel: "chrome" };
  }

  return {};
}
