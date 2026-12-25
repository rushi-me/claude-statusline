const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const { makeHome } = require("./helpers");

const S = ".claude/settings.json";
const SCRIPT = ".claude/statusline.sh";
const settings = (h) => JSON.parse(h.read(S));

describe("installer", { concurrency: 6 }, () => {
  test("install and uninstall leave other settings as they were", async (t) => {
    const h = makeHome(t);
    h.write(S, { model: "opus" });
    assert.equal((await h.installer()).status, 0);
    assert.equal(settings(h).statusLine.refreshInterval, 1);
    assert.ok(h.exists(SCRIPT));
    for (const again of ["uninstall", "--uninstall"]) {
      assert.equal((await h.installer(again)).status, 0);
      assert.deepEqual(settings(h), { model: "opus" });
      assert.equal(h.exists(SCRIPT), false);
    }
  });

  test("a second uninstall keeps the script the first one restored", async (t) => {
    const h = makeHome(t);
    const mine = { statusLine: { type: "command", command: "~/.claude/statusline.sh" } };
    h.write(S, mine);
    h.write(SCRIPT, "#!/bin/bash\necho mine\n");
    await h.installer();
    await h.installer("uninstall");
    await h.installer("uninstall");
    assert.equal(h.read(SCRIPT), "#!/bin/bash\necho mine\n");
    assert.deepEqual(settings(h), mine);
  });

  test("uninstall leaves a script we never installed", async (t) => {
    const h = makeHome(t);
    h.write(SCRIPT, "#!/bin/bash\necho mine\n");
    const r = await h.installer("uninstall");
    assert.equal(r.status, 0);
    assert.match(r.stdout, /not installed by this package/);
    assert.ok(h.exists(SCRIPT));
  });

  test("help, version and unknown commands install nothing", async (t) => {
    const h = makeHome(t);
    for (const arg of ["--help", "help", "-h", "--version"]) assert.equal((await h.installer(arg)).status, 0);
    for (const args of [["unistall"], ["install", "extra"]]) assert.equal((await h.installer(...args)).status, 1);
    assert.equal(h.exists(".claude"), false);
  });

  test("a settings.json that isn't an object is left alone", async (t) => {
    const h = makeHome(t);
    for (const bad of ["[]", '"x"', "null", "{ // c\n}"]) {
      h.write(S, bad);
      const r = await h.installer();
      assert.equal(r.status, 1, bad);
      assert.match(r.stderr, /Nothing was changed/);
      assert.equal(h.read(S), bad);
      assert.equal(h.exists(SCRIPT), false);
    }
  });

  test("a read-only settings.json stops before anything is changed", { skip: process.getuid() === 0 }, async (t) => {
    const h = makeHome(t);
    fs.chmodSync(h.write(S, {}), 0o444);
    const r = await h.installer();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /can't be written \(EACCES\)/);
    assert.equal(h.exists(SCRIPT), false);
  });

  test("symlinked settings.json stays a link, with its mode and indentation", async (t) => {
    const h = makeHome(t);
    fs.chmodSync(h.write("dotfiles/settings.json", '{\n    "model": "opus"\n}\n'), 0o640);
    fs.mkdirSync(h.file(".claude"));
    fs.symlinkSync("../dotfiles/settings.json", h.file(S));
    await h.installer();
    assert.ok(fs.lstatSync(h.file(S)).isSymbolicLink());
    assert.match(h.read("dotfiles/settings.json"), /^ {4}"statusLine"/m);
    assert.equal(fs.statSync(h.file(S)).mode & 0o777, 0o640);
  });

  test("a link to a settings.json that doesn't exist yet stays a link", async (t) => {
    const h = makeHome(t);
    fs.mkdirSync(h.file(".claude"));
    fs.symlinkSync("../dotfiles/settings.json", h.file(S));
    await h.installer();
    assert.ok(fs.lstatSync(h.file(S)).isSymbolicLink());
    assert.ok(JSON.parse(h.read("dotfiles/settings.json")).statusLine);
  });

  test("CLAUDE_CONFIG_DIR: installs there and runs", async (t) => {
    const h = makeHome(t);
    h.env.CLAUDE_CONFIG_DIR = h.file("it's work");
    await h.installer();
    assert.equal(h.exists(".claude"), false);
    assert.ok(h.exists("it's work", "statusline.sh"));
    await h.installer("uninstall");
    assert.deepEqual(JSON.parse(h.read("it's work", "settings.json")), {});
  });
});
