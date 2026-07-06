import type { ClientInfo } from "@batonlink/core";
import { readClientInfo } from "@batonlink/node";

/**
 * Provenance identity sent as the payload's `client` field: the package name
 * and version stay single-sourced in this package's own `package.json`.
 */
export const CLIENT_INFO: ClientInfo = readClientInfo(import.meta.url);
