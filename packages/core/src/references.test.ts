import { InvalidReferenceError } from "./errors.js";
import { parseReferences } from "./references.js";

describe("parseReferences", () => {
  it("treats absent or empty input as no references", () => {
    expect(parseReferences(undefined)).toBeUndefined();
    expect(parseReferences(null)).toBeUndefined();
    expect(parseReferences([])).toBeUndefined();
  });

  it("keeps https links and drops absent optional fields", () => {
    expect(
      parseReferences([
        { url: "https://example.com/a", title: "A", description: "d" },
        { url: "https://example.com/b" },
      ]),
    ).toEqual([
      { url: "https://example.com/a", title: "A", description: "d" },
      { url: "https://example.com/b" },
    ]);
  });

  it("rejects a non-https url without echoing it", () => {
    let error: unknown;
    try {
      parseReferences([{ url: "http://insecure.example/secret" }]);
    } catch (thrown) {
      error = thrown;
    }
    expect(error).toBeInstanceOf(InvalidReferenceError);
    expect((error as Error).message).not.toContain("insecure.example");
    expect((error as Error).message).not.toContain("secret");
  });

  it("rejects an unparseable url", () => {
    expect(() => parseReferences([{ url: "not a url" }])).toThrow(
      InvalidReferenceError,
    );
  });

  it("rejects a non-array value and non-object items", () => {
    expect(() => parseReferences("https://x.example")).toThrow(
      InvalidReferenceError,
    );
    expect(() => parseReferences([42])).toThrow(InvalidReferenceError);
  });

  it("rejects a non-string title or description", () => {
    expect(() =>
      parseReferences([{ url: "https://x.example", title: 1 }]),
    ).toThrow(InvalidReferenceError);
    expect(() =>
      parseReferences([{ url: "https://x.example", description: {} }]),
    ).toThrow(InvalidReferenceError);
  });
});
