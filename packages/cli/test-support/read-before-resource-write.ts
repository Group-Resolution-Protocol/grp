import { runRoomCli } from "../src/room-cli.js";

/** These legacy mutation fixtures start after a deliberate full resource read.
 * Keep that read visible in the fixture rather than restoring a mutation preflight.
 * Negative missing/stale/partial-read tests call runRoomCli directly. */
export async function runAfterResourceRead(
  args: string[],
  io: Parameters<typeof runRoomCli>[1],
): Promise<number> {
  const [surface, operation, id] = args;
  if (!id) return runRoomCli(args, io);
  let observed: Record<string, unknown> = {};
  const readIo = {
    ...io,
    stdout: (text: string) => {
      observed = JSON.parse(text);
    },
  };
  if (surface === "act" && !["start", "read", "reviews", "review-note"].includes(operation ?? "")) {
    const code = await runRoomCli(["act", "read", id, "--json"], readIo);
    if (code !== 0) return code;
    const action = observed.action as Record<string, unknown> | undefined;
    const review = action?.review as Record<string, unknown> | undefined;
    const pin = args.find((arg) => arg.startsWith("--revision="))?.slice(11);
    if (
      (operation === "request-review" ||
        (operation === "review" &&
          review?.state === "pending" &&
          (!pin || pin === review.artifact_revision_id))) &&
      typeof action?.target_artifact_id === "string"
    ) {
      const result = await runRoomCli(
        ["artifact", "read", action.target_artifact_id, "--json"],
        readIo,
      );
      if (result !== 0) return result;
    }
  } else if (
    surface === "artifact" &&
    ["patch", "publish", "replace", "insert-before", "insert-after", "delete"].includes(
      operation ?? "",
    )
  ) {
    const code = await runRoomCli(["artifact", "read", id, "--json"], readIo);
    if (code !== 0) return code;
  } else if (surface === "artifact" && operation === "create") {
    const action = args.find((arg) => arg.startsWith("--action="))?.slice(9);
    if (action) {
      const code = await runRoomCli(["act", "read", action, "--json"], readIo);
      if (code !== 0) return code;
    }
  }
  return runRoomCli(args, io);
}
