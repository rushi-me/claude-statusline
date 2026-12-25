const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { run, makeHome, plain } = require("./helpers");

const TOKEN = { CLAUDE_CODE_OAUTH_TOKEN: "FAKE-TOKEN" };
const cache = `tmp/claude-statusline-${process.getuid()}`;
const iso = (seconds) => new Date(Date.now() + seconds * 1000).toISOString();
const usage = (extra = {}) => ({
  five_hour: { utilization: 41, resets_at: iso(3600) },
  seven_day: { utilization: 17, resets_at: iso(86400) },
  ...extra,
});

describe("statusline.sh", { concurrency: 6 }, () => {
  test("renders the model, folder and limits from stdin", async (t) => {
    const h = makeHome(t);
    const resets_at = Math.floor(Date.now() / 1000) + 3600;
    const r = await h.render({ rate_limits: { five_hour: { used_percentage: 40, resets_at }, seven_day: { used_percentage: 8, resets_at } } });
    assert.equal(r.stderr, "");
    const out = plain(r.stdout);
    assert.match(out, /^Opus │/);
    assert.ok(out.includes(path.basename(h.file())));
    assert.match(out, /current ●●●●○○○○○○ +40%[\s\S]*weekly +●?○+ +8%/);
  });

  test("fetches usage once, then uses the cache", async (t) => {
    const h = makeHome(t);
    h.write("response", usage({ extra_usage: { is_enabled: true, utilization: 50, used_credits: 1000, monthly_limit: 2000 } }));
    for (let i = 0; i < 3; i++) assert.match(plain((await h.render({}, TOKEN)).stdout), /41%[\s\S]*17%[\s\S]*\$10\.00\/\$20\.00/);
    assert.equal(h.curlCalls(), 1);
    assert.equal(fs.statSync(h.file(cache)).mode & 0o777, 0o700);
  });

  test("the token is not in curl's arguments", async (t) => {
    const h = makeHome(t);
    await h.render({}, TOKEN);
    assert.doesNotMatch(h.read("curl-args"), /FAKE-TOKEN/);
    assert.match(h.read("curl-stdin"), /^header = "Authorization: Bearer FAKE-TOKEN"$/m);
  });

  test("a failed request waits before the next one", async (t) => {
    const h = makeHome(t);
    for (let i = 0; i < 3; i++) await h.render({}, TOKEN);
    assert.equal(h.curlCalls(), 1);
  });

  test("a cache folder that is a link is not used", async (t) => {
    const h = makeHome(t);
    const mine = h.write("elsewhere/usage-attempt", "my data\n");
    fs.symlinkSync(path.dirname(mine), h.file(cache));
    const r = await h.render({ session_id: "s1" }, TOKEN);
    assert.match(plain(r.stdout), /Opus/);
    assert.equal(h.read("elsewhere/usage-attempt"), "my data\n");
    assert.deepEqual(fs.readdirSync(h.file("elsewhere")), ["usage-attempt"]);
    assert.equal(h.curlCalls(), 0);
  });

  test("no cache folder: renders, and makes no requests", async (t) => {
    const h = makeHome(t);
    h.write("not-a-folder", "");
    for (let i = 0; i < 2; i++) {
      const r = await h.render({ session_id: "s1" }, { ...TOKEN, TMPDIR: h.file("not-a-folder") });
      assert.match(plain(r.stdout), /Opus/);
      assert.equal(r.stderr, "");
    }
    assert.equal(h.curlCalls(), 0);
  });

  test("an attempt that can't be recorded makes no request", { skip: process.getuid() === 0 }, async (t) => {
    const h = makeHome(t);
    h.write(`${cache}/usage-attempt`, "");
    fs.utimesSync(h.file(cache, "usage-attempt"), 1, 1);
    fs.chmodSync(h.file(cache, "usage-attempt"), 0o444);
    const r = await h.render({}, TOKEN);
    assert.equal(r.stderr, "");
    assert.equal(h.curlCalls(), 0);
  });

  test("usage over an hour old, or past its reset, is not shown", async (t) => {
    const h = makeHome(t);
    const now = Math.floor(Date.now() / 1000);
    h.write(`${cache}/usage-attempt`, "");
    h.write(`${cache}/usage.json`, { ...usage(), fetched_at: now - 7200 });
    assert.doesNotMatch(plain((await h.render()).stdout), /%/);
    h.write(`${cache}/usage.json`, { ...usage({ five_hour: { utilization: 80, resets_at: iso(-60) } }), fetched_at: now - 120 });
    const out = plain((await h.render()).stdout);
    assert.doesNotMatch(out, /80%/);
    assert.match(out, /weekly.*17%/);
  });

  test("shows the weekly limit for one model, until it resets", async (t) => {
    const h = makeHome(t);
    const limit = (resets_at) => ({ kind: "weekly_scoped", percent: 62, resets_at, scope: { model: { display_name: "Fable" } } });
    h.write("response", usage({ limits: [{ kind: "session", percent: 9 }, limit(iso(86400))] }));
    assert.match(plain((await h.render({}, TOKEN)).stdout), /weekly  .*17%.*\nfable   ●{6}○{4}  62% ⟳/);
    const now = Math.floor(Date.now() / 1000);
    h.write(`${cache}/usage.json`, { ...usage({ limits: [limit(iso(-60))] }), fetched_at: now });
    assert.doesNotMatch(plain((await h.render({}, TOKEN)).stdout), /fable/);
  });

  test("colors follow the theme", async (t) => {
    const h = makeHome(t);
    h.write(".claude/themes/paper.json", { name: "Paper", base: "light" });
    const LIGHT = "\x1b[38;2;47;111;223mOpus";
    const DARK = "\x1b[38;2;0;153;255mOpus";
    const cases = [
      [undefined, {}, DARK],
      ["dark", {}, DARK],
      ["light", {}, LIGHT],
      ["light-daltonized", {}, LIGHT],
      ["custom:paper", {}, LIGHT],
      ["custom:missing", {}, DARK],
      ["auto", { COLORFGBG: "0;15" }, LIGHT],
      ["auto", { COLORFGBG: "15;0" }, DARK],
      ["light", { CLAUDE_STATUSLINE_THEME: "dark" }, DARK],
      ["dark", { CLAUDE_STATUSLINE_THEME: "light" }, LIGHT],
    ];
    h.write(".claude/settings.json", { theme: "dark" });
    h.write(".claude/statusline-theme", "light\n");
    assert.ok((await h.render()).stdout.startsWith(LIGHT), "the saved background beats /theme");
    assert.ok((await h.render({}, { CLAUDE_STATUSLINE_THEME: "dark" })).stdout.startsWith(DARK));
    fs.unlinkSync(h.file(".claude/statusline-theme"));
    for (const [theme, env, want] of cases) {
      h.write(".claude/settings.json", { theme });
      const { stdout, stderr } = await h.render({}, env);
      assert.ok(stdout.startsWith(want), `${theme} ${JSON.stringify(env)}: ${JSON.stringify(stdout.slice(0, 40))}`);
      assert.equal(stderr, "");
    }
  });

  test("auto follows the macOS appearance, looked up once per 10s", { skip: process.platform !== "darwin" }, async (t) => {
    const h = makeHome(t);
    h.stub("defaults", `echo x >>"${h.file("defaults-calls")}"; [ -f "${h.file("os-dark")}" ]`);
    h.write(".claude/settings.json", { theme: "auto" });
    for (let i = 0; i < 2; i++) assert.match((await h.render()).stdout, /^\x1b\[38;2;47;111;223m/);
    assert.equal(h.read("defaults-calls"), "x\n");
    h.write("os-dark", "");
    fs.unlinkSync(h.file(cache, "appearance"));
    assert.match((await h.render()).stdout, /^\x1b\[38;2;0;153;255m/);
  });

  test("folder names can't add escape codes or lines", async (t) => {
    const h = makeHome(t);
    for (const name of ["a\\x1b[31mb\\nc", "a\x1b[31mb\nc"]) {
      fs.mkdirSync(h.file(name));
      const { stdout } = await h.render({ workspace: { current_dir: h.file(name) } });
      assert.ok(!stdout.includes("\x1b[31m"), JSON.stringify(stdout));
      assert.ok(!stdout.includes("\n"), JSON.stringify(stdout));
    }
  });

  test("long branch names are cut between characters in any locale", async (t) => {
    const h = makeHome(t);
    const git = (...args) => run("git", ["-C", h.file("repo"), ...args], { env: h.env });
    fs.mkdirSync(h.file("repo"));
    await git("init", "-q");
    await git("symbolic-ref", "HEAD", "refs/heads/" + "ветка".repeat(8));
    const { stdout } = await h.render({ workspace: { current_dir: h.file("repo") } }, { LANG: "", LC_ALL: "C" });
    assert.ok(plain(stdout).includes("ветка".repeat(8).slice(0, 29) + "…"), stdout);
  });

  test("a custom config folder uses its own login and cache", async (t) => {
    const h = makeHome(t);
    h.write("work/.credentials.json", { claudeAiOauth: { accessToken: "WORK" } });
    h.write(".claude/.credentials.json", { claudeAiOauth: { accessToken: "HOME" } });
    h.stub("security", `echo '{"claudeAiOauth":{"accessToken":"KEYCHAIN"}}'`);
    await h.render({}, { CLAUDE_CONFIG_DIR: h.file("work") });
    await h.render({}, { CLAUDE_CONFIG_DIR: h.file(".claude", ".") });
    const sent = h.read("curl-stdin").match(/Bearer \w+/g);
    assert.deepEqual(sent, ["Bearer WORK", "Bearer KEYCHAIN"]);
  });
});
