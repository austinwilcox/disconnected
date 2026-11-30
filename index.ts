import { Command } from "https://deno.land/x/cliffy@v0.25.2/command/mod.ts";
import {
  Confirm,
  Input,
} from "https://deno.land/x/cliffy@v0.25.2/prompt/mod.ts";
import * as path from "https://deno.land/std@0.167.0/path/mod.ts";
import { createNeededDirectoriesAndFiles } from "./startup.ts";
import {
  doesConfigFileExist,
  isTmuxSessionCurrentlyRunning,
} from "./utils/index.ts";
import { Tmux, TmuxBuilder } from "./utils/tmux.ts";

const VERSION = "0.6.0";
const home = Deno.env.get("HOME");
const isInTmux = Deno.env.get("TERM_PROGRAM")?.includes("tmux");
const shell = Deno.env.get("SHELL") ?? "";
const basePathToDisconnectedDirectory = `${home}/.config/disconnected`;
let editor = Deno.env.get("EDITOR");
if (!editor) {
  editor = "nano";
}
const decoder = new TextDecoder("utf-8");

interface IPane {
  split: string;
  basePath: string;
  commands: string[];
  shouldCloseAfterCommand: boolean;
  concatenateBasePathToGlobalBasePath: boolean;
}

interface IWindow {
  name: string;
  basePath: string;
  commands: string[];
  shouldCloseAfterCommand: boolean;
  concatenateBasePathToGlobalBasePath: boolean;
  panes?: IPane[];
}

const baseConfigFile = `{
  "name": "SampleBaseConfig",
  "basePath": "~/",
  "startingWindow": "1",
  "windows": [
    {
      "name": "listfiles",
      "basePath": "",
      "commands": ["ls"],
      "shouldCloseAfterCommand": false,
      "concatenateBasePathToGlobalBasePath": false
    },
    {
      "name": "htop",
      "basePath": "",
      "commands": ["htop"],
      "shouldCloseAfterCommand": true,
      "concatenateBasePathToGlobalBasePath": false,
      "panes": [
        {
          "split": "horizontal",
          "basePath": "",
          "commands": ["echo hello from pane 2"],
          "shouldCloseAfterCommand": false,
          "concatenateBasePathToGlobalBasePath": false
        }
      ]
    }
  ]
}`;

const initCommand = new Command()
  .description(
    `Create all the files and folders needed to run disconnected. Files will be placed in ${basePathToDisconnectedDirectory}`,
  )
  .action(async () => {
    await createNeededDirectoriesAndFiles(
      basePathToDisconnectedDirectory,
      baseConfigFile,
    );
  });

