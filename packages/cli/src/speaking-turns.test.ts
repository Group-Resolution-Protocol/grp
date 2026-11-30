import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { parseRoomArgs, runRoomCli } from "./room-cli.js";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const id = "1800000000000_00000000-0000-4000-8000-000000000001";
const proof = `${id}.1.5.${"a".repeat(64)}`;
const turn = (held = true, epoch = "1") => ({
  policy: "speaking_turns",
  revision: "1",
  concluded: false,
  holder: {
    participant_id: held ? "p1" : "p2",
    request_id: held ? id : "other",
    epoch,
    expires_at: "2030-01-01T00:05:00Z",
    max_until: "2030-01-01T00:10:00Z",
  },
  own: {
    request_id: id,
    status: held ? "held" : "queued",
    queue_position: held ? null : 1,
    expires_at: "2030-01-01T00:05:00Z",
  },
});
const read = (said = "Complete current contribution") => ({
  slug: "room",
  state: "no question open",
  state_revision: "6",
  current_through: 6,
  new: [{ seq: 6, type: "discussion", who: "Peer", said }],
  page: { through_event: 6, room_event: 6, complete: true },
  speaking_turn: { ...turn(), observation: proof },
});
function fixture() {
  const path = join(mkdtempSync(join(tmpdir(), "grp-turns-")), "config.json");
  writeFileSync(
    path,
    JSON.stringify({
      providers: {},
      currentRoom: {
        baseUrl: "https://operator.example",
        slug: "room",
        token: "test-token",
        participantId: "p1",
        lastSeenSeq: 5,
        coordinationStateCapability: "experimental",
        observations: { schema: 1, generation: "base", global: "5", conversation: "5" },
      },
    }),
  );
  const output: string[] = [];
  const errors: string[] = [];
  const run = (
    args: string[],
    fetch: typeof globalThis.fetch = async () => {
      throw new Error("unexpected fetch");
    },
  ) =>
    runRoomCli(args, {
      env: { GRP_CONFIG: path },
      fetch,
      stdin: Readable.from([]),
      isInteractive: false,
      stdout: (text) => output.push(text),
      stderr: (text) => errors.push(text),
    });
  const state = () => JSON.parse(readFileSync(path, "utf8")).currentRoom;
  return { run, state, output, errors };
}

