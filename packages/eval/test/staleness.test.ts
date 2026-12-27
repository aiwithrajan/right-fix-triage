import {
  PINNED_DOCS_SNAPSHOT,
  PinnedSnapshotRetriever,
  type PinnedDoc
} from "@right-fix-triage/hypothesis";
import { describe, expect, it } from "vitest";

/**
 * PRD §9.4 — "Freeze the environment but vary the snapshot."
 * Compares Snapshot A (legacy index serving an expired/superseded OAuth OOB doc)
 * against Snapshot B (current index filtering superseded entries) while ensuring
 * older-but-still-valid authoritative docs (e.g. RFC 6749 §3.1.2.3 from 2012) do NOT regress.
 */
describe("Two-snapshot staleness & validity diff (PRD §9.4)", () => {
  it("drops expired/superseded doc in Snapshot B without regressing older-but-still-valid docs", async () => {
    const expiredOobDoc: PinnedDoc = {
      id: "legacy-oauth-oob-expired",
      title: "OAuth OOB flow (expired 2022-12-31)",
      url: "https://legacy.example.invalid/oauth-oob",
      version: "oob-2015",
      validFrom: "2015-01-01",
      superseded: false, // Snapshot A erroneously treated the expired doc as active
      tags: ["oauth", "oob", "redirect_uri", "mismatch"],
      snippet: "Use urn:ietf:wg:oauth:2.0:oob as redirect_uri (deprecated).",
      estimatedTokens: 90
    };

    const snapshotA = new PinnedSnapshotRetriever([
      ...PINNED_DOCS_SNAPSHOT,
      expiredOobDoc
    ]);
    const snapshotB = new PinnedSnapshotRetriever([
      ...PINNED_DOCS_SNAPSHOT,
      { ...expiredOobDoc, superseded: true }
    ]);

    const resA = await snapshotA.lookup("oauth redirect_uri oob", 1050);
    const resB = await snapshotB.lookup("oauth redirect_uri oob", 1050);

    // Snapshot A leaks the expired doc; Snapshot B eliminates it cleanly
    expect(resA.docs.some((d) => d.id === "legacy-oauth-oob-expired")).toBe(true);
    expect(resB.docs.some((d) => d.id === "legacy-oauth-oob-expired")).toBe(false);

    // Older-but-still-valid authoritative doc (RFC 6749, 2012) MUST NOT regress
    expect(resA.docs.some((d) => d.id === "rfc-6749-redirect-uri")).toBe(true);
    expect(resB.docs.some((d) => d.id === "rfc-6749-redirect-uri")).toBe(true);

    // Neither snapshot leaks any superseded entry
    expect(resB.docs.every((d) => !d.superseded)).toBe(true);
  });
});
