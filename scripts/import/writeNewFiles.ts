import {
  closeSync,
  linkSync,
  lstatSync,
  mkdtempSync,
  openSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

/** `label` stands for the file in an error, because its path is private. */
type NewFile = { label: string; file: string; content: string };

type Draft = { label: string; target: string; staging: string; draft: string };

const createDraft = ({ label, file }: NewFile): Draft => {
  const target = path.resolve(file);
  const staging = mkdtempSync(
    path.join(path.dirname(target), ".provider-exports-"),
  );
  return { label, target, staging, draft: path.join(staging, "draft") };
};

const writeDraft = (draft: string, content: string) => {
  const handle = openSync(draft, "wx", 0o600);
  try {
    writeFileSync(handle, content);
  } finally {
    closeSync(handle);
  }
};

const isSameFile = (a: string, b: string) => {
  const [first, second] = [a, b].map((file) =>
    lstatSync(file, { bigint: true, throwIfNoEntry: false }),
  );
  return (
    first !== undefined && first.dev === second?.dev && first.ino === second.ino
  );
};

/**
 * Another process can replace the target after any check of it. So this moves the target
 * into the private directory, checks it there, and puts back a file that is not ours.
 */
const withdraw = ({ target, staging, draft }: Draft) => {
  if (!isSameFile(target, draft)) return;
  const taken = path.join(staging, "taken");
  renameSync(target, taken);
  if (!isSameFile(taken, draft)) linkSync(taken, target);
};

/** If `before` fails, the directory stays, because it can hold a file of another process. */
const removeStaging = (staging: string, before?: () => void) => {
  try {
    before?.();
    rmSync(staging, { recursive: true });
  } catch {
    process.emitWarning(
      `Could not clean up ${path.basename(staging)}, a private directory next to an output. Check it, then delete it.`,
    );
  }
};

/**
 * Creates all `files` or none, and never replaces or removes a file of another process.
 * Each file is complete before the first gets its name. `guard` turns a failure into the
 * error for that label.
 */
export const writeNewFiles = (
  files: readonly NewFile[],
  guard: (label: string, write: () => void) => void,
): void => {
  const drafts: Draft[] = [];
  try {
    for (const newFile of files) {
      guard(newFile.label, () => {
        const created = createDraft(newFile);
        drafts.push(created);
        writeDraft(created.draft, newFile.content);
      });
    }
    for (const { label, draft, target } of drafts) {
      guard(label, () => linkSync(draft, target));
    }
  } catch (error) {
    for (const draft of drafts) {
      removeStaging(draft.staging, () => withdraw(draft));
    }
    throw error;
  }
  for (const { staging } of drafts) removeStaging(staging);
};