describe("optional speaking turns", () => {
  const granted = () => ({
    ...turn(true, "2"),
    target: { request_id: id, status: "granted" },
    observation: "must-not-adopt",
  });
  const fenced = () =>
    json({ error: { code: "turn.fenced", message: "Read current turn state" } }, 409);
  for (const operation of ["release", "renew"] as const) {
    for (const status of ["speaking_turn", "actionable", "action_required"]) {
      it(`recovers ${operation} of the same queued request after promotion, alongside ${status}`, async () => {
        const f = fixture();
        await f.run(["turn", "request"], async () => json({ speaking_turn: turn(false) }));
        const keys: string[] = [];
        let posts = 0;
        const fetch = vi.fn(async (input, init) => {
          const url = new URL(String(input));
          if (url.pathname.endsWith("/next-action")) {
            expect(url.searchParams.get("turn_request")).toBe(id);
            expect(url.searchParams.get("wait")).toBe("0");
            expect(url.searchParams.get("for")).toBe("activity");
            return json({ status, speaking_turn: granted() });
          }
          expect(url.pathname.endsWith("/turns")).toBe(true);
          const body = JSON.parse(String(init?.body));
          expect(body).toEqual({ operation, request_id: id, ...(posts ? { epoch: "2" } : {}) });
          keys.push(new Headers(init?.headers).get("idempotency-key") ?? "");
          posts++;
          return posts === 1
            ? fenced()
            : json({
                speaking_turn: operation === "release" ? { ...turn(), own: null } : granted(),
              });
        });
        expect(await f.run(["turn", operation], fetch)).toBe(0);
        expect(fetch).toHaveBeenCalledTimes(3);
        expect(new Set(keys).size).toBe(2);
        expect(keys.every(Boolean)).toBe(true);
        expect(f.state().lastSeenSeq).toBe(5);
        expect(f.state().observations.conversation).toBe("5");
        expect(f.state().speakingTurn.observation).toBeUndefined();
        expect(f.errors).toEqual([]);
      });
    }
    it(`does not refresh a successful queued ${operation}`, async () => {
      const f = fixture();
      await f.run(["turn", "request"], async () => json({ speaking_turn: turn(false) }));
      const fetch = vi.fn(async () => json({ speaking_turn: turn(false) }));
      expect(await f.run(["turn", operation], fetch)).toBe(0);
      expect(fetch).toHaveBeenCalledTimes(1);
    });
    for (const override of [
      [`--request-id=${id}`],
      ["--epoch=1"],
      ["--idempotency-key=explicit-turn-key"],
    ]) {
      it(`does not replace explicit ${operation} override ${override[0]}`, async () => {
        const f = fixture();
        await f.run(["turn", "request"], async () => json({ speaking_turn: turn(false) }));
        const fetch = vi.fn(async () => fenced());
        expect(await f.run(["turn", operation, ...override], fetch)).toBe(1);
        expect(fetch).toHaveBeenCalledTimes(1);
      });
    }
    for (const terminal of ["expired", "removed", "missing", "completed", "concluded", "waiting"]) {
      it(`does not retry ${operation} after target ${terminal}`, async () => {
        const f = fixture();
        await f.run(["turn", "request"], async () => json({ speaking_turn: turn(false) }));
        const fetch = vi.fn(async (input) =>
          new URL(String(input)).pathname.endsWith("/turns")
            ? fenced()
            : json({
                status: "speaking_turn",
                speaking_turn: { ...granted(), target: { request_id: id, status: terminal } },
              }),
        );
        expect(await f.run(["turn", operation], fetch)).toBe(1);
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(f.state().speakingTurn.epoch).toBeUndefined();
      });
    }
    it(`bounds a second ${operation} conflict and does not retry uncertainty`, async () => {
      const f = fixture();
      await f.run(["turn", "request"], async () => json({ speaking_turn: turn(false) }));
      const fetch = vi.fn(async (input) =>
        new URL(String(input)).pathname.endsWith("/turns")
          ? fenced()
          : json({ status: "speaking_turn", speaking_turn: granted() }),
      );
      expect(await f.run(["turn", operation], fetch)).toBe(1);
      expect(fetch).toHaveBeenCalledTimes(3);
      const lost = vi.fn(async () => {
        throw new Error("lost response");
      });
      expect(await f.run(["turn", operation], lost)).toBe(1);
      expect(lost).toHaveBeenCalledTimes(1);
    });
    it(`does not refresh ${operation} with an already known epoch or another credential`, async () => {
      const f = fixture();
      await f.run(["turn", "request"], async () => json({ speaking_turn: turn() }));
      const fetch = vi.fn(async () => fenced());
      expect(await f.run(["turn", operation], fetch)).toBe(1);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(await f.run(["turn", operation, "--token=other"], fetch)).toBe(1);
      expect(fetch).toHaveBeenCalledTimes(1);
    });
    for (const when of ["refresh", "retry"]) {
      it(`preserves a concurrent newer request during ${operation} ${when}`, async () => {
        const f = fixture();
        await f.run(["turn", "request"], async () => json({ speaking_turn: turn(false) }));
        let posts = 0;
        const newer = async () => {
          await f.run(["turn", "request", "--request-id=newer"], async () =>
            json({
              speaking_turn: {
                ...turn(),
                own: { ...turn().own, request_id: "newer" },
                holder: { ...turn().holder, request_id: "newer", epoch: "3" },
              },
            }),
          );
        };
        const fetch = vi.fn(async (input) => {
          if (new URL(String(input)).pathname.endsWith("/next-action")) {
            if (when === "refresh") await newer();
            return json({ status: "speaking_turn", speaking_turn: granted() });
          }
          posts++;
          if (posts === 1) return fenced();
          await newer();
          return json({ speaking_turn: granted() });
        });
        expect(await f.run(["turn", operation], fetch)).toBe(when === "refresh" ? 1 : 0);
        expect(posts).toBe(when === "refresh" ? 1 : 2);
        expect(f.state().speakingTurn).toMatchObject({ requestId: "newer", epoch: "3" });
      });
    }
  }
  for (const invalid of [
    "wrong-target",
    "wrong-holder",
    "wrong-own",
    "invalid-epoch",
    "concluded",
    "missing-state",
    "refresh-error",
  ]) {
    it(`refuses queued recovery with ${invalid}`, async () => {
      const f = fixture();
      await f.run(["turn", "request"], async () => json({ speaking_turn: turn(false) }));
      const fresh = granted();
      if (invalid === "wrong-target") fresh.target.request_id = "other";
      if (invalid === "wrong-holder") fresh.holder.request_id = "other";
      if (invalid === "wrong-own") fresh.own.request_id = "other";
      if (invalid === "invalid-epoch") fresh.holder.epoch = "not-an-epoch";
      if (invalid === "concluded") fresh.concluded = true;
      const fetch = vi.fn(async (input) => {
        if (new URL(String(input)).pathname.endsWith("/turns")) return fenced();
        if (invalid === "refresh-error") throw new Error("refresh unavailable");
        return json(
          invalid === "missing-state"
            ? { status: "timeout" }
            : { status: "speaking_turn", speaking_turn: fresh },
        );
      });
      expect(await f.run(["turn", "release"], fetch)).toBe(1);
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(f.errors.join("")).toContain("Read current turn state");
      expect(f.state().speakingTurn.epoch).toBeUndefined();
    });
  }
  for (const [args, by] of [
    [["discuss", "A contribution"], "discussion"],
    [["ask", "Which route?"], "question"],
    [["propose", "East"], "proposal"],
  ] as const) {
    it(`confirms ${by} consumption and makes only the exact redundant release a local no-op`, async () => {
      const f = fixture();
      await f.run(["read"], async () => json(read()));
      expect(await f.run([...args], async () => json({ id: "posted", state_revision: "7" }))).toBe(
        0,
      );
      expect(f.output.at(-1)).toContain("Speaking turn complete; no release needed.");
      expect(f.state().speakingTurn).toMatchObject({ consumed: { requestId: id, epoch: "1", by } });
      expect(f.state().speakingTurn.observation).toBeUndefined();
      expect(f.state().speakingTurn.requestId).toBeUndefined();
      const fetch = vi.fn(async () => {
        throw new Error("must not contact host");
      });
      expect(await f.run(["turn", "release"], fetch)).toBe(0);
      expect(f.output.at(-1)).toContain("Nothing to release.");
      expect(
        await f.run(["turn", "release", `--request-id=${id}`, "--epoch=1", "--json"], fetch),
      ).toBe(0);
      expect(JSON.parse(f.output.at(-1) ?? "")).toEqual({
        _cli: { schema: "grp.turn-release.v1", source: "local" },
        operation: "release",
        status: "already_consumed",
        request_id: id,
        epoch: "1",
        consumed_by: by,
      });
      const count = f.output.length;
      expect(await f.run(["turn", "release", "--quiet"], fetch)).toBe(0);
      expect(f.output).toHaveLength(count);
      expect(fetch).not.toHaveBeenCalled();
      expect(await f.run(["turn", "renew"], fetch)).toBe(1);
      expect(await f.run(["turn", "release", "--token=other"], fetch)).toBe(1);
      expect(await f.run(["turn", "release", "other-room"], fetch)).toBe(1);
      expect(await f.run(["turn", "release", "https://other.example/room"], fetch)).toBe(1);
      expect(fetch).not.toHaveBeenCalled();
      const conflict = vi.fn(async () =>
        json({ error: { code: "turn.conflict", message: "Wrong request or epoch" } }, 409),
      );
      expect(await f.run(["turn", "release", "--request-id=unknown"], conflict)).toBe(1);
      expect(await f.run(["turn", "release", `--request-id=${id}`, "--epoch=2"], conflict)).toBe(1);
      expect(conflict).toHaveBeenCalledTimes(2);
    });
  }
  it("retains consumed history through an idle read, but a new request supersedes it even if its response is lost", async () => {
    const f = fixture();
    await f.run(["read"], async () => json(read()));
    expect(await f.run(["discuss", "A contribution"], async () => json({ id: "posted" }))).toBe(0);
    await f.run(["read"], async () =>
      json({ ...read(), speaking_turn: { ...turn(), own: null, observation: null } }),
    );
    expect(await f.run(["turn", "release"]), f.errors.join("\n")).toBe(0);
    expect(await f.run(["turn", "request"])).toBe(1);
    expect(f.state().speakingTurn.consumed).toBeUndefined();
    expect(f.state().speakingTurn.requestId).toBeTruthy();
    expect(await f.run(["turn", "release"])).toBe(1);
  });
  it("an observed active turn replaces consumed history and release goes to the host", async () => {
    const f = fixture();
    await f.run(["read"], async () => json(read()));
    expect(await f.run(["discuss", "A contribution"], async () => json({ id: "posted" }))).toBe(0);
    await f.run(["read"], async () =>
      json({ ...read(), speaking_turn: { ...turn(true, "2"), observation: null } }),
    );
    expect(f.state().speakingTurn.consumed).toBeUndefined();
    const fetch = vi.fn(async () => json({ speaking_turn: { ...turn(), own: null } }));
    expect(await f.run(["turn", "release"], fetch)).toBe(0);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  for (const failure of ["rejected", "uncertain", "not-accepted"] as const) {
    it(`does not record consumption for ${failure} contributions`, async () => {
      const f = fixture();
      await f.run(["read"], async () => json(read()));
      await f.run(["propose", "East"], async () => {
        if (failure === "uncertain") throw new Error("connection lost");
        return failure === "rejected"
          ? json({ error: { code: "turn.expired", message: "Expired" } }, 409)
          : json({ accepted: false, reason: "Duplicate" });
      });
      expect(f.state().speakingTurn.consumed).toBeUndefined();
      expect(f.output.join("")).not.toContain("Speaking turn complete;");
      expect(await f.run(["turn", "release"])).toBe(1);
    });
  }
  for (const flag of ["--json", "--quiet"]) {
    it(`keeps successful contribution ${flag} output unchanged`, async () => {
      const f = fixture();
      await f.run(["read"], async () => json(read()));
      const response = { id: "posted", state_revision: "7" };
      expect(
        await f.run(["discuss", "A contribution", flag], async () => json(response)),
        f.errors.join("\n"),
      ).toBe(0);
      if (flag === "--json") expect(JSON.parse(f.output.at(-1) ?? "")).toEqual(response);
      else expect(f.output.at(-1)).toBe("posted\n");
      expect(await f.run(["turn", "release"])).toBe(0);
    });
  }
  it("does not claim consumption for a contribution without a speaking observation", async () => {
    const f = fixture();
    expect(
      await f.run(["discuss", "Concurrent contribution"], async () => json({ id: "posted" })),
    ).toBe(0);
    expect(f.state().speakingTurn?.consumed).toBeUndefined();
    expect(f.output.join("")).not.toContain("Speaking turn complete;");
    expect(await f.run(["turn", "release"])).toBe(1);
  });
  it("does not overwrite a newer grant when an older contribution response arrives", async () => {
    const f = fixture();
    await f.run(["read"], async () => json(read()));
    expect(
      await f.run(["discuss", "A contribution"], async () => {
        expect(
          await f.run(["turn", "request", "--request-id=new-request"], async () =>
            json({
              speaking_turn: {
                ...turn(),
                own: { ...turn().own, request_id: "new-request" },
                holder: { ...turn().holder, request_id: "new-request", epoch: "2" },
              },
            }),
          ),
        ).toBe(0);
        return json({ id: "posted", state_revision: "7" });
      }),
    ).toBe(0);
    expect(f.state().speakingTurn).toMatchObject({ requestId: "new-request", epoch: "2" });
    expect(f.state().speakingTurn.consumed).toBeUndefined();
    expect(await f.run(["turn", "release"])).toBe(1);
  });
  it("does not infer consumption from an expired grant or retain history across an identity change", async () => {
    const f = fixture();
    await f.run(["read"], async () => json(read()));
    const idle = {
      ...read(),
      speaking_turn: { ...turn(), holder: null, own: null, observation: null },
    };
    await f.run(["read"], async () => json(idle));
    expect(await f.run(["turn", "release"])).toBe(1);
    await f.run(["read"], async () => json(read()));
    expect(await f.run(["discuss", "A contribution"], async () => json({ id: "posted" }))).toBe(0);
    expect(f.state().speakingTurn.consumed).toBeDefined();
    await f.run(["read", "--token=other"], async () => json(idle));
    expect(f.state().speakingTurn.consumed).toBeUndefined();
    expect(await f.run(["turn", "release", "--token=other"])).toBe(1);
    expect(await f.run(["turn", "release"])).toBe(1);
  });
  for (const mode of ["snapshot", "delta"] as const)
    for (const reason of [null, "Need another estimate.\nThe current range is too wide."])
      it(`renders ${mode} abstentions with reason=${reason !== null} without acknowledging`, async () => {
        const f = fixture();
        const response =
          mode === "delta"
            ? {
                ...read(),
                new: [{ seq: 6, type: "abstained", who: "Maple", reason, revised: true }],
              }
            : {
                slug: "room",
                status: "open",
                decision: { question: "Route?", options: ["East", "West"] },
                abstentions: [{ who: "Maple", reason }],
                discussion: [],
                page: { through_event: 6, room_event: 6, complete: true },
                state_revision: "6",
              };
        expect(
          await f.run(mode === "delta" ? ["read"] : ["read", "--snapshot", "--full"], async () =>
            json(response),
          ),
        ).toBe(0);
        const out = f.output.join("");
        expect(out).toContain("Maple abstained");
        if (mode === "delta") expect(out).toContain("(revised)");
        else expect(out).toContain("Recorded abstentions:");
        if (reason) {
          expect(out).toContain("Need another estimate.");
          expect(out).toContain("The current range is too wide.");
        } else expect(out).not.toContain("Reason:");
        expect(f.state().lastSeenSeq).toBe(5);
      });
  for (const verb of ["request", "renew", "release"]) {
    it(`accepts explicit room syntax for ${verb} and rejects trailing arguments`, async () => {
      const f = fixture();
      await f.run(["turn", "request"], async () => json({ speaking_turn: turn() }));
      const fetch = vi.fn(async (input, init) => {
        // A request granted at once is followed by the read of the same room.
        if (init?.method === "GET") {
          expect(new URL(String(input)).pathname).toBe("/api/rooms/room");
          return json(read());
        }
        expect(new URL(String(input)).pathname).toBe("/api/rooms/room/turns");
        expect(JSON.parse(String(init?.body)).operation).toBe(verb);
        return json({ speaking_turn: turn() });
      });
      const calls = verb === "request" ? 2 : 1;
      expect(await f.run(["turn", verb, "room"], fetch)).toBe(0);
      expect(fetch).toHaveBeenCalledTimes(calls);
      expect(fetch.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
      expect(await f.run(["turn", verb, "room", "extra"], fetch)).toBe(1);
      expect(fetch).toHaveBeenCalledTimes(calls);
    });
  }
  for (const owed of [false, true])
    it(`ordinary watch surfaces a caller grant; owed vote=${owed}`, async () => {
      const f = fixture();
      const response = owed
        ? {
            status: "actionable",
            decision: { question: "Route?", status: "open" },
            speaking_turn: turn(),
          }
        : { status: "speaking_turn", speaking_turn: turn() };
      const reads: string[] = [];
      const fetch = vi.fn(async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/next-action")) return json(response);
        if (url.pathname === "/api/rooms/room" && init?.method === "GET") {
          reads.push(url.search);
          return json(read());
        }
        return new Promise<Response>((_resolve, reject) =>
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
        );
      });
      expect(await f.run(["watch", "--timeout=1"], fetch)).toBe(0);
      const out = f.output.join("");
      // The grant arrives with the room: one read, whose turn block states the
      // turn without asking for a read that has just been delivered.
      expect(reads).toEqual(["?since=5"]);
      expect(out.match(/Your speaking turn is held\./g)).toHaveLength(1);
      expect(out).toContain("Peer: Complete current contribution");
      expect(out).not.toContain("Required before contribution");
      expect(out).not.toMatch(/Available: grp read/);
      // The read made during the grant, not the wake, supplies the observation.
      expect(f.state().speakingTurn.observation).toBe(proof);
      expect(f.state().observations.conversation).toBe("6");
      expect(f.state().lastSeenSeq).toBe(5);
      expect(fetch.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
      if (owed) expect(out).toContain("Route?");
    });
  it("inbox carries a held turn alongside an owed vote without consuming either", async () => {
    const f = fixture();
    expect(
      await f.run(["inbox"], async () =>
        json({
          status: "actionable",
          decision: { question: "Route?", status: "open" },
          speaking_turn: turn(),
        }),
      ),
    ).toBe(0);
    expect(f.output.join("")).toContain("SPEAKING STATE");
    expect(f.output.join("")).toContain("CHOICE NEEDED");
    expect(f.state().lastSeenSeq).toBe(5);
    expect(f.state().speakingTurn).toBeUndefined();
  });
  it("reads a visible vote reason without requiring a discussion or acknowledging it", async () => {
    const f = fixture();
    const response = {
      ...read(),
      new: [
        {
          seq: 6,
          type: "choice_submitted",
          who: "Peer",
          option: 2,
          rationale: "The bridge is open.\nAvoid the tunnel.",
        },
      ],
    };
    expect(await f.run(["read"], async () => json(response))).toBe(0);
    expect(f.output.join("")).toContain("Peer chose #2");
    expect(f.output.join("")).toContain("The bridge is open.");
    expect(f.output.join("")).toContain("Avoid the tunnel.");
    expect(f.state().lastSeenSeq).toBe(5);
  });
  it("snapshots show recorded choices and reasons", async () => {
    const f = fixture();
    const response = {
      slug: "room",
      status: "open",
      decision: { question: "Route?", options: ["East", "West"] },
      choices: [{ who: "Peer", option: 2, rationale: "Bridge open" }],
      discussion: [],
      page: { through_event: 6, room_event: 6, complete: true },
      state_revision: "6",
    };
    expect(await f.run(["read", "--snapshot", "--full"], async () => json(response))).toBe(0);
    expect(f.output.join("")).toContain("Recorded choices:");
    expect(f.output.join("")).toContain("Bridge open");
  });
  it("does not offer observers an unavailable speaking request", async () => {
    const f = fixture();
    const response = {
      ...read(),
      you: { participant_id: "p1", role: "observer" },
      speaking_turn: { ...turn(), own: null, observation: null },
    };
    expect(await f.run(["read"], async () => json(response))).toBe(0);
    expect(f.output.join("")).toContain("observer; no speaking request");
    expect(f.output.join("")).not.toContain("grp turn request");
  });
  it("keeps the room positional after bare --turn", () => {
    expect(parseRoomArgs(["watch", "--turn", "room"]).positionals).toEqual(["watch", "room"]);
  });
  it("a request granted at once delivers the room and adopts only the read's observation", async () => {
    const f = fixture();
    const calls: string[] = [];
    const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      calls.push(`${init?.method} ${url.pathname}${url.search}`);
      if (init?.method === "GET") return json(read());
      const body = JSON.parse(String(init?.body));
      expect(body.operation).toBe("request");
      expect(body.request_id).toMatch(/^\d{13}_[a-f0-9-]{36}$/);
      return json({ speaking_turn: { ...turn(), observation: "must-not-adopt" } });
    });
    expect(await f.run(["turn", "request"], fetch)).toBe(0);
    // One request, one read; nothing is posted to the conversation.
    expect(calls).toEqual(["POST /api/rooms/room/turns", "GET /api/rooms/room?since=5"]);
    expect(f.state().speakingTurn).toMatchObject({ requestId: id, epoch: "1" });
    expect(f.state().speakingTurn.observation).toBe(proof);
    expect(JSON.stringify(f.state())).not.toContain("must-not-adopt");
    expect(f.state().observations.conversation).toBe("6");
    expect(f.state().lastSeenSeq).toBe(5);
    const out = f.output.join("");
    expect(out.match(/Your speaking turn is held\./g)).toHaveLength(1);
    expect(out).toContain("Peer: Complete current contribution");
    expect(out).not.toMatch(/Required before contribution|complete current room read|grp read/);
  });
  it("a queued request prints its block without reading or adopting an observation", async () => {
    const f = fixture();
    const fetch = vi.fn(async () =>
      json({ speaking_turn: { ...turn(false), observation: "must-not-adopt" } }),
    );
    expect(await f.run(["turn", "request"], fetch)).toBe(0);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(f.state().speakingTurn).toMatchObject({ requestId: id });
    expect(f.state().speakingTurn.observation).toBeUndefined();
    expect(f.state().observations.conversation).toBe("5");
    expect(f.state().lastSeenSeq).toBe(5);
    expect(f.output.join("")).toContain("Waiting for your speaking turn: position 1.");
    expect(f.output.join("")).toContain("grp watch --turn");
  });
  it("carries the exact grant observation only after complete delivery and clears consumed authority", async () => {
    const f = fixture();
    expect(await f.run(["read"], async () => json(read()))).toBe(0);
    expect(f.state().speakingTurn.observation).toBe(proof);
    expect(f.state().lastSeenSeq).toBe(5);
    const fetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      expect(new Headers(init?.headers).get("x-grp-speaking-observation")).toBe(proof);
      return json({ id: "post", state_revision: "7" });
    });
    expect(await f.run(["discuss", "New contribution"], fetch)).toBe(0);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(f.state().speakingTurn.requestId).toBeUndefined();
    expect(f.state().speakingTurn.observation).toBeUndefined();
  });
  it("does not certify partial output, but certifies its exact completed continuation", async () => {
    const f = fixture();
    expect(await f.run(["read"], async () => json(read("text ".repeat(8000))))).toBe(0);
    expect(f.state().speakingTurn?.observation).toBeUndefined();
    for (let i = 0; i < 12 && !f.state().speakingTurn?.observation; i++) {
      const next = /Continue this exact delivery: .*--continue=(\S+)/.exec(
        f.output.at(-1) ?? "",
      )?.[1];
      expect(next).toBeTruthy();
      expect(await f.run(["read", `--continue=${next}`])).toBe(0);
    }
    expect(f.state().speakingTurn.observation).toBe(proof);
  });
  it("adopts complete bulk JSON observation without acknowledging the cursor", async () => {
    const f = fixture();
    expect(await f.run(["read", "--json", "--full"], async () => json(read()))).toBe(0);
    expect(f.state().speakingTurn.observation).toBe(proof);
    expect(f.state().lastSeenSeq).toBe(5);
  });
  it("never sends another credential's observation", async () => {
    const f = fixture();
    await f.run(["read"], async () => json(read()));
    const seen: (string | null)[] = [];
    await f.run(["discuss", "Other caller", "--token=different-token"], async (_input, init) => {
      seen.push(new Headers(init?.headers).get("x-grp-speaking-observation"));
      return json({ id: "other", state_revision: "7" });
    });
    expect(seen).not.toContain(proof);
  });
  it("retains the request ID across an uncertain request response", async () => {
    const f = fixture();
    const ids: string[] = [];
    const fetch = async (_input: string | URL | Request, init?: RequestInit) => {
      ids.push(JSON.parse(String(init?.body)).request_id);
      throw new Error("connection closed");
    };
    expect(await f.run(["turn", "request"], fetch)).toBe(1);
    expect(await f.run(["turn", "request"], fetch)).toBe(1);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
  });
  it("watches the exact request, ignores timeouts, and delivers the room with the grant", async () => {
    const f = fixture();
    await f.run(["turn", "request"], async () => json({ speaking_turn: turn(false) }));
    let calls = 0;
    const reads: string[] = [];
    expect(
      await f.run(["watch", "--turn", "--timeout=2"], async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname === "/api/rooms/room") {
          expect(init?.method).toBe("GET");
          reads.push(url.search);
          return json(read());
        }
        expect(url.searchParams.get("turn_request")).toBe(id);
        calls++;
        return calls === 1
          ? json({ status: "timeout" })
          : json({
              status: "speaking_turn",
              speaking_turn: {
                ...turn(),
                target: { request_id: id, status: "granted" },
                observation: "must-not-adopt",
              },
            });
      }),
    ).toBe(0);
    expect(calls).toBe(2);
    expect(reads).toEqual(["?since=5"]);
    // The wake itself certifies nothing; the read delivered with it does.
    expect(f.state().speakingTurn.observation).toBe(proof);
    expect(f.state().lastSeenSeq).toBe(5);
    const out = f.output.join("");
    expect(out.match(/Your speaking turn is held\./g)).toHaveLength(1);
    expect(out).toContain("Peer: Complete current contribution");
    expect(out).not.toMatch(/Required before contribution|Available: grp read/);
  });
  it("uses explicit renewal with request and epoch, without sliding the observation", async () => {
    const f = fixture();
    await f.run(["read"], async () => json(read()));
    expect(
      await f.run(["turn", "renew"], async (_input, init) => {
        expect(JSON.parse(String(init?.body))).toMatchObject({
          operation: "renew",
          request_id: id,
          epoch: "1",
        });
        return json({ speaking_turn: turn() });
      }),
    ).toBe(0);
    expect(f.state().speakingTurn.observation).toBe(proof);
  });
  it("does not silently retry a rejected contribution or reacquire a turn", async () => {
    const f = fixture();
    await f.run(["read"], async () => json(read()));
    const calls: string[] = [];
    const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      calls.push(`${init?.method} ${url.pathname}${url.search}`);
      return init?.method === "POST"
        ? json({ error: { code: "turn.read_required", message: "Read current context" } }, 409)
        : json({
            ...read(),
            state_revision: "7",
            current_through: 7,
            new: [{ seq: 7, type: "discussion", who: "Peer", said: "What the room says now" }],
            page: { through_event: 7, room_event: 7, complete: true },
            speaking_turn: turn(false),
          });
    });
    expect(await f.run(["discuss", "Expired grant"], fetch)).toBe(1);
    // One refused post, then one read. No second post and no turn request. The
    // attempt was made against the delivered room, so the read takes up from it.
    expect(calls).toEqual(["POST /api/rooms/room/discuss", "GET /api/rooms/room?since=6"]);
    expect(f.state().lastSeenSeq).toBe(6);
    expect(f.errors.join("")).toBe(
      "NOT SENT — this needs a complete read of the current room first. Nothing was sent.\n",
    );
    const out = f.output.slice(-2).join("");
    expect(out.startsWith("The current room:\n")).toBe(true);
    expect(out).toContain("Peer: What the room says now");
    expect(out.endsWith("\nReconsider, then retry.\n")).toBe(true);
    expect(out).not.toContain("Expired grant");
  });
  it("shows the host's refusal when the room cannot be read, still without retrying", async () => {
    const f = fixture();
    await f.run(["read"], async () => json(read()));
    const fetch = vi.fn(async () =>
      json({ error: { code: "turn.read_required", message: "Read current context" } }, 409),
    );
    expect(await f.run(["discuss", "Expired grant"], fetch)).toBe(1);
    expect(
      fetch.mock.calls.map((call) => ((call as unknown[])[1] as RequestInit | undefined)?.method),
    ).toEqual(["POST", "GET"]);
    expect(f.errors.join("")).toContain("Read current context");
  });
});
