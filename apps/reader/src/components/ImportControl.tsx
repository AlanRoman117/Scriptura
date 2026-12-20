import { useEffect, useId, useRef, useState } from 'react';
import type { Bible } from '@scriptura/core/types';
import { useI18n } from '../i18n';
import { announce } from '../lib/announce';
import { useDismissable } from '../lib/focus';
import { ImportError } from '../lib/import-error';
import type { ImportPlan, SkipReason, Skipped } from '../lib/importing';
import {
  DeviceReadError,
  OneExportError,
  applyImport,
  booksOf,
  hasChanges,
  prepareImport,
  type PreparedImport,
} from '../lib/importer';

/** Everything the button and the notes under it share. */
export type ImportFlow = ReturnType<typeof useImportFlow>;

/** How many skipped items to list under each reason before "and N more". */
const SHOWN_PER_REASON = 20;

/**
 * Import: a button, a file picker behind it, a preview, and the result.
 *
 * - The picker is a real `<input type="file">`, visually hidden and opened from
 *   the button's own click handler: iOS Safari only opens it from a user
 *   gesture, and an `await` before `.click()` loses the gesture.
 * - **Nothing is written before Confirm.** Picking reads, checks and plans; the
 *   dialog says what would happen; Confirm writes it in one transaction
 *   (`applyImport`) and Cancel, Escape or the backdrop write nothing.
 * - A native <dialog> opened with `showModal()`, like the other previews: the
 *   page behind is inert, Tab stays inside, Escape is a cancel. Focus goes to
 *   the dialog, so its name and its first paragraph (that nothing on the device
 *   changes) are read before anything else, and comes back to the button.
 * - Every failure is a code turned into a sentence in the interface language
 *   (`t.importer.errors`), never the browser's or the library's own message,
 *   and is announced (assertively) and shown.
 *
 * ⚠️ No effect here sets a state to what it already is (the fast-typing rule):
 * the only effect opens the dialog; everything else is an event handler.
 */
export function useImportFlow(
  /** The open Bible: import checks every anchor against its books, so it cannot run without one. */
  bible: Bible | null,
  /** Called once the plan is stored, with what was written: the app adds it to what it shows. */
  onImported: (written: PreparedImport) => Promise<void> | void
) {
  const { t } = useI18n();
  const words = t.importer;
  const input = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState<'idle' | 'reading' | 'writing'>('idle');
  const [plan, setPlan] = useState<PreparedImport | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const titleId = useId();
  const ledeId = useId();
  const noteId = useId();
  // True the instant a pick starts and until its answer is shown: a second
  // click in the same tick must not start a second read.
  const working = useRef(false);
  // True from Confirm until the transaction has ended. Read by the dialog's close handlers,
  // which run in the browser's own time and would see a stale `busy`.
  const writing = useRef(false);
  // Closes this code asked for whose `close` event has not arrived yet. The event comes at
  // the next animation frame, which a busy page can put off for seconds: long enough for
  // the next preview to have been rendered, and even (before its effect runs) to look shut.
  // An event that answers one of these is ours, whenever it lands, and closes nothing.
  const closing = useRef(0);

  const finish = (focusButton = true) => {
    setPlan(null);
    if (dialog.current?.open) {
      closing.current += 1;
      dialog.current.close();
    }
    if (focusButton) {
      // The browser gives focus back on close too, but not every engine does.
      requestAnimationFrame(() => {
        if (button.current?.isConnected && document.activeElement !== button.current) button.current.focus();
      });
    }
  };
  const cancel = () => {
    if (writing.current) return;
    finish();
  };

  // On the dismiss stack while open, so Escape is the dialog's alone and the
  // Settings panel underneath does not close with it.
  useDismissable(plan !== null, cancel, dialog, { outside: false });

  useEffect(() => {
    const el = dialog.current;
    if (!el || !plan) return;
    // Guarded: StrictMode runs effects twice, and showModal() throws on an open dialog.
    if (!el.open) el.showModal();
    el.focus();
  }, [plan]);

  const failWith = (error: unknown) => {
    // Only a failure to read the device's own stores is "your notes could not be read";
    // a picked file the browser cannot read (a cloud file, say) is not.
    const text =
      error instanceof OneExportError
        ? words.oneExport
        : error instanceof ImportError
          ? words.errors[error.code]
          : error instanceof DeviceReadError
            ? words.unreadable
            : words.errors.unknown;
    setProblem(text);
    announce(text, { assertive: true, force: true });
  };

  const open = () => {
    if (working.current) return;
    setResult(null);
    if (!bible) {
      setProblem(words.needsBible);
      announce(words.needsBible, { assertive: true, force: true });
      return;
    }
    setProblem(null);
    // Synchronous, inside the click: iOS Safari refuses a picker opened later.
    input.current?.click();
  };

  const picked = async (list: FileList | null) => {
    const files = list ? Array.from(list) : [];
    // So that picking the same file again, after fixing it, is a change.
    if (input.current) input.current.value = '';
    if (files.length === 0 || !bible || working.current) return;
    working.current = true;
    setBusy('reading');
    announce(words.reading, { force: true });
    try {
      const next = await prepareImport(files, booksOf(bible));
      setPlan(next);
    } catch (error) {
      failWith(error);
    } finally {
      working.current = false;
      setBusy('idle');
    }
  };

  const confirm = async () => {
    if (!plan || working.current) return;
    working.current = true;
    writing.current = true;
    setBusy('writing');
    announce(words.importing, { force: true });
    try {
      await applyImport(plan);
    } catch (error) {
      writing.current = false;
      // An id that appeared since the preview aborts the whole write (ConstraintError).
      const changed = typeof error === 'object' && error !== null && (error as { name?: string }).name === 'ConstraintError';
      const text = changed ? words.changed : words.writeFailed;
      setProblem(text);
      announce(text, { assertive: true, force: true });
      working.current = false;
      setBusy('idle');
      finish();
      return;
    }
    const counts = {
      notes: plan.notes.add.length + plan.notes.copies.length,
      boards: plan.boards.add.length + plan.boards.copies.length,
      highlights: plan.highlights.add.length,
      colourNames: plan.colorLabels.added,
    };
    writing.current = false;
    // The write is done whatever happens next: say so even if the page cannot show it.
    try {
      await onImported(plan);
    } catch {
      // The stores hold it; the next load shows it.
    }
    const said = words.done(counts);
    setResult(said);
    announce(said, { force: true });
    working.current = false;
    setBusy('idle');
    finish();
  };

  return {
    words,
    bible,
    busy,
    plan,
    problem,
    result,
    input,
    button,
    dialog,
    ids: { title: titleId, lede: ledeId, note: noteId },
    open,
    picked,
    confirm,
    cancel,
    writing,
    closing,
  };
}

