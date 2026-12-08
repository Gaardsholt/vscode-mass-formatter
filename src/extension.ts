import * as vscode from "vscode";
import ignore from "ignore";

function stripTrailingSlash(p: string): string {
  return p.length > 1 && p.endsWith("/") ? p.slice(0, -1) : p;
}

function posixDirname(p: string): string {
  const normalized = stripTrailingSlash(p);
  const idx = normalized.lastIndexOf("/");
  if (idx <= 0) {
    return idx === 0 ? "/" : ".";
  }
  return normalized.slice(0, idx);
}

function posixRelative(from: string, to: string): string {
  const base = stripTrailingSlash(from);
  if (to === base) {
    return "";
  }
  const prefix = base === "/" ? "/" : `${base}/`;
  return to.startsWith(prefix) ? to.slice(prefix.length) : to;
}

function posixJoin(base: string, part: string): string {
  if (base === "/") {
    return `/${part}`;
  }
  return `${stripTrailingSlash(base)}/${part}`;
}

export function activate(context: vscode.ExtensionContext) {
  const disposable = vscode.commands.registerCommand(
    "mass-formatter.formatAllFiles",
    async () => {
      const workspaceFolders = vscode.workspace.workspaceFolders;
      if (!workspaceFolders) {
        vscode.window.showInformationMessage("No workspace folder found.");
        return;
      }
      const workspaceFolder = workspaceFolders[0];
      const rootPath = stripTrailingSlash(workspaceFolder.uri.path);
      const decoder = new TextDecoder();

      // Find all .gitignore files in the workspace
      const gitignoreUris = await vscode.workspace.findFiles("**/.gitignore");
      // Map: directory path -> .gitignore content
      const gitignoreMap = new Map<string, string>();
      for (const uri of gitignoreUris) {
        try {
          const content = await vscode.workspace.fs.readFile(uri);
          gitignoreMap.set(posixDirname(uri.path), decoder.decode(content));
        } catch {
          // ignore read errors
        }
      }

      // Get ignored globs from settings
      const ignoreGlobs =
        vscode.workspace
          .getConfiguration("mass-formatter")
          .get<string[]>("ignore") || [];

      // Cache for ignore instances
      const ignoreCache = new Map<string, ReturnType<typeof ignore>>();

      // Find all files in the workspace
      const allFiles = await vscode.workspace.findFiles("**/*");

      // Helper: get ignore rules for a directory, using cache
      function getIgnoreForDir(dir: string): ReturnType<typeof ignore> {
        if (ignoreCache.has(dir)) {
          return ignoreCache.get(dir)!;
        }

        const ig = ignore();
        ig.add(ignoreGlobs);

        const pathParts = posixRelative(rootPath, dir)
          .split("/")
          .filter(Boolean);
        let currentPath = rootPath;

        if (gitignoreMap.has(currentPath)) {
          ig.add(gitignoreMap.get(currentPath)!);
        }

        for (const part of pathParts) {
          currentPath = posixJoin(currentPath, part);
          if (gitignoreMap.has(currentPath)) {
            ig.add(gitignoreMap.get(currentPath)!);
          }
        }

        ignoreCache.set(dir, ig);
        return ig;
      }

      const filesToFormat = allFiles.filter((file) => {
        const relativePath = posixRelative(rootPath, file.path);
        if (!relativePath) {
          return false;
        }
        const dir = posixDirname(file.path);
        const ig = getIgnoreForDir(dir);
        return !ig.ignores(relativePath);
      });

      if (filesToFormat.length === 0) {
        vscode.window.showInformationMessage(
          "No files to format (or all are ignored by git)."
        );
        return;
      }

      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: "Formatting all files...",
          cancellable: true,
        },
        async (progress, token) => {
          for (let i = 0; i < filesToFormat.length; i++) {
            if (token.isCancellationRequested) {
              break;
            }

            const file = filesToFormat[i];
            progress.report({
              message: `Formatting ${vscode.workspace.asRelativePath(file)}`,
              increment: 100 / filesToFormat.length,
            });

            try {
              const document = await vscode.workspace.openTextDocument(file);
              const edits = await vscode.commands.executeCommand<
                vscode.TextEdit[]
              >("vscode.executeFormatDocumentProvider", document.uri);

              if (edits) {
                const workEdits = new vscode.WorkspaceEdit();
                workEdits.set(document.uri, edits);
                await vscode.workspace.applyEdit(workEdits);
              }

              if (document.isDirty) {
                await document.save();
              }
            } catch (e) {
              vscode.window.showErrorMessage(
                `Could not format ${vscode.workspace.asRelativePath(
                  file
                )}: ${e}`
              );
            }
          }
        }
      );

      vscode.window.showInformationMessage("Finished formatting all files.");
    }
  );

  context.subscriptions.push(disposable);
}

// This method is called when your extension is deactivated
export function deactivate() {}