const startCommand = new Command()
  .arguments("<name:string>")
  .description("Start tmux with the supplied config file name.")
  .action(async (_options, name: string) => {
    if (
      doesConfigFileExist(name) ===
        false
    ) {
      console.log(`Could not find config file for ${name}`);
      console.log(`Did you mean to run: disconnected new ${name}?`);
      return;
    }

    if (await isTmuxSessionCurrentlyRunning(Tmux, name)) {
      if (isInTmux) {
        Tmux.switchClient(name);
      } else {
        Tmux.attach(name);
      }
      return;
    }

    const file = Deno.readFileSync(
      `${basePathToDisconnectedDirectory}/${name}.json`,
    );

    const data = decoder.decode(file);
    const configFile = JSON.parse(data.toString());
    const lines = [];
    const tmuxBuilder = new TmuxBuilder();
    tmuxBuilder.dryRun();
    configFile.windows.forEach((window: IWindow, index: number) => {
      if (!window.name) {
        const error = `Window name is required for window ${index + 1}`;
        console.error(error);
        throw new Error(error);
      }
      if (configFile.basePath.includes("~")) {
        configFile.basePath = configFile.basePath.replace("~", home as string);
      }
      if (window.basePath.includes("~")) {
        window.basePath = window.basePath.replace("~", home as string);
      }
      if (window.name.includes(" ")) {
        window.name = window.name.replace(" ", "-");
      }
      const windowNumber = index + 1;
      const windowPaneNumber = 1;
      if (index === 0) {
        tmuxBuilder.newSession(name, configFile.basePath);
        lines.push(`tmux new-session -d -s ${name} -n ${window.name}`);
      } else {
        tmuxBuilder.newWindow(name, { startDirectory: configFile.basePath });
        lines.push(`tmux neww -t ${name} -n "${window.name}"`);
      }

      if (window.concatenateBasePathToGlobalBasePath) {
        lines.push(
          `tmux send -t ${name}:${windowNumber}.${windowPaneNumber} "cd ${
            path.join(
              configFile.basePath,
              window.basePath,
            )
          }" C-m`,
        );
      } else {
        lines.push(
          `tmux send -t ${name}:${windowNumber}.${windowPaneNumber} "cd ${window.basePath}" C-m`,
        );
      }

      window.commands.forEach((cmd: string) => {
        lines.push(
          `tmux send -t ${name}:${windowNumber}.${windowPaneNumber} "${cmd}" C-m`,
        );
      });

      if (
        "shouldCloseAfterCommand" in window &&
        window.shouldCloseAfterCommand
      ) {
        lines.push(
          `tmux send -t ${name}:${windowNumber}.${windowPaneNumber} "exit" C-m`,
        );
      }

      if (window.panes) {
        let paneCounter = 2;
        window.panes.forEach((pane: IPane) => {
          const splitFlag = pane.split === "horizontal" ? "-h" : "-v";
          lines.push(
            `tmux split-window ${splitFlag} -t ${name}:${windowNumber}`,
          );

          let panePath = pane.basePath;
          if (panePath.includes("~")) {
            panePath = panePath.replace("~", home as string);
          }

          if (pane.concatenateBasePathToGlobalBasePath) {
            lines.push(
              `tmux send -t ${name}:${windowNumber}.${paneCounter} "cd ${
                path.join(
                  configFile.basePath,
                  panePath,
                )
              }" C-m`,
            );
          } else if (panePath) {
            lines.push(
              `tmux send -t ${name}:${windowNumber}.${paneCounter} "cd ${panePath}" C-m`,
            );
          }

          pane.commands.forEach((cmd: string) => {
            lines.push(
              `tmux send -t ${name}:${windowNumber}.${paneCounter} "${cmd}" C-m`,
            );
          });

          if (
            "shouldCloseAfterCommand" in pane &&
            pane.shouldCloseAfterCommand
          ) {
            lines.push(
              `tmux send -t ${name}:${windowNumber}.${paneCounter} "exit" C-m`,
            );
          }

          paneCounter++;
        });
      }
    });
    lines.push(`tmux select-window -t ${configFile.startingWindow}`);
    lines.push(
      `tmux ${isInTmux ? "switch-client" : "attach"} -t ${name} ${
        isInTmux ? "" : `-c ${configFile.basePath}`
      }`,
    );

    const runTmuxCommand = new Deno.Command(shell, {
      args: ["-c", lines.join("\n")],
    });
    runTmuxCommand.spawn();

    console.log(
      "Run the following command to attach to the newly created tmux session:",
    );
    console.log(`tmux a -t ${name}`);
  });

const listCommand = new Command()
  .description("List all config files")
  .action(async (_options) => {
    for await (
      const dirEntry of Deno.readDir(
        basePathToDisconnectedDirectory,
      )
    ) {
      if (dirEntry.isFile) {
        if (dirEntry.name.includes(".json")) {
          console.log(dirEntry.name.split(".json")[0]);
        } else {
          console.log(dirEntry.name);
        }
      }
    }
  });

const createNewConfigCommand = new Command()
  .arguments("<name:string>")
  .description("Create the config file")
  .action((_options, name: string) => {
    if (doesConfigFileExist(name)) {
      console.log(`File already exists with name: ${name}`);
      console.log(`Did you mean to run: disconnected edit ${name}?`);
      return;
    }

    const encoder = new TextEncoder();
    const newConfigFile = baseConfigFile.replace(/SampleBaseConfig/gi, name);
    const data = encoder.encode(newConfigFile);
    Deno.writeFileSync(`${basePathToDisconnectedDirectory}/${name}.json`, data);
    console.log(`File created, opening in ${editor}`);

    const p = new Deno.Command(editor as string, {
      args: [`${basePathToDisconnectedDirectory}/${name}.json`],
    });
    p.spawn();
  });

const editConfigCommand = new Command()
  .arguments("<name:string>")
  .description("Edit the config file")
  .action((_options, name: string) => {
    if (doesConfigFileExist(name) === false) {
      console.log(`Could not find config file for ${name}`);
      console.log(`Did you mean to run: disconnected new ${name}?`);
      return;
    }

    const p = new Deno.Command(editor as string, {
      args: [`${basePathToDisconnectedDirectory}/${name}.json`],
    });
    p.spawn();
  });

