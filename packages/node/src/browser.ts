import { spawn } from "node:child_process";

export interface SpawnedProcess {
  unref(): void;
  on(event: "error", listener: (err: Error) => void): unknown;
}

/** Injectable subset of `child_process.spawn`, for tests. */
export type SpawnLike = (
  command: string,
  args: string[],
  options: { detached: boolean; stdio: "ignore" },
) => SpawnedProcess;

/**
 * Best-effort: open a **web URL** in the user's default browser via the
 * platform opener. Every failure is swallowed — no opener, no display, SSH,
 * container — because headless is a *normal* path for the device flow: the user code and verification URI are already on screen and the
 * flow keeps polling regardless.
 *
 * The URL is server-supplied data, so it is parsed at this boundary: only
 * http(s) targets are ever handed to an OS opener (a non-web scheme is
 * silently refused — defense in depth behind the device-flow parse), and the
 * normalized `URL.href` is what gets spawned. On Windows the opener is
 * `rundll32 url.dll,FileProtocolHandler` (same as Go's stdlib), never
 * `cmd /c start`: rundll32 receives argv directly, so `&`/`|`/`^` in a
 * legitimate query string cannot split the command and `%VAR%` is never
 * expanded — `cmd` would do both to attacker-controllable input.
 */
export function openInBrowser(
  url: string,
  opts: { platform?: NodeJS.Platform; spawn?: SpawnLike } = {},
): void {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return;
  }
  if (target.protocol !== "http:" && target.protocol !== "https:") return;
  const href = target.href;

  const platform = opts.platform ?? process.platform;
  const spawnLike = opts.spawn ?? (spawn as unknown as SpawnLike);
  const [command, args] =
    platform === "darwin"
      ? ["open", [href] as string[]]
      : platform === "win32"
        ? ["rundll32", ["url.dll,FileProtocolHandler", href]]
        : ["xdg-open", [href]];
  try {
    const child = spawnLike(command, args, {
      detached: true,
      stdio: "ignore",
    });
    // `spawn` reports a missing executable asynchronously; an unhandled
    // "error" event would crash the host process.
    child.on("error", () => {});
    child.unref();
  } catch {
    // Synchronous spawn failure: same story, stay silent.
  }
}