/** The Import button, and the picker behind it. Sits beside Export. */
export function ImportButton({ flow }: { flow: ImportFlow }) {
  const { words, bible, busy, button, input, ids, open, picked } = flow;
  return (
    <>
      <button
        ref={button}
        type="button"
        className="settings__action"
        data-testid="settings-import"
        aria-disabled={!bible || busy !== 'idle' ? true : undefined}
        aria-describedby={ids.note}
        aria-busy={busy !== 'idle' ? true : undefined}
        onClick={open}
      >
        {busy === 'reading' ? words.busy : words.button}
      </button>
      <input
        ref={input}
        type="file"
        multiple
        accept=".zip,.json,.md,application/zip,application/json,text/markdown"
        className="visually-hidden"
        data-testid="import-input"
        // Reached through the button; two stops for one act would be noise.
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => void picked(e.target.files)}
      />
    </>
  );
}

/** What import says under the buttons, and the preview it opens. */
export function ImportNotes({ flow }: { flow: ImportFlow }) {
  const { t } = useI18n();
  const { words, bible, busy, plan, problem, result, dialog, ids, confirm, cancel, writing, closing } = flow;
  return (
    <>
      <p className="settings__note import__intro" id={ids.note} data-testid="import-intro">
        {bible ? words.intro : words.needsBible}
      </p>
      {problem && (
        <p className="settings__body import__problem" data-testid="import-error">
          {problem}
        </p>
      )}
      {result && (
        <p className="settings__body" data-testid="import-result">
          {result}
        </p>
      )}

      <dialog
        ref={dialog}
        className="proposal import"
        aria-labelledby={ids.title}
        aria-describedby={ids.lede}
        data-testid="import-preview"
        tabIndex={-1}
        // Escape is a cancel, unless a write is under way: that one is let finish.
        onCancel={(e) => {
          if (writing.current) e.preventDefault();
        }}
        onClose={() => {
          // ⚠️ `close` is fired at the next animation frame, not when close() is called.
          // The first preview's could arrive once the next preview was rendered: open, it
          // was cancelled mid-read; not yet opened by its effect, it was cancelled and then
          // opened empty, a dialog with nothing in it (a macOS runner, preview.24's release
          // PR, 4 runs in 40 and then 1). An event answering a close of ours closes nothing,
          // and a dialog that is open now is not closing.
          if (closing.current > 0) {
            closing.current -= 1;
            return;
          }
          if (dialog.current?.open) return;
          // Chrome lets the page cancel only the first Escape; a second closes the dialog
          // whatever `onCancel` says. A write cannot be taken back half way, so keep it modal.
          if (writing.current) {
            if (dialog.current && !dialog.current.open) dialog.current.showModal();
            return;
          }
          if (plan) cancel();
        }}
      >
        {plan && (
          <div className="proposal__box">
            <header className="proposal__bar">
              <h2 className="proposal__title" id={ids.title}>
                {words.title}
              </h2>
            </header>
            <p className="proposal__lede" id={ids.lede} data-testid="import-lede">
              {words.lede}
            </p>
            <div
              className="proposal__body import__body"
              role="region"
              aria-label={words.details}
              // A region that scrolls can be scrolled from the keyboard (2.1.1).
              tabIndex={0}
            >
              <Summary plan={plan} />
              <SkippedList skipped={plan.skipped} />
            </div>
            <footer className="proposal__actions">
              <button
                type="button"
                className="proposal__action"
                data-testid="import-cancel"
                aria-disabled={busy === 'writing' ? true : undefined}
                onClick={cancel}
              >
                {hasChanges(plan) ? t.common.cancel : words.close}
              </button>
              {hasChanges(plan) && (
                <button
                  type="button"
                  className="proposal__action proposal__action--primary"
                  data-testid="import-confirm"
                  aria-disabled={busy === 'writing' ? true : undefined}
                  onClick={() => void confirm()}
                >
                  {busy === 'writing' ? words.importing : words.confirm}
                </button>
              )}
            </footer>
          </div>
        )}
      </dialog>
    </>
  );
}

