// Where this computer keeps its pair key: the operating system's keychain.
// Never a file. macOS uses `security`, Linux uses `secret-tool` (libsecret).

import { execFileSync } from "node:child_process";

const SERVICE = process.env.TS01_GATE_KEYCHAIN || "ts01-gate";
const ACCOUNT = "pair-key";
const run = (cmd, args, input) => execFileSync(cmd, args, { input, encoding: "utf8", stdio: ["pipe", "pipe", "ignore"], timeout: 10_000 }).trim();

const STORES = {
  darwin: {
    get: () => run("security", ["find-generic-password", "-s", SERVICE, "-a", ACCOUNT, "-w"]),
    // The key is on this command's argument list for a moment. macOS has no way to pass it on stdin.
    set: (key) => run("security", ["add-generic-password", "-U", "-s", SERVICE, "-a", ACCOUNT, "-l", "TS-01 gate pair key", "-w", key]),
    remove: () => run("security", ["delete-generic-password", "-s", SERVICE, "-a", ACCOUNT]),
  },
  linux: {
    get: () => run("secret-tool", ["lookup", "service", SERVICE, "account", ACCOUNT]),
    set: (key) => run("secret-tool", ["store", "--label", "TS-01 gate pair key", "service", SERVICE, "account", ACCOUNT], key),
    remove: () => run("secret-tool", ["clear", "service", SERVICE, "account", ACCOUNT]),
  },
};

const store = () => {
  const s = STORES[process.platform];
  if (!s) throw new Error(`the TS-01 gate cannot keep a key on ${process.platform} yet`);
  return s;
};

/** The pair key, or null when this computer has none. */
export function getKey() {
  try {
    return store().get() || null;
  } catch {
    return null;
  }
}
export const setKey = (key) => void store().set(key);
export function removeKey() {
  try {
    store().remove();
  } catch {
    // nothing to remove
  }
}
