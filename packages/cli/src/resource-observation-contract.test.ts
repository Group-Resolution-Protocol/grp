import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runRoomCli } from "./room-cli.js";

const dirs: string[] = [];
afterEach(() => {
  for (const path of dirs.splice(0)) rmSync(path, { recursive: true, force: true });
});
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
function artifact(
  version: number,
  content = `Version ${version}: sha256:authored request_id:authored`,
) {
  return {
    artifact: { id: "f1", revision: `meta-${version}`, current_revision_id: `r${version}` },
    revision: {
      id: `r${version}`,
      ordinal: version,
      content,
      sha256: sha(content),
      blocks: [{ id: `b${version}`, number: 1, content, content_sha256: sha(content) }],
    },
    reviews: [],
  };
}
function fixture() {
  const path = mkdtempSync(join(tmpdir(), "grp-resource-contract-"));
  dirs.push(path);
  const config = join(path, "config.json");
  writeFileSync(
    config,
    JSON.stringify({
      providers: {},
      currentRoom: {
        baseUrl: "https://operator.example",
        slug: "room",
        token: "private-test-token",
        participantId: "p1",
        lastSeenSeq: 5,
        coordinationStateCapability: "absent",
      },
    }),
  );
  const output: string[] = [];
  const errors: string[] = [];
  const run = (args: string[], fetch: typeof globalThis.fetch, failOutput = false) =>
    runRoomCli(args, {
      env: { GRP_CONFIG: config },
      fetch,
      isInteractive: false,
      stdout: (text) => {
        if (failOutput) throw new Error("broken pipe");
        output.push(text);
      },
      stderr: (text) => errors.push(text),
    });
  return { path, config, output, errors, run };
}
describe("observed resource contract shared with hosted MCP", () => {
  it.each(["patch", "publish", "replace"])(
    "%s does not fetch an unseen version before a write",
    async (operation) => {
      const f = fixture();
      const patchFile = join(f.path, "patch.json");
      writeFileSync(
        patchFile,
        JSON.stringify({ edits: [{ op: "replace", block: 1, text: "Replacement" }] }),
      );
      const fetch = vi.fn(async () => json(artifact(2)));
      expect(
        await f.run(
          [
            "artifact",
            operation,
            "f1",
            ...(operation === "replace" ? ["1"] : []),
            "--action=a1",
            ...(operation === "patch" ? [`--file=${patchFile}`] : ["--content=Replacement"]),
          ],
          fetch,
        ),
      ).toBe(1);
      expect(fetch).not.toHaveBeenCalled();
      expect(f.errors.join("")).toContain("grp artifact read f1");
    },
  );
  it.each(["patch", "publish", "replace"])(
    "%s preserves the observed base and rejects intervening edits without retry",
    async (operation) => {
      const f = fixture();
      expect(await f.run(["artifact", "read", "f1"], async () => json(artifact(1)))).toBe(0);
      const patchFile = join(f.path, "patch.json");
      writeFileSync(
        patchFile,
        JSON.stringify({ edits: [{ op: "replace", block: 1, text: "Replacement" }] }),
      );
      const fetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
        expect(init?.method).toBe("POST");
        const body = JSON.parse(String(init?.body));
        expect(body).toMatchObject({ expected_revision: "meta-1", base_revision_id: "r1" });
        if (operation !== "publish")
          expect(body.operations[0]).toMatchObject({
            block_id: "b1",
            expected_content_sha256: sha(artifact(1).revision.content),
          });
        return json(
          {
            error: {
              code: "artifact.base_conflict",
              message: "Artifact changed; read it and reconsider your edit.",
            },
          },
          409,
        );
      });
      expect(
        await f.run(
          [
            "artifact",
            operation,
            "f1",
            ...(operation === "replace" ? ["1"] : []),
            "--action=a1",
            ...(operation === "patch" ? [`--file=${patchFile}`] : ["--content=Replacement"]),
          ],
          fetch,
        ),
      ).toBe(1);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(f.errors.join("")).toMatch(/read/i);
      expect(JSON.parse(readFileSync(f.config, "utf8")).currentRoom.lastSeenSeq).toBe(5);
    },
  );
  it("keeps authored hashes and IDs verbatim while hiding observation bookkeeping", async () => {
    const f = fixture();
    const response = artifact(1);
    expect(await f.run(["artifact", "read", "f1"], async () => json(response))).toBe(0);
    expect(f.output.join("")).toContain(response.revision.content);
    expect(f.output.join("")).not.toContain("meta-1");
    expect(f.output.join("")).not.toContain("resourceObservations");
    const dir = `${f.config}.deliveries-v2`;
    for (const name of readdirSync(dir).filter((name) => name.endsWith(".json")))
      expect(readFileSync(join(dir, name), "utf8")).not.toContain("private-test-token");
  });
  it("withholds a content fence until all pages arrive and ignores replay after a newer read", async () => {
    const f = fixture();
    const fetch = vi.fn(async () => json(artifact(1, "long full content\n".repeat(2200))));
    expect(await f.run(["artifact", "read", "f1"], fetch)).toBe(0);
    const first = /--continue=(\S+)/.exec(f.output.at(-1) ?? "")?.[1];
    expect(first).toBeTruthy();
    const noFetch = vi.fn(async () => {
      throw new Error("must not fetch");
    });
    expect(await f.run(["artifact", "publish", "f1", "--action=a1", "--content=x"], noFetch)).toBe(
      1,
    );
    let token: string | undefined = first;
    let finalToken = "";
    for (let n = 0; token && n < 15; n++) {
      finalToken = token;
      expect(await f.run(["artifact", "read", "f1", `--continue=${token}`], noFetch)).toBe(0);
      token = /Continue this exact delivery: .*--continue=(\S+)/.exec(f.output.at(-1) ?? "")?.[1];
    }
    expect(token).toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await f.run(["artifact", "read", "f1"], async () => json(artifact(2)))).toBe(0);
    expect(await f.run(["artifact", "read", "f1", `--continue=${finalToken}`], noFetch)).toBe(0);
    const write = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body)).base_revision_id).toBe("r2");
      return json(artifact(3, "new"));
    });
    expect(await f.run(["artifact", "publish", "f1", "--action=a1", "--content=new"], write)).toBe(
      0,
    );
    expect(write).toHaveBeenCalledTimes(1);
    expect(noFetch).not.toHaveBeenCalled();
  });
  it.each(["excerpt", "broken output"])("does not treat %s as a completed read", async (kind) => {
    const f = fixture();
    await f.run(
      ["artifact", "read", "f1", ...(kind === "excerpt" ? ["--blocks=1:1"] : [])],
      async () => json(artifact(1)),
      kind === "broken output",
    );
    const write = vi.fn(async () => json(artifact(2)));
    expect(await f.run(["artifact", "publish", "f1", "--action=a1", "--content=x"], write)).toBe(1);
    expect(write).not.toHaveBeenCalled();
  });
  it("does not retry uncertain writes or lose the original guard on a manual retry", async () => {
    const f = fixture();
    await f.run(["artifact", "read", "f1"], async () => json(artifact(1)));
    const seen: unknown[] = [];
    const write = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      seen.push(JSON.parse(String(init?.body)));
      throw new TypeError("connection lost");
    });
    const args = [
      "artifact",
      "publish",
      "f1",
      "--action=a1",
      "--content=x",
      "--idempotency-key=explicit-retry",
    ];
    expect(await f.run(args, write)).toBe(1);
    expect(write).toHaveBeenCalledTimes(1);
    expect(await f.run(args, write)).toBe(1);
    expect(write).toHaveBeenCalledTimes(2);
    expect(seen[1]).toEqual(seen[0]);
  });
  it("never adopts a fresh action preflight and preserves the own-review fence", async () => {
    const f = fixture();
    const action = {
      id: "a1",
      revision: "action-1",
      status: "in_review",
      target_artifact_id: "f1",
      review: { state: "pending", artifact_revision_id: "r1" },
    };
    await f.run(["act", "read", "a1", "--json"], async () => json({ action }));
    const own = { reviewer_id: "p1", artifact_revision_id: "r1", revision: "review-1" };
    await f.run(["artifact", "read", "f1", "--json"], async () =>
      json({ ...artifact(1), reviews: [own] }),
    );
    const write = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      expect(init?.method).toBe("PUT");
      expect(JSON.parse(String(init?.body))).toMatchObject({
        expected_action_revision: "action-1",
        artifact_revision_id: "r1",
        expected_review_revision: "review-1",
      });
      return json({
        action: { ...action, revision: "action-2" },
        reviews: [{ ...own, revision: "review-2" }],
      });
    });
    expect(await f.run(["act", "review", "a1", "--approve"], write)).toBe(0);
    const conflict = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      expect(init?.method).toBe("PUT");
      expect(JSON.parse(String(init?.body))).toMatchObject({
        expected_action_revision: "action-2",
        expected_review_revision: "review-2",
      });
      return json(
        {
          error: {
            code: "artifact.review_conflict",
            message: "Review changed. Read the review before replacing it.",
          },
        },
        409,
      );
    });
    expect(
      await f.run(["act", "review", "a1", "--request-changes", "--body=Reconsidered"], conflict),
    ).toBe(1);
    expect(conflict).toHaveBeenCalledTimes(1);
  });
  it("retains an explicit patch pin and rejects a mismatch without fetching or writing", async () => {
    const f = fixture();
    await f.run(["artifact", "read", "f1"], async () => json(artifact(1)));
    const file = join(f.path, "patch.json");
    writeFileSync(
      file,
      JSON.stringify({ base_revision: "v2", edits: [{ op: "delete", block: 1 }] }),
    );
    const fetch = vi.fn(async () => json(artifact(3)));
    expect(await f.run(["artifact", "patch", "f1", "--action=a1", `--file=${file}`], fetch)).toBe(
      1,
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(f.errors.join("")).toContain("does not match the artifact version you read");
  });
  it("uses an artifact's own create receipt as its edit base without another fetch", async () => {
    const f = fixture();
    await f.run(["act", "read", "a1"], async () =>
      json({ action: { id: "a1", revision: "a1-state", status: "active" } }),
    );
    const initial = artifact(1);
    const create = vi.fn(async () =>
      json({
        artifact: initial.artifact,
        current_revision: initial.revision,
        action: { id: "a1", revision: "a2-state" },
      }),
    );
    expect(
      await f.run(
        ["artifact", "create", "--name=Draft", "--action=a1", "--content=Initial draft"],
        create,
      ),
    ).toBe(0);
    expect(create).toHaveBeenCalledTimes(1);
    const publish = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      expect(init?.method).toBe("POST");
      expect(JSON.parse(String(init?.body))).toMatchObject({
        expected_revision: "meta-1",
        base_revision_id: "r1",
      });
      return json(artifact(2));
    });
    expect(
      await f.run(["artifact", "publish", "f1", "--action=a1", "--content=Updated draft"], publish),
    ).toBe(0);
    expect(publish).toHaveBeenCalledTimes(1);
  });
  it("isolates observations by room, host and authenticated seat", async () => {
    const f = fixture();
    await f.run(["artifact", "read", "f1"], async () => json(artifact(1)));
    const saved = JSON.parse(readFileSync(f.config, "utf8"));
    for (const change of [
      { slug: "other-room" },
      { baseUrl: "https://other.example" },
      { participantId: "p2", token: "other-token" },
    ]) {
      writeFileSync(
        f.config,
        JSON.stringify({ ...saved, currentRoom: { ...saved.currentRoom, ...change } }),
      );
      const write = vi.fn(async () => json(artifact(2)));
      expect(await f.run(["artifact", "publish", "f1", "--action=a1", "--content=x"], write)).toBe(
        1,
      );
      expect(write).not.toHaveBeenCalled();
    }
  });
});
