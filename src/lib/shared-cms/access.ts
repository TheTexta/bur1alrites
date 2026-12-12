export type Project =
  "anya" | "arnaud" | "elliot" | "bur1alrites" | "portfolio";

// Server only. Call after Auth verifies the user, with that user's client, never
// a service-role client. The host supplies a constant project and rollout mode.
export async function projectAccess(
  project: Project,
  mode: string | undefined,
  legacy: boolean,
  lookup: () => PromiseLike<{ data: unknown; error: unknown }>,
): Promise<boolean> {
  if (!mode || mode === "legacy") return legacy;
  if (mode !== "shadow" && mode !== "shared") return false;
  let decision: boolean | undefined;
  try {
    const { data, error } = await lookup();
    if (error === null && typeof data === "boolean") decision = data;
  } catch {
    // Do not log credentials, identifiers or raw service errors.
  }
  if (decision === undefined || (mode === "shadow" && decision !== legacy)) {
    console.warn(
      "CMS membership",
      project,
      decision === undefined ? "unavailable" : "mismatch",
    );
  }
  return mode === "shadow" ? legacy : decision === true;
}
