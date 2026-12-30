/**
 * INK-R82: URDF is an optional cross-check only. SolidCraft exports it (with its link meshes) into a temporary
 * directory that is removed at once; headless SolidCraft writes only where `--allow-path` lets it. The joint names are compared with the headless joints, and a difference is a warning. It never changes the
 * graph: URDF is a tree, so it cannot carry the joints that close a loop.
 */
import { mkdtemp, readFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MechanismGraph } from "./graph.js";
import type { SolidCraftSession } from "./solidcraft.js";

/** A fresh directory for one export, resolved so that SolidCraft sees the same path. The caller removes it. */
export const urdfDirectory = async (): Promise<string> => realpath(await mkdtemp(join(tmpdir(), "systemiragian-urdf-")));

export async function crossCheckUrdf(cad: SolidCraftSession, dir: string): Promise<(graph: MechanismGraph) => { summary: string; warnings: string[] }> {
  let urdf: string;
  try {
    const path = join(dir, "crosscheck.urdf");
    await cad.execute("file.export", { path });
    urdf = await readFile(path, "utf8");
  } catch {
    return () => ({ summary: "URDF cross-check did not run", warnings: ["URDF cross-check did not run: SolidCraft gave no URDF file"] });
  }
  const moving = new Set([...urdf.matchAll(/<joint\s+name="([^"]*)"\s+type="([^"]*)"/g)].filter((m) => m[2] !== "fixed").map((m) => m[1]!));
  return (graph) => {
    const joints = graph.nodes.filter((n) => n.label === "MechJoint" && n.props["jointKind"] !== "rigid" && n.props["suppressed"] !== "true").map((n) => n.props["name"]!);
    const missing = joints.filter((n) => !moving.has(n));
    const extra = [...moving].filter((n) => !joints.includes(n));
    const summary = `URDF has ${moving.size} moving joints, SolidCraft ${joints.length}`;
    const warnings = [
      ...(missing.length > 0 ? [`URDF cross-check: not in URDF (loop-closing joints are expected here): ${missing.join(", ")}`] : []),
      ...(extra.length > 0 ? [`URDF cross-check: only in URDF: ${extra.join(", ").slice(0, 300)}`] : []),
    ];
    return { summary, warnings };
  };
}
