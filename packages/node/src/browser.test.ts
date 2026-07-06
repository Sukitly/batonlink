import type { SpawnedProcess, SpawnLike } from "./browser.js";
import { openInBrowser } from "./browser.js";

function recordingSpawn() {
  const calls: Array<{
    command: string;
    args: string[];
    options: { detached: boolean; stdio: "ignore" };
  }> = [];
  const events: string[] = [];
  let unrefed = 0;
  const spawn: SpawnLike = (command, args, options) => {
    calls.push({ command, args, options });
    const child: SpawnedProcess = {
      unref: () => {
        unrefed += 1;
      },
      on: (event) => {
        events.push(event);
        return child;
      },
    };
    return child;
  };
  return {
    spawn,
    calls,
    events,
    unrefCount: () => unrefed,
  };
}

describe("openInBrowser", () => {
  it.each([
    ["darwin", "open", ["https://x/device?user_code=A"]],
    ["linux", "xdg-open", ["https://x/device?user_code=A"]],
    [
      "win32",
      "rundll32",
      ["url.dll,FileProtocolHandler", "https://x/device?user_code=A"],
    ],
  ] as const)("spawns the %s opener detached with ignored stdio", (platform, command, args) => {
    const r = recordingSpawn();
    openInBrowser("https://x/device?user_code=A", {
      platform,
      spawn: r.spawn,
    });
    expect(r.calls).toEqual([
      {
        command,
        args: [...args],
        options: { detached: true, stdio: "ignore" },
      },
    ]);
    expect(r.unrefCount()).toBe(1);
  });

  it("passes a multi-parameter URL as one verbatim argument on win32 (no shell, no & splitting)", () => {
    // The URL is server-supplied data. rundll32 receives argv directly —
    // there is no cmd.exe to interpret `&`, `|`, `^` or expand `%VAR%`.
    const url = "https://x/device?user_code=A&flow=B%20C";
    const r = recordingSpawn();
    openInBrowser(url, { platform: "win32", spawn: r.spawn });
    expect(r.calls).toEqual([
      {
        command: "rundll32",
        args: ["url.dll,FileProtocolHandler", url],
        options: { detached: true, stdio: "ignore" },
      },
    ]);
  });

  it.each([
    ["file URL", "file:///etc/passwd"],
    ["javascript URL", "javascript:alert(1)"],
    ["unparseable string", "not a url"],
  ])("refuses to spawn anything for a non-http(s) target (%s)", (_name, url) => {
    // openInBrowser's semantic is "open a *web* URL"; anything else from
    // the (untrusted) server must never reach an OS protocol handler.
    const r = recordingSpawn();
    openInBrowser(url, { platform: "linux", spawn: r.spawn });
    openInBrowser(url, { platform: "win32", spawn: r.spawn });
    openInBrowser(url, { platform: "darwin", spawn: r.spawn });
    expect(r.calls).toEqual([]);
  });

  it("attaches an error listener so a missing opener cannot crash the process", () => {
    const r = recordingSpawn();
    openInBrowser("https://x", { platform: "linux", spawn: r.spawn });
    expect(r.events).toContain("error");
  });

  it("swallows a synchronous spawn failure (headless is a normal path)", () => {
    const spawn: SpawnLike = () => {
      throw new Error("ENOENT");
    };
    expect(() =>
      openInBrowser("https://x", { platform: "linux", spawn }),
    ).not.toThrow();
  });
});
