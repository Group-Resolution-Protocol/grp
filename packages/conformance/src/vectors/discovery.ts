import { withAcceptProtocol } from "../http.js";
import type { ConformanceCase } from "../types.js";

/**
 * Mechanism identifiers a v0.1 GRP room host may honestly advertise. This is
 * the public URL-room vocabulary, not the engine's internal generic_vote
 * helper.
 */
export const KNOWN_MECHANISMS = [
  "simple_majority",
  "supermajority",
  "plurality",
  "approval",
  "ranked_choice",
  "ranked_pairwise",
  "score_vote",
  "quadratic_vote",
] as const;

const KNOWN_MECHANISM_SET = new Set<string>(KNOWN_MECHANISMS);

export const validDiscoveryVector = {
  protocol: "grp/0.1",
  room_id: "urn:grp:room:board",
  issuer: "https://room.example",
  jwks_uri: "https://room.example/.well-known/jwks.json",
  transports: {
    rest: "https://room.example/api/rooms",
    mcp: "https://room.example/mcp",
  },
  mechanisms: [
    "simple_majority",
    "supermajority",
    "plurality",
    "approval",
    "ranked_choice",
    "ranked_pairwise",
    "score_vote",
    "quadratic_vote",
  ],
  conformance: {
    self_attested: true,
    validated: false,
  },
} as const;

export const discoveryCases: ConformanceCase[] = [
  {
    id: "core.discovery.valid_vector_shape",
    title: "discovery vector includes protocol, JWKS, transports, mechanisms, and conformance",
    profile: "core",
    run: () => validateDiscoveryDocument(validDiscoveryVector),
  },
  {
    id: "transport.discovery.target_well_known",
    title: "target serves a valid /.well-known/grp.json discovery document",
    profile: "transport",
    run: async ({ target }) => {
      if (!target) {
        throw new Error("transport profile requires --target=<base-url>");
      }
      const discoveryUrl = new URL("/.well-known/grp.json", target);
      const response = await fetch(discoveryUrl, { headers: withAcceptProtocol() });
      if (!response.ok) {
        throw new Error(`${discoveryUrl.toString()} returned ${response.status}`);
      }
      const body = (await response.json()) as unknown;
      validateDiscoveryDocument(body);
    },
  },
];

/**
 * The base operations these probes exercise are unchanged in GRP 0.2 and 1.0,
 * so a host may answer discovery with any of the three versions.
 */
const SUPPORTED_DISCOVERY_PROTOCOLS = new Set(["grp/0.1", "v0.1", "0.1", "0.2", "1.0"]);

export function validateDiscoveryDocument(doc: unknown): void {
  if (!doc || typeof doc !== "object") {
    throw new Error("discovery document must be an object");
  }
  const d = doc as Record<string, unknown>;
  const protocol = d.protocol ?? d.protocol_version ?? d.grp_version;
  if (typeof protocol !== "string" || !SUPPORTED_DISCOVERY_PROTOCOLS.has(protocol)) {
    throw new Error("discovery document must advertise GRP protocol version 0.1, 0.2 or 1.0");
  }
  if (typeof (d.jwks_uri ?? d.jwks_url) !== "string" && !("jwks" in d) && !Array.isArray(d.keys)) {
    throw new Error("discovery document must expose jwks_uri, jwks_url, embedded jwks, or keys");
  }
  if (!d.transports || typeof d.transports !== "object") {
    throw new Error("discovery document must include transports");
  }
  const transports = d.transports as Record<string, unknown>;
  if (typeof transports.rest !== "string" && typeof transports.mcp !== "string") {
    throw new Error("discovery document must advertise at least one rest or mcp transport URL");
  }
  const mechanisms = d.mechanisms ?? d.mechanisms_supported;
  if (
    !Array.isArray(mechanisms) ||
    mechanisms.length === 0 ||
    !mechanisms.every((m) => typeof m === "string")
  ) {
    throw new Error("discovery document must advertise at least one mechanism");
  }
  if (!mechanisms.some((m) => KNOWN_MECHANISM_SET.has(m))) {
    throw new Error(
      `discovery document must advertise at least one known GRP mechanism (got: ${mechanisms.join(", ")})`,
    );
  }
  if (!d.conformance || typeof d.conformance !== "object") {
    throw new Error("discovery document must include conformance metadata");
  }
}
