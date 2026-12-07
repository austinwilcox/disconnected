import * as path from "https://deno.land/std@0.167.0/path/mod.ts";

export interface IPane {
  split?: string;
  /** Alias for `split`, as documented in the readme. */
  splitDirection?: string;
  basePath: string;
  commands: string[];
  shouldCloseAfterCommand: boolean;
  concatenateBasePathToGlobalBasePath: boolean;
}

export interface IWindow {
  name: string;
  basePath: string;
  commands: string[];
  shouldCloseAfterCommand: boolean;
  concatenateBasePathToGlobalBasePath: boolean;
  panes?: IPane[];
}

export interface ISessionConfig {
  basePath: string;
  startingWindow?: string;
  windows: IWindow[];
}

export interface StartScriptOptions {
  home: string;
  isInTmux: boolean;
}

/** Quote a value so `sh` passes it through verbatim. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function expandHome(value: string, home: string): string {
  return value.includes("~") ? value.replace("~", home) : value;
}

/**
 * Resolve the directory a window or pane starts in. A blank basePath falls
 * back to `fallback`, so windows default to the global basePath and panes
 * default to their window's directory.
 */
function resolveDirectory(
  basePath: string,
  concatenate: boolean,
  globalBasePath: string,
  fallback: string,
  home: string,
): string {
  const expanded = expandHome(basePath ?? "", home);
  if (concatenate) {
    return path.join(globalBasePath, expanded);
  }
  return expanded || fallback;
}

/**
 * Build the `sh` script that creates a tmux session from a config file.
 *
 * Every window and pane is created with `-P -F '#{pane_id}'` and later
 * targeted by that id, so the script does not depend on the user's
 * base-index / pane-base-index settings, and window names that collide with
 * the session name cannot be mistaken for a target.
 */
export function buildStartScript(
  name: string,
  config: ISessionConfig,
  { home, isInTmux }: StartScriptOptions,
): string {
  // Abort on the first failure: an empty pane id would make send-keys target
  // whatever pane the user is currently in.
  const lines: string[] = ["set -e"];
  const session = shellQuote(`=${name}`);
  const sessionScope = shellQuote(`=${name}:`);
  const globalBasePath = expandHome(config.basePath ?? "", home) || home;

  const sendCommands = (
    paneVar: string,
    commands: string[],
    shouldClose: boolean,
  ) => {
    const all = [...(commands ?? [])];
    if (shouldClose) all.push("exit");
    for (const cmd of all) {
      lines.push(
        `tmux send-keys -t "$${paneVar}" -l -- ${
          shellQuote(cmd)
        } \\; send-keys -t "$${paneVar}" Enter`,
      );
    }
  };

  config.windows.forEach((window, index) => {
    if (!window.name) {
      throw new Error(`Window name is required for window ${index + 1}`);
    }
    const windowName = window.name.replaceAll(" ", "-");
    const windowDir = resolveDirectory(
      window.basePath,
      window.concatenateBasePathToGlobalBasePath,
      globalBasePath,
      globalBasePath,
      home,
    );
    const paneVar = `w${index}`;

    if (index === 0) {
      lines.push(
        `${paneVar}=$(tmux new-session -d -P -F '#{pane_id}' -s ${
          shellQuote(name)
        } -n ${shellQuote(windowName)} -c ${shellQuote(windowDir)})`,
      );
    } else {
      lines.push(
        `${paneVar}=$(tmux new-window -d -P -F '#{pane_id}' -t ${sessionScope} -n ${
          shellQuote(windowName)
        } -c ${shellQuote(windowDir)})`,
      );
    }

    sendCommands(paneVar, window.commands, window.shouldCloseAfterCommand);

    window.panes?.forEach((pane, paneIndex) => {
      const direction = pane.split ?? pane.splitDirection;
      const splitFlag = direction === "horizontal" ? "-h" : "-v";
      const paneDir = resolveDirectory(
        pane.basePath,
        pane.concatenateBasePathToGlobalBasePath,
        globalBasePath,
        windowDir,
        home,
      );
      const splitVar = `${paneVar}p${paneIndex + 1}`;
      lines.push(
        `${splitVar}=$(tmux split-window ${splitFlag} -P -F '#{pane_id}' -t "$${paneVar}" -c ${
          shellQuote(paneDir)
        })`,
      );
      sendCommands(splitVar, pane.commands, pane.shouldCloseAfterCommand);
    });
  });

  if (config.startingWindow) {
    lines.push(
      `tmux select-window -t ${
        shellQuote(`=${name}:${config.startingWindow}`)
      } || true`,
    );
  }

  lines.push(
    isInTmux
      ? `tmux switch-client -t ${session}`
      : `tmux attach -t ${session} -c ${shellQuote(globalBasePath)}`,
  );

  return lines.join("\n");
}
