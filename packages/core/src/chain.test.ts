import { buildChain } from "./chain.js";
import type { Message } from "./wire.js";

describe("buildChain", () => {
  const messages: Message[] = [
    { role: "user", content: "a" },
    { role: "assistant", content: [{ type: "text", text: "b" }] },
    { role: "user", content: "c" },
  ];

  it("links entries into a single linear chain (root parentId=null, rest → previous)", () => {
    let n = 0;
    const entries = buildChain(messages, () => `id-${n++}`);
    expect(entries).toEqual([
      { id: "id-0", parentId: null, message: messages[0] },
      { id: "id-1", parentId: "id-0", message: messages[1] },
      { id: "id-2", parentId: "id-1", message: messages[2] },
    ]);
  });

  it("preserves time order of the input messages", () => {
    const entries = buildChain(messages);
    expect(entries.map((e) => e.message)).toEqual(messages);
  });

  it("returns [] for no messages", () => {
    expect(buildChain([])).toEqual([]);
  });

  it("generates unique ids by default", () => {
    const entries = buildChain(messages);
    const ids = new Set(entries.map((e) => e.id));
    expect(ids.size).toBe(messages.length);
    expect(entries[0].parentId).toBeNull();
  });
});
