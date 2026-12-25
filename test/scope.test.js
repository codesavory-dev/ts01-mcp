import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { covers, real, turnOff, turnOn } from "../plugin/hooks/scope.mjs";

const home = mkdtempSync(join(tmpdir(), "scope-"));
const at = (...p) => join(home, ...p);
for (const d of ["shop/src", "shop-old", "rocket"]) mkdirSync(at(d), { recursive: true });
symlinkSync(at("shop"), at("link"));

test("scope: only the chosen project and folders inside it are covered", () => {
  const on = [at("shop")];
  assert.equal(covers(on, [at("shop")]), true);
  assert.equal(covers(on, [at("shop/src")]), true);
  assert.equal(covers(on, [at("rocket")]), false);
  assert.equal(covers(on, [at("shop-old")]), false); // same start of the name, other folder
  assert.equal(covers(on, [home]), false);
});

test("scope: nothing chosen covers nothing", () => {
  assert.equal(covers([], [at("shop")]), false);
  assert.equal(covers([at("shop")], [undefined, ""]), false);
});

test("scope: changing directory does not leave a covered project", () => {
  assert.equal(covers([at("shop")], [at("shop"), at("rocket")]), true);
  assert.equal(covers([at("shop")], [at("rocket"), at("shop/src")]), true);
});

test("scope: links, dots and folders that do not exist yet resolve", () => {
  assert.equal(covers([at("shop")], [at("link/src")]), true);
  assert.equal(covers([at("link")], [at("shop")]), true);
  assert.equal(covers([at("shop")], [at("shop/new/deep")]), true);
  assert.equal(covers([at("shop")], [`${at("shop")}/../rocket`]), false);
});

test("scope: turning a project on and off", () => {
  const one = turnOn([], at("shop"));
  assert.deepEqual(one, [real(at("shop"))]);
  assert.equal(turnOn(one, at("shop/src")), one);
  assert.deepEqual(turnOff(one, at("link")), []);
});