const rmConfigCommand = new Command()
  .arguments("<name:string>")
  .description("Delete the config file")
  .action((_options, name: string) => {
    Deno.removeSync(path.join(basePathToDisconnectedDirectory, `${name}.json`));
  });

const SHELLS = ["bash", "zsh", "sh", "fish", "tcsh", "csh", "ksh"];
const SEP = "\x1f"; // ASCII unit separator — safe to use as a field delimiter

async function tmuxQuery(args: string[]): Promise<string> {
  const cmd = new Deno.Command("tmux", { args });
  const { stdout, stderr, success } = await cmd.output();
  if (!success) {
    const errMsg = new TextDecoder().decode(stderr).trim();
    throw new Error(`tmux error: ${errMsg}`);
  }
  return new TextDecoder().decode(stdout).trim();
}

/**
 * Inspect a running tmux session and build the window/pane config for it.
 * Throws if the session cannot be found.
 */
async function captureSessionWindows(session: string): Promise<IWindow[]> {
  const windowsRaw = await tmuxQuery([
    "list-windows", "-t", session, "-F",
    `#{window_index}${SEP}#{window_name}`,
  ]);

  const windows = windowsRaw.split("\n").filter(Boolean).map((line) => {
    const [index, name] = line.split(SEP);
    return { index, name };
  });

  const windowConfigs: IWindow[] = [];

  for (const window of windows) {
    const panesRaw = await tmuxQuery([
      "list-panes", "-t", `${session}:${window.index}`,
      "-F",
      `#{pane_index}${SEP}#{pane_current_path}${SEP}#{pane_current_command}${SEP}#{pane_top}${SEP}#{pane_left}${SEP}#{pane_id}`,
    ]);

    const panes = panesRaw.split("\n").filter(Boolean).map((line) => {
      const parts = line.split(SEP);
      return {
        index: parts[0],
        currentPath: parts[1],
        currentCommand: parts[2],
        top: parseInt(parts[3]),
        left: parseInt(parts[4]),
        id: parts[5],
      };
    });

    if (panes.length === 0) continue;

    // The pane running this command would otherwise record "disconnected"
    // (or "deno") as its command and re-run it on restore.
    const invokingPane = Deno.env.get("TMUX_PANE");
    const paneCommands = (pane: typeof panes[0]): string[] => {
      if (SHELLS.includes(pane.currentCommand)) return [];
      if (pane.id === invokingPane) return [];
      return [pane.currentCommand];
    };

    // Infer split direction by comparing pane top position to the first pane.
    // Same top → side-by-side → horizontal split. Different top → vertical split.
    const splitDirection = (
      firstPane: typeof panes[0],
      pane: typeof panes[0],
    ): string => pane.top === firstPane.top ? "horizontal" : "vertical";

    const [firstPane, ...restPanes] = panes;

    const windowConfig: IWindow = {
      name: window.name,
      basePath: firstPane.currentPath,
      commands: paneCommands(firstPane),
      shouldCloseAfterCommand: false,
      concatenateBasePathToGlobalBasePath: false,
    };

    if (restPanes.length > 0) {
      windowConfig.panes = restPanes.map((pane) => ({
        split: splitDirection(firstPane, pane),
        basePath: pane.currentPath,
        commands: paneCommands(pane),
        shouldCloseAfterCommand: false,
        concatenateBasePathToGlobalBasePath: false,
      }));
    }

    windowConfigs.push(windowConfig);
  }

  return windowConfigs;
}

function writeConfigFile(configName: string, config: unknown): string {
  const outputPath = `${basePathToDisconnectedDirectory}/${configName}.json`;
  const encoder = new TextEncoder();
  Deno.writeFileSync(
    outputPath,
    encoder.encode(JSON.stringify(config, null, 2) + "\n"),
  );
  return outputPath;
}

const captureCommand = new Command()
  .arguments("<session:string> [outputName:string]")
  .description(
    "Capture a running tmux session and generate a disconnected config file. " +
    "Saves window/pane layout, working directories, and currently running commands.",
  )
  .action(async (_options, session: string, outputName?: string) => {
    const configName = outputName ?? session;

    if (doesConfigFileExist(configName)) {
      console.log(`Config already exists: ${configName}`);
      console.log(`Did you mean to run: disconnected edit ${configName}?`);
      return;
    }

    let windowConfigs: IWindow[];
    try {
      windowConfigs = await captureSessionWindows(session);
    } catch (err) {
      console.error(`Could not find tmux session "${session}".`);
      console.error((err as Error).message);
      return;
    }

    const config = {
      name: configName,
      basePath: "~/",
      startingWindow: "1",
      windows: windowConfigs,
    };

    const outputPath = writeConfigFile(configName, config);
    console.log(`Config captured and saved to: ${outputPath}`);
  });

