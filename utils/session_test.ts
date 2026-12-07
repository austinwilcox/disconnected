import {
  assertEquals,
  assertStringIncludes,
  assertThrows,
} from "https://deno.land/std@0.201.0/assert/mod.ts";
import { buildStartScript, ISessionConfig, shellQuote } from "./session.ts";

const opts = { home: "/home/me", isInTmux: false };

const window = (
  name: string,
  extra: Partial<ISessionConfig["windows"][0]> = {},
) => ({
  name,
  basePath: "",
  commands: [],
  shouldCloseAfterCommand: false,
  concatenateBasePathToGlobalBasePath: false,
  ...extra,
});

Deno.test("new windows target the session, not a same-named window", () => {
  const script = buildStartScript("enms", {
    basePath: "~/",
    windows: [window("enms"), window("traefik")],
  }, opts);
  assertStringIncludes(script, "new-window -d -P -F '#{pane_id}' -t '=enms:'");
});

Deno.test("commands are sent by pane id, not by hardcoded index", () => {
  const script = buildStartScript("s", {
    basePath: "~/",
    windows: [
      window("a", { commands: ["ls"] }),
      window("b", { commands: ["top"] }),
    ],
  }, opts);
  assertStringIncludes(script, `send-keys -t "$w0" -l -- 'ls'`);
  assertStringIncludes(script, `send-keys -t "$w1" -l -- 'top'`);
  assertEquals(script.includes("s:1.1"), false);
});

Deno.test("window basePath is not concatenated unless asked", () => {
  const script = buildStartScript("s", {
    basePath: "~/",
    windows: [
      window("plain", { basePath: "~/" }),
      window("blank"),
      window("joined", {
        basePath: "src",
        concatenateBasePathToGlobalBasePath: true,
      }),
    ],
  }, opts);
  assertStringIncludes(script, "-n 'plain' -c '/home/me/'");
  assertStringIncludes(script, "-n 'blank' -c '/home/me/'");
  assertStringIncludes(script, "-n 'joined' -c '/home/me/src'");
  assertEquals(script.includes("~"), false);
});

Deno.test("commands with quotes and dollars are passed literally", () => {
  const cmd = `echo "$HOME" it's`;
  const script = buildStartScript("s", {
    basePath: "~/",
    windows: [window("a", { commands: [cmd] })],
  }, opts);
  assertStringIncludes(script, shellQuote(cmd));
});

Deno.test("panes split from their window's pane and accept splitDirection", () => {
  const script = buildStartScript("s", {
    basePath: "~/",
    windows: [window("a", {
      basePath: "~/proj",
      panes: [{
        splitDirection: "horizontal",
        basePath: "",
        commands: ["npm test"],
        shouldCloseAfterCommand: true,
        concatenateBasePathToGlobalBasePath: false,
      }],
    })],
  }, opts);
  assertStringIncludes(
    script,
    `w0p1=$(tmux split-window -h -P -F '#{pane_id}' -t "$w0" -c '/home/me/proj')`,
  );
  assertStringIncludes(script, `send-keys -t "$w0p1" -l -- 'exit'`);
});

Deno.test("startingWindow and attach are scoped to the session", () => {
  const config = {
    basePath: "~/",
    startingWindow: "1",
    windows: [window("a")],
  };
  assertStringIncludes(
    buildStartScript("s", config, opts),
    "select-window -t '=s:1'",
  );
  assertStringIncludes(
    buildStartScript("s", config, opts),
    "tmux attach -t '=s'",
  );
  assertStringIncludes(
    buildStartScript("s", config, { ...opts, isInTmux: true }),
    "tmux switch-client -t '=s'",
  );
});

Deno.test("missing window name throws", () => {
  assertThrows(() =>
    buildStartScript("s", { basePath: "~/", windows: [window("")] }, opts)
  );
});
