import { useRef } from 'react';
import type { Persistence } from './DurabilityBanner';
import { announce } from '../lib/announce';
import { useDismissable, useReturnFocus } from '../lib/focus';
import { useIsNarrow } from '../lib/viewport';
import { TOOLS } from '../lib/webmcp';
import { useI18n } from '../i18n';
import { rich } from '../i18n/rich';
import { LOCALE_LABELS } from '../i18n/locales';
import {
  APPEARANCES,
  EDITORS,
  LANGUAGES,
  MEASURES,
  MOTIONS,
  SPACINGS,
  STYLES,
  TEXT_SIZES,
  type Appearance,
  type DisplayPrefs,
  type EditorPref,
  type LanguagePref,
  type Measure,
  type Motion,
  type Spacing,
  type Style,
  type TextSize,
} from '../lib/prefs';
import type { Bible } from '@scriptura/core/types';
import type { PreparedImport } from '../lib/importer';
import { Icon } from './Icon';
import { ImportButton, ImportNotes, useImportFlow } from './ImportControl';

interface SettingsPanelProps {
  persistence: Persistence;
  mirroring: boolean;
  storage: { usage: number; quota: number } | null;
  agentSupported: boolean;
  agentEnabled: boolean;
  onAgentToggle: (enabled: boolean) => void;
  onChooseFolder: () => void;
  onExport: () => void;
  /** The open Bible, which import checks highlights against; null until one has loaded. */
  bible: Bible | null;
  /** Import has been stored: the app reads its notes, boards, highlights and colour names again. */
  onImported: (written: PreparedImport) => Promise<void> | void;
  onClose: () => void;
  onHelp?: () => void;
  prefs: DisplayPrefs;
  onPrefs: (patch: Partial<DisplayPrefs>) => void;
}

/**
 * What this device does with your work, and who else may see it.
 *
 * Both halves belong together: durability is what happens to your notes when
 * you are not looking, and the agent switch is who else may read them. Those
 * are the two questions a local-first app owes a plain answer to.
 */