const CONFIG_NAME_PATTERN = /^[A-Za-z0-9_-]+$/;

interface IConfigMetadata {
  createdAt: string;
  updatedAt?: string;
  description?: string;
  sourceSession: string;
  hostname?: string;
  user?: string;
  tmuxVersion?: string;
  disconnectedVersion: string;
}

async function tryRun(cmd: string, args: string[]): Promise<string | undefined> {
  try {
    const { stdout, success } = await new Deno.Command(cmd, { args }).output();
    if (!success) return undefined;
    return decoder.decode(stdout).trim() || undefined;
  } catch {
    return undefined;
  }
}

function readExistingMetadata(configName: string): IConfigMetadata | undefined {
  try {
    const raw = Deno.readTextFileSync(
      `${basePathToDisconnectedDirectory}/${configName}.json`,
    );
    return JSON.parse(raw).metadata;
  } catch {
    return undefined;
  }
}

const saveCommand = new Command()
  .arguments("[session:string]")
  .description(
    "Save a running tmux session as a config file. Defaults to the current " +
    "session when run inside tmux. Prompts for a name and records metadata " +
    "(creation date, host, tmux version, etc.).",
  )
  .action(async (_options, sessionArg?: string) => {
    let session = sessionArg;
    if (!session) {
      if (!Deno.env.get("TMUX")) {
        console.error(
          "Not inside tmux. Pass a session name: disconnected save <session>",
        );
        return;
      }
      session = await tmuxQuery(["display-message", "-p", "#S"]);
    }

    let windowConfigs: IWindow[];
    try {
      windowConfigs = await captureSessionWindows(session);
    } catch (err) {
      console.error(`Could not find tmux session "${session}".`);
      console.error((err as Error).message);
      return;
    }

    const defaultName = CONFIG_NAME_PATTERN.test(session)
      ? session
      : session.replace(/[^A-Za-z0-9_-]+/g, "-");

    const configName = await Input.prompt({
      message: "Save session as",
      default: defaultName,
      validate: (value) =>
        CONFIG_NAME_PATTERN.test(value) ||
        "Use only letters, numbers, dashes, and underscores.",
    });

    const existingMetadata = doesConfigFileExist(configName)
      ? readExistingMetadata(configName)
      : undefined;

    if (doesConfigFileExist(configName)) {
      const overwrite = await Confirm.prompt({
        message: `Config "${configName}" already exists. Overwrite?`,
        default: false,
      });
      if (!overwrite) {
        console.log("Save cancelled.");
        return;
      }
    }

    const description = await Input.prompt({
      message: "Description (optional)",
      default: existingMetadata?.description ?? "",
    });

    const now = new Date().toISOString();
    const metadata: IConfigMetadata = {
      createdAt: existingMetadata?.createdAt ?? now,
      ...(existingMetadata ? { updatedAt: now } : {}),
      ...(description.trim() ? { description: description.trim() } : {}),
      sourceSession: session,
      hostname: await tryRun("uname", ["-n"]),
      user: Deno.env.get("USER"),
      tmuxVersion: await tryRun("tmux", ["-V"]),
      disconnectedVersion: VERSION,
    };

    const config = {
      name: configName,
      basePath: "~/",
      startingWindow: "1",
      metadata,
      windows: windowConfigs,
    };

    const outputPath = writeConfigFile(configName, config);
    console.log(
      `Saved ${windowConfigs.length} window(s) from "${session}" to: ${outputPath}`,
    );
    console.log(`Restore it with: disconnected start ${configName}`);
  });

await new Command()
  .name("Disconnected")
  .version(VERSION)
  .description(
    "Disconnected is a simple tmux session creator. Using JSON you can specify how many windows you want, and what commands to run in each of those windows.",
  )
  .action(async (_options, ..._args) => {
    await createNeededDirectoriesAndFiles(
      basePathToDisconnectedDirectory,
      baseConfigFile,
    );
  })
  .command("init", initCommand)
  .command("start", startCommand)
  .command("list", listCommand)
  .command("new", createNewConfigCommand)
  .command("edit", editConfigCommand)
  .command("rm", rmConfigCommand)
  .command("capture", captureCommand)
  .command("save", saveCommand)
  .parse(Deno.args);
