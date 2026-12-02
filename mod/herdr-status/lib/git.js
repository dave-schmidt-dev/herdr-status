import { parsePorcelainV2 } from "./loose.js";

function leaf(path) {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

function errorText(error) {
  let text;
  if (typeof error === "string") {
    text = error;
  } else if (error && typeof error.message === "string") {
    text = error.message;
  } else {
    text = String(error ?? "");
  }
  return text.length > 160 ? `${text.slice(0, 157)}...` : text;
}

/**
 * Collect dirty or unpushed repositories for live pane folders.
 *
 * The command runner is injected so this helper stays independent of Herdr.
 * Promise.all preserves input order, which keeps the first pane per repo.
 */
export async function gitRows(panes, exec) {
  const paneByCwd = new Map();
  for (const pane of panes) {
    if (typeof pane.cwd !== "string" || pane.cwd === "") continue;
    if (!paneByCwd.has(pane.cwd)) paneByCwd.set(pane.cwd, pane.pane);
  }

  const resolved = await Promise.all(
    [...paneByCwd].map(async ([cwd, paneId]) => {
      try {
        const result = await exec("git", ["rev-parse", "--show-toplevel"], { cwd });
        return result.code === 0 ? { top: result.stdout.trim(), paneId } : null;
      } catch {
        return null;
      }
    }),
  );
  const tops = new Map();
  for (const repo of resolved) {
    if (repo?.top && !tops.has(repo.top)) tops.set(repo.top, repo.paneId);
  }

  const statuses = await Promise.all(
    [...tops].map(async ([top, paneId]) => {
      try {
        const result = await exec(
          "git",
          ["--no-optional-locks", "status", "--porcelain=v2", "--branch"],
          { cwd: top },
        );
        return { top, paneId, result };
      } catch (caught) {
        return { top, paneId, error: errorText(caught) };
      }
    }),
  );

  let error = null;
  const items = [];
  for (const { top, paneId, result, error: statusError } of statuses) {
    if (statusError !== undefined) {
      error = `git status: ${leaf(top)}: ${statusError}`;
      continue;
    }
    if (result.code !== 0) {
      error = `git status: ${leaf(top)} exited ${result.code}`;
      continue;
    }
    const { dirty, ahead } = parsePorcelainV2(result.stdout);
    if (dirty === 0 && ahead === 0) continue;
    const repo = leaf(top);
    items.push({
      key: `git:${top}`,
      kind: "git",
      top,
      repo,
      dirty,
      ahead,
      title: `${repo}: ${dirty} uncommitted, ${ahead} unpushed`,
      body: top,
      level: "info",
      script: false,
      focus: paneId ? { pane: paneId } : null,
      line: `${repo}: ${dirty} uncommitted, ${ahead} unpushed`,
    });
  }
  return { items, error };
}