/** What will be added, and what is already here. */
function Summary({ plan }: { plan: ImportPlan }) {
  const { t } = useI18n();
  const words = t.importer;
  const adds: string[] = [];
  if (plan.notes.add.length > 0) adds.push(words.notes(plan.notes.add.length));
  if (plan.notes.copies.length > 0) adds.push(words.noteCopies(plan.notes.copies.length));
  if (plan.boards.add.length > 0) adds.push(words.boards(plan.boards.add.length));
  if (plan.boards.copies.length > 0) adds.push(words.boardCopies(plan.boards.copies.length));
  if (plan.highlights.add.length > 0) adds.push(words.highlights(plan.highlights.add.length));
  if (plan.colorLabels.added > 0) adds.push(words.colourNames(plan.colorLabels.added));

  const kept: string[] = [];
  if (plan.notes.unchanged > 0) kept.push(words.sameNotes(plan.notes.unchanged));
  if (plan.boards.unchanged > 0) kept.push(words.sameBoards(plan.boards.unchanged));
  if (plan.highlights.kept > 0) kept.push(words.keptHighlights(plan.highlights.kept));
  if (plan.colorLabels.kept > 0) kept.push(words.keptColourNames(plan.colorLabels.kept));

  return (
    <>
      {adds.length > 0 ? (
        <section data-testid="import-adds">
          <h3 className="import__heading">{words.addHeading}</h3>
          <ul className="import__list">
            {adds.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </section>
      ) : (
        <p className="proposal__meta" data-testid="import-nothing-new">
          {words.nothingNew}
        </p>
      )}
      {kept.length > 0 && (
        <section data-testid="import-kept">
          <h3 className="import__heading">{words.keptHeading}</h3>
          <ul className="import__list">
            {kept.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/** What was left out, grouped by reason, each group capped. */
function SkippedList({ skipped }: { skipped: Skipped[] }) {
  const { t } = useI18n();
  const words = t.importer;
  if (skipped.length === 0) return null;
  const groups = new Map<SkipReason, Skipped[]>();
  for (const item of skipped) {
    const list = groups.get(item.reason);
    if (list) list.push(item);
    else groups.set(item.reason, [item]);
  }
  // `+N` entries stand for N records past a cap, so they count as N, not as one.
  const countOf = (item: Skipped) => (/^\+\d+$/.test(item.ref) ? Number(item.ref.slice(1)) : 1);
  const total = skipped.reduce((n, item) => n + countOf(item), 0);
  return (
    <section data-testid="import-skipped">
      <h3 className="import__heading">{words.skippedHeading(total)}</h3>
      {[...groups].map(([reason, items]) => {
        const shown = items.slice(0, SHOWN_PER_REASON);
        const hidden = items.slice(SHOWN_PER_REASON).reduce((n, item) => n + countOf(item), 0);
        return (
          <div key={reason} className="import__group" data-testid={`import-skipped-${reason}`}>
            <h4 className="import__reason">{words.skipReasons[reason]}</h4>
            <ul className="import__list">
              {shown.map((item, i) => (
                <li key={i} className="import__ref">
                  {/* Names from the file are the file's words, not the interface's:
                      isolated so a right-to-left name cannot reorder what is around it. */}
                  {words.kinds[item.kind]}
                  {': '}
                  {/^\+\d+$/.test(item.ref) ? words.more(Number(item.ref.slice(1))) : <bdi>{item.ref}</bdi>}
                </li>
              ))}
              {hidden > 0 && <li className="import__ref">{words.more(hidden)}</li>}
            </ul>
          </div>
        );
      })}
    </section>
  );
}
