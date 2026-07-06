import { readClientInfo } from "./client-info.js";

describe("readClientInfo", () => {
  it("reads name and version from the caller's own package manifest", () => {
    const info = readClientInfo(import.meta.url);
    expect(info.name).toBe("@batonlink/node");
    expect(info.version).toMatch(/^\d+\.\d+\.\d+/);
  });
});
