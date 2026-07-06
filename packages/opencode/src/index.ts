import { createBatonlinkPlugin } from "./plugin.js";

/**
 * The opencode plugin entry. opencode imports this package and loads every
 * exported plugin function, so the entry exports exactly one — the
 * factory's product with real side effects. Everything else the package
 * offers (projection, names, the testable factory) lives in sibling modules
 * that tests import directly, never re-exported here (a re-exported helper
 * function would be invoked as a plugin).
 *
 * Install: add `"@batonlink/opencode"` to the `plugin` array in
 * `opencode.json` (global or project). The `config` hook then injects the
 * `/batonlink` publish command; login / logout are agent-invocable tools.
 */
export const BatonlinkOpencode = createBatonlinkPlugin();
