const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

// BIN lets the suite run against another copy of the scripts.
const BIN = process.env.STATUSLINE_BIN || path.join(__dirname, "..", "bin");

function run(cmd, args, { env = {}, input = "" } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.stdin.on("error", () => {});
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
    child.stdin.end(input);
  });
}

// A throwaway home. curl and the credential stores are stubs, so nothing real is read
// or sent.
function makeHome(t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "statusline-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const file = (...p) => path.join(home, ...p);
  fs.mkdirSync(file("bin"));
  fs.mkdirSync(file("tmp"));
  const stub = (name, body) => fs.writeFileSync(file("bin", name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  stub("curl", `echo "$*" >>"${file("curl-args")}"; cat >>"${file("curl-stdin")}"; cat "${file("response")}" 2>/dev/null`);
  stub("security", "exit 1");
  stub("secret-tool", "exit 1");
  const env = {
    HOME: home,
    TMPDIR: file("tmp"),
    PATH: `${file("bin")}:${path.dirname(process.execPath)}:${process.env.PATH}`,
    LANG: "en_US.UTF-8",
  };
  const read = (...p) => fs.readFileSync(file(...p), "utf-8");
  const exists = (...p) => fs.existsSync(file(...p));
  return {
    env,
    file,
    read,
    exists,
    stub,
    write(p, data) {
      fs.mkdirSync(path.dirname(file(p)), { recursive: true });
      fs.writeFileSync(file(p), typeof data === "string" ? data : JSON.stringify(data, null, 2) + "\n");
      return file(p);
    },
    curlCalls: () => (exists("curl-args") ? read("curl-args").trim().split("\n").length : 0),
    installer: (...args) => run(process.execPath, [path.join(BIN, "install.js"), ...args], { env }),
    render: (input = {}, extra = {}) =>
      run("/bin/bash", [path.join(BIN, "statusline.sh")], {
        env: { ...env, ...extra },
        input: JSON.stringify({ model: { display_name: "Opus" }, workspace: { current_dir: home }, ...input }),
      }),
  };
}

const plain = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");

module.exports = { BIN, run, makeHome, plain };
