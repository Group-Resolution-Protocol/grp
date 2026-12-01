import { readFileSync, writeFileSync } from "node:fs";
import { coordinationContract } from "./coordination-contract.mjs";
const path = new URL(
  "../docs/reference/openapi/grp-coordination-candidate.openapi.json",
  import.meta.url,
);
const content = `${JSON.stringify(coordinationContract, null, 2)}\n`;
if (process.argv.includes("--check")) {
  if (readFileSync(path, "utf8") !== content)
    throw new Error("Candidate OpenAPI is stale; run npm run contract:candidate:generate");
} else {
  writeFileSync(path, content);
}
console.log("Candidate contract matches public source; this is not live host certification.");

// Separate versioned subsets. Never overwrite or relabel the frozen base file.
// GRP 1.0 is the same coordination contract as 0.2 under its stable label, so
// both files come from one source and differ only in the fields listed here.
// Shared descriptions that call the released contract a candidate or a draft.
const wording = [
  ["Successful candidate response;", "Successful response;"],
  ["listed in the draft guide.", "listed in the coordination guide."],
];
const releases = [
  {
    version: "0.2",
    title: "GRP 0.2 coordination REST/token profile",
    description:
      "GRP 0.2 coordination subset, identical to the 1.0 subset under its earlier label; inherits unchanged base decision/receipt contracts. Not full protocol certification. See /specification/contract.",
    acceptExample: "0.1, 0.2",
    wording,
    file: "grp-v0.2-coordination.openapi.json",
  },
  {
    version: "1.0",
    title: "GRP 1.0 coordination REST/token profile",
    description:
      "GRP 1.0 coordination subset, identical to the 0.2 subset; inherits unchanged base decision/receipt contracts. Not full protocol certification. See /specification/contract.",
    acceptExample: "0.1, 0.2, 1.0",
    status: "stable",
    wording,
    file: "grp-v1.0-coordination.openapi.json",
  },
];
for (const release of releases) {
  const versioned = structuredClone(coordinationContract);
  versioned.info = {
    ...versioned.info,
    title: release.title,
    version: release.version,
    description: release.description,
  };
  if (release.status) versioned["x-grp-status"] = release.status;
  versioned["x-grp-profile"] = "coordination-rest-token";
  versioned["x-grp-base-contract"] = "grp-v0.1.openapi.json";
  for (const [route, item] of Object.entries(versioned.paths)) {
    if (route.includes("working-signals")) {
      delete versioned.paths[route];
      continue;
    }
    for (const [method, operation] of Object.entries(item)) {
      if (!["get", "post", "put", "patch", "delete"].includes(method)) continue;
      operation.parameters = [
        ...(operation.parameters ?? []),
        {
          name: "X-GRP-Accept-Protocol",
          in: "header",
          required: method !== "get",
          description: `Comma-separated protocol versions supported by the caller; must include ${release.version}. Missing on a mutation or incompatible yields 409 before dispatch.`,
          schema: { type: "string", example: release.acceptExample },
        },
      ];
      operation.responses["409"] = {
        description:
          "Protocol version not accepted, or resource conflict. Inspect error.code; version rejection dispatches no operation.",
        content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
      };
      for (const response of Object.values(operation.responses)) {
        response.headers = {
          ...(response.headers ?? {}),
          "X-GRP-Protocol-Version": { schema: { const: release.version } },
        };
      }
    }
  }
  const versionedPath = new URL(`../docs/reference/openapi/${release.file}`, import.meta.url);
  let versionedContent = `${JSON.stringify(versioned, null, 2)}\n`;
  for (const [from, to] of release.wording ?? []) {
    versionedContent = versionedContent.replaceAll(from, to);
  }
  if (process.argv.includes("--check")) {
    if (readFileSync(versionedPath, "utf8") !== versionedContent)
      throw new Error(`Versioned coordination contract is stale: ${release.file}`);
  } else writeFileSync(versionedPath, versionedContent);
}