export function SettingsPanel({
  persistence,
  mirroring,
  storage,
  agentSupported,
  agentEnabled,
  onAgentToggle,
  onChooseFolder,
  onExport,
  bible,
  onImported,
  onClose,
  onHelp,
  prefs,
  onPrefs,
}: SettingsPanelProps) {
  const { t, fmt, locale } = useI18n();
  const words = t.settings;
  const narrow = useIsNarrow();
  const root = useRef<HTMLElement>(null);
  const importFlow = useImportFlow(bible, onImported);
  // ⚠️ Not while import is reading or writing: closing unmounts the flow, and with it the
  // preview that is about to open and the answer to what was picked. The button says
  // "Reading…" meanwhile, and it is a matter of a moment.
  const close = () => {
    if (importFlow.busy === 'idle') onClose();
    else announce(importFlow.busy === 'writing' ? t.importer.importing : t.importer.reading, { force: true });
  };
  // Only mounted while open: Escape closes it, and focus returns to the chip
  // that opened it when it unmounts (2.4.3).
  useDismissable(true, close, root, { outside: false });
  useReturnFocus(true, '[data-testid="settings-open"]');

  return (
    <section ref={root} className="settings" id="settings-panel" data-testid="settings-panel" aria-label={words.title}>
      <header className="settings__bar">
        <h1 className="settings__title">{words.title}</h1>
        <button
          type="button"
          className="settings__close"
          data-testid="settings-close"
          onClick={close}
          aria-label={words.close}
        >
          <Icon name="x" />
        </button>
      </header>

      {/* First, because everything below is in it. Each language is named in
          itself and carries its own lang, so a reader looking for their own
          language finds it whatever the interface is in now, and a screen
          reader says it in that language's voice (3.1.2). */}
      <section className="settings__group">
        <h2 className="settings__heading">{words.language}</h2>
        <div className="settings__field">
          <label htmlFor="pref-language">{words.languageLabel}</label>
          <select
            id="pref-language"
            data-testid="pref-language"
            value={prefs.language}
            onChange={(e) => onPrefs({ language: e.target.value as LanguagePref })}
          >
            {LANGUAGES.map((value) =>
              value === 'system' ? (
                <option key={value} value={value}>
                  {words.languageSystem}
                </option>
              ) : (
                <option key={value} value={value} lang={value}>
                  {LOCALE_LABELS[value]}
                </option>
              )
            )}
          </select>
        </div>
        <p className="settings__note">{words.languageNote}</p>
      </section>

      {/* Reading is the whole point, so how it reads comes first. Every choice
          here is a real <label> on a real <select>: a visible name, a native
          control, and nothing to relearn. */}
      <section className="settings__group">
        <h2 className="settings__heading">{words.display}</h2>
        {/* Each style as a tile drawn in that style — its paper, its ink,
            its title face, its verse number and highlight — so the choice
            shows what it gives rather than naming it. Native radios under
            the tiles: a group name, arrow keys and a checked state for
            free. Each tile follows the page's light or dark, as the choice
            will. The picture is decoration; the name is the label. */}
        <fieldset className="style-picker" data-testid="pref-style">
          <legend className="style-picker__legend">{words.style}</legend>
          <div className="style-picker__tiles">
            {STYLES.map((style) => (
              <label key={style} className="style-tile" data-style-preview={style}>
                <input
                  type="radio"
                  name="pref-style"
                  value={style}
                  className="style-tile__input"
                  data-testid={`pref-style-${style}`}
                  checked={prefs.style === style}
                  onChange={() => onPrefs({ style: style as Style })}
                />
                <span className="style-tile__name">{words.styles[style]}</span>
                <span className="style-tile__sample" aria-hidden="true">
                  <span className="style-tile__num">1</span>
                  <span className="style-tile__line style-tile__line--marked" />
                  <span className="style-tile__line" />
                  <span className="style-tile__line style-tile__line--short" />
                </span>
                <span className="style-tile__check" aria-hidden="true">
                  <Icon name="check" />
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <div className="settings__field">
          <label htmlFor="pref-appearance">{words.appearance}</label>
          <select
            id="pref-appearance"
            data-testid="pref-appearance"
            value={prefs.appearance}
            onChange={(e) => onPrefs({ appearance: e.target.value as Appearance })}
          >
            {APPEARANCES.map((appearance) => (
              <option key={appearance} value={appearance}>
                {words.appearances[appearance]}
              </option>
            ))}
          </select>
        </div>
        <div className="settings__field">
          <label htmlFor="pref-text-size">{words.textSize}</label>
          <select
            id="pref-text-size"
            data-testid="pref-text-size"
            value={prefs.textSize}
            onChange={(e) => onPrefs({ textSize: Number(e.target.value) as TextSize })}
          >
            {TEXT_SIZES.map((n) => (
              <option key={n} value={n}>
                {fmt.percent(n)}
              </option>
            ))}
          </select>
        </div>
        <div className="settings__field">
          <label htmlFor="pref-spacing">{words.spacing}</label>
          <select
            id="pref-spacing"
            data-testid="pref-spacing"
            value={prefs.spacing}
            onChange={(e) => onPrefs({ spacing: e.target.value as Spacing })}
          >
            {SPACINGS.map((sp) => (
              <option key={sp} value={sp}>
                {words.spacings[sp]}
              </option>
            ))}
          </select>
        </div>
        <div className="settings__field">
          <label htmlFor="pref-measure">{words.measure}</label>
          <select
            id="pref-measure"
            data-testid="pref-measure"
            value={prefs.measure}
            onChange={(e) => onPrefs({ measure: e.target.value as Measure })}
          >
            {MEASURES.map((m) => (
              <option key={m} value={m}>
                {words.measures[m]}
              </option>
            ))}
          </select>
        </div>
        {/* How the chapter is laid out, and nothing else: a press on a
            sentence still picks its verse either way. */}
        <label className="settings__toggle">
          <input
            type="checkbox"
            data-testid="pref-verse-lines"
            checked={prefs.verseLines}
            onChange={(e) => onPrefs({ verseLines: e.target.checked })}
          />
          <span>{words.verseLines}</span>
        </label>
        <label className="settings__toggle">
          <input
            type="checkbox"
            data-testid="pref-verse-numbers"
            checked={prefs.verseNumbers}
            onChange={(e) => onPrefs({ verseNumbers: e.target.checked })}
          />
          <span>{words.verseNumbers}</span>
        </label>
        {/* Offered where it does something: the one-pane layout, which a
            desktop window zoomed far in gets too. Off, the menus move only
            when their button is pressed (lib/recede.ts). */}
        {narrow && (
          <label className="settings__toggle">
            <input
              type="checkbox"
              data-testid="pref-recede-menus"
              checked={prefs.recedeMenus}
              onChange={(e) => onPrefs({ recedeMenus: e.target.checked })}
            />
            <span>{words.recedeMenus}</span>
          </label>
        )}
        <div className="settings__field">
          <label htmlFor="pref-editor">{words.editor}</label>
          <select
            id="pref-editor"
            data-testid="pref-editor"
            value={prefs.editor}
            onChange={(e) => onPrefs({ editor: e.target.value as EditorPref })}
          >
            {EDITORS.map((ed) => (
              <option key={ed} value={ed}>
                {words.editors[ed]}
              </option>
            ))}
          </select>
        </div>
        <p className="settings__note">
          {words.displayNote}
        </p>
      </section>

      <section className="settings__group">
        <h2 className="settings__heading">{words.accessibility}</h2>
        <div className="settings__field">
          <label htmlFor="pref-motion">{words.motion}</label>
          <select
            id="pref-motion"
            data-testid="pref-motion"
            value={prefs.motion}
            onChange={(e) => onPrefs({ motion: e.target.value as Motion })}
          >
            {MOTIONS.map((m) => (
              <option key={m} value={m}>
                {words.motions[m]}
              </option>
            ))}
          </select>
        </div>
        <label className="settings__toggle">
          <input
            type="checkbox"
            data-testid="pref-markers"
            checked={prefs.markers}
            onChange={(e) => onPrefs({ markers: e.target.checked })}
          />
          <span>{words.markers}</span>
        </label>
      </section>

      <section className="settings__group">
        <h2 className="settings__heading">{words.storage}</h2>
        <p className="settings__body" data-testid="settings-persistence">
          {words.persistence[persistence]}
        </p>
        {storage && storage.quota > 0 && (
          <p className="settings__body">
            {words.usedOnDevice(fmt.bytes(storage.usage), fmt.bytes(storage.quota))}
          </p>
        )}
        <p className="settings__body">
          {mirroring ? words.mirrored : words.notMirrored}
        </p>
        <div className="settings__actions">
          <button type="button" className="settings__action" data-testid="settings-export" onClick={onExport}>
            {words.exportAll}
          </button>
          <ImportButton flow={importFlow} />
          <button type="button" className="settings__action" data-testid="settings-mirror" onClick={onChooseFolder}>
            {mirroring ? words.anotherFolder : words.mirror}
          </button>
        </div>
        <ImportNotes flow={importFlow} />
      </section>

      <section className="settings__group">
        <h2 className="settings__heading">{words.assistant}</h2>
        <p className="settings__body">{rich(words.assistantIntro)}</p>

        <label className="settings__toggle">
          <input
            type="checkbox"
            data-testid="agent-toggle"
            checked={agentEnabled}
            onChange={(e) => onAgentToggle(e.target.checked)}
          />
          <span>{words.assistantToggle}</span>
        </label>

        {/* Said even when off, because "why is this greyed out" is the next
            question and the honest answer is that almost no browser has it. */}
        <p className="settings__note" data-testid="agent-support">
          {agentSupported ? words.assistantSupported : words.assistantUnsupported}
        </p>

        <p className="settings__body">{rich(words.assistantReadOnly)}</p>

        <details className="settings__tools">
          <summary>{words.assistantTools(TOOLS.length)}</summary>
          {locale !== 'en-US' && <p className="settings__note">{words.toolsInEnglish}</p>}
          <ul role="list">
            {TOOLS.map((tool) => (
              <li key={tool.name}>
                <code>{tool.name}</code>{' '}
                <span className={tool.annotations.readOnlyHint ? 'settings__tag' : 'settings__tag settings__tag--write'}>
                  {tool.annotations.readOnlyHint ? words.toolReads : words.toolNeedsApproval}
                </span>
                {/* The assistant reads these in English, so they stay English (3.1.2). */}
                <span className="settings__tool-desc" lang={locale === 'en-US' ? undefined : 'en'}>
                  {tool.description}
                </span>
              </li>
            ))}
          </ul>
        </details>
      </section>

      {onHelp && (
        <section className="settings__group">
          <h2 className="settings__heading">{words.help}</h2>
          <p className="settings__body">{words.helpIntro}</p>
          <div className="settings__actions">
            <button type="button" className="settings__action" data-testid="settings-help" onClick={onHelp}>
              {words.openHelp}
            </button>
          </div>
        </section>
      )}
    </section>
  );
}
