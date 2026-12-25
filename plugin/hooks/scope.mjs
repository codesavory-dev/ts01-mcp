// Which projects the gate covers: only the folders the user turned it on for.
//
// A session is covered when the folder it was started in, or the folder the
// call runs in, is one of those folders or inside one. Both count, so an agent
// in a covered project cannot leave the gate by changing directory.

import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, basename, isAbsolute, join, relative, resolve, sep } from "node:path";

// Its own file, written by pair.mjs, so a typo in your rules file cannot
// spread the gate to other projects.
export const projectsPath = () => join(homedir(), ".claude", "ts01-gate-projects.json");

/** The covered folders. No file: none. A damaged file: null, which covers everything. */
export function loadProjects(path = projectsPath()) {
  try {
    const list = JSON.parse(readFileSync(path, "utf8"));
    return Array.isArray(list) && list.every((p) => typeof p === "string" && isAbsolute(p)) ? list : null;
  } catch (e) {
    return e.code === "ENOENT" ? [] : null;
  }
}

export function saveProjects(list, path = projectsPath()) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(list, null, 2) + "\n");
}

// The real path, also when the last parts of it do not exist.
export function real(dir) {
  const full = resolve(dir);
  try {
    return realpathSync(full);
  } catch {
    const up = dirname(full);
    return up === full ? full : join(real(up), basename(full));
  }
}

const inside = (dir, root) => {
  const rel = relative(root, dir);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
};

/** True when any of `dirs` is in a covered project. */
export function covers(projects, dirs) {
  if (projects === null) return true;
  const roots = projects.map(real);
  return dirs.filter((d) => typeof d === "string" && d).some((d) => roots.some((root) => inside(real(d), root)));
}

/** Your home folder, or one above it, would cover every project. */
export const tooWide = (dir) => inside(real(homedir()), real(dir));

/** The list with `dir` added. Unchanged when it is already covered. */
export const turnOn = (projects, dir) => (covers(projects, [dir]) ? projects : [...projects, real(dir)]);

/** The list without `dir`. */
export const turnOff = (projects, dir) => projects.filter((p) => real(p) !== real(dir));
