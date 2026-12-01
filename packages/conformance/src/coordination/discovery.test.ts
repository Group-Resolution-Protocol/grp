import { afterEach, describe, expect, it, vi } from "vitest";
import { runConformance } from "../runner.js";
import { validateDiscoveryDocument } from "../vectors/discovery.js";
import { validateCoordinationDiscovery } from "./discovery.js";
const doc = {
  protocol_version: "0.2",
  transports: { rest: "https://example.test/api/rooms", mcp: "https://example.test/mcp" },
  metadata: {
    coordination: {
      version: "0.2",
      profile: "rest-token",
      status: "candidate",
      transports: ["rest"],
      mutation_auth: ["participant_token"],
      mcp_tools: false,
      mandate_mutations: false,
    },
  },
};
const VECTOR_02_DIGEST = "sha256:8edce8262af880da6c75c2ec2465242a0684360fa9cb9d211f13ecfd690133e9";
const doc10 = {
  ...doc,
  protocol_version: "1.0",
  metadata: { coordination: { ...doc.metadata.coordination, version: "1.0", status: "stable" } },
};
afterEach(() => vi.unstubAllGlobals());
describe("version-specific conformance", () => {
  it("rejects contradictory transport and authentication declarations", () => {
    for (const patch of [
      { transports: ["rest", "mcp"] },
      { mutation_auth: ["participant_token", "mandate"] },
      { mcp_tools: true },
      { mandate_mutations: true },
    ]) {
      expect(() =>
        validateCoordinationDiscovery({
          ...doc,
          metadata: { coordination: { ...doc.metadata.coordination, ...patch } },
        }),
      ).toThrow(/Unsupported coordination/);
    }
  });
  it("runs the base probes on a newer host without relabelling their verdict", async () => {
    expect(() => validateDiscoveryDocument(doc)).not.toThrow(/protocol version/);
    expect(() => validateDiscoveryDocument({ ...doc, protocol_version: "9.9" })).toThrow(
      /0\.1, 0\.2 or 1\.0/,
    );
    expect(() => validateCoordinationDiscovery(doc)).not.toThrow();
    await expect(runConformance({ protocolVersion: "0.2" })).rejects.toThrow(/only 0.1/);
    await expect(
      runConformance({ profile: "coordination-discovery", target: "https://example.test" }),
    ).rejects.toThrow(/protocol=0.2/);
    await expect(runConformance({ protocolVersion: "1.0" })).rejects.toThrow(/only 0.1/);
    expect(() => validateDiscoveryDocument(doc10)).not.toThrow(/protocol version/);
  });
  it("keeps the 0.2 and 1.0 declarations separate", () => {
    expect(() => validateCoordinationDiscovery(doc10, "1.0")).not.toThrow();
    expect(() => validateCoordinationDiscovery(doc10)).toThrow(/protocol_version 0.2/);
    expect(() => validateCoordinationDiscovery(doc, "1.0")).toThrow(/protocol_version 1.0/);
    for (const mixed of [
      { ...doc10, metadata: doc.metadata },
      {
        ...doc10,
        metadata: { coordination: { ...doc10.metadata.coordination, status: "candidate" } },
      },
    ])
      expect(() => validateCoordinationDiscovery(mixed, "1.0")).toThrow(/Unsupported coordination/);
    expect(() => validateCoordinationDiscovery({ ...doc, metadata: doc10.metadata })).toThrow(
      /Unsupported coordination/,
    );
  });
  it("checks a host that answers 1.0 to a caller listing 1.0 and 0.2 to a caller listing 0.2", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init) => {
        expect(init?.method ?? "GET").toBe("GET");
        const accept = new Headers(init?.headers).get("x-grp-accept-protocol");
        if (accept === "1.0")
          return Response.json(doc10, { headers: { "x-grp-protocol-version": "1.0" } });
        if (accept === "0.2")
          return Response.json(doc, { headers: { "x-grp-protocol-version": "0.2" } });
        return Response.json({ error: { code: "protocol.version_unsupported" } }, { status: 409 });
      }),
    );
    const options = { profile: "coordination-discovery", target: "https://example.test" } as const;
    const current = await runConformance({ ...options, protocolVersion: "1.0" });
    expect(current.protocol_version).toBe("grp/1.0");
    expect(current.summary.pass).toBe(2);
    expect(current.summary.fail).toBe(0);
    expect(current.conformance_statement).toContain("grp/1.0");
    expect(current.conformance_statement).toContain("NOT base transport");
    const earlier = await runConformance({ ...options, protocolVersion: "0.2" });
    expect(earlier.protocol_version).toBe("grp/0.2");
    expect(earlier.summary.pass).toBe(2);
    // The 0.2 declaration vector is unchanged by the addition of 1.0.
    expect(earlier.vector_set_digest).toBe(VECTOR_02_DIGEST);
    expect(current.vector_set_digest).not.toBe(earlier.vector_set_digest);
  });
  it("fails the 1.0 check against a host that only answers 0.2", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(doc, { headers: { "x-grp-protocol-version": "0.2" } })),
    );
    const report = await runConformance({
      profile: "coordination-discovery",
      protocolVersion: "1.0",
      target: "https://example.test",
    });
    expect(report.summary.fail).toBe(2);
  });
  it("labels a limited successful run honestly and performs only reads", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init) => {
        expect(init?.method ?? "GET").toBe("GET");
        return new Headers(init?.headers).get("x-grp-accept-protocol") === "0.2"
          ? Response.json(doc, { headers: { "x-grp-protocol-version": "0.2" } })
          : Response.json({ error: { code: "protocol.version_unsupported" } }, { status: 409 });
      }),
    );
    const report = await runConformance({
      profile: "coordination-discovery",
      protocolVersion: "0.2",
      target: "https://example.test",
    });
    expect(report.protocol_version).toBe("grp/0.2");
    expect(report.summary.pass).toBe(2);
    expect(report.conformance_statement).toContain("NOT base transport");
  });
});
