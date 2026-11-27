// "+ Jot": a button on every screen that opens a blank page for free writing.
// Each jot is added to that day's jots.md with the time. The unsent text is
// kept on the device until it's saved.

import { useEffect, useState } from 'react';
import { dateKey, formatDay, pad } from '../lib/dates';
import type { Jot } from '../lib/entries';
import { explainError } from '../lib/github';
import type { Journal } from '../lib/journal';
import type { JournalIndex } from '../lib/journalIndex';
import { clearDraft, loadDraft, saveDraft } from '../lib/store';
import type { ToastState } from './ui';

const DRAFT = 'jot';

export function JotButton({ journal, onSaved, toast }: { journal: Journal; onSaved: (date: string, jots: Jot[], index: JournalIndex) => void; toast: (t: ToastState) => void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(() => loadDraft<string>(DRAFT) ?? '');
  const [saving, setSaving] = useState(false);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    if (text) saveDraft(DRAFT, text);
    else clearDraft(DRAFT);
  }, [text]);

  useEffect(() => {
    if (!open) return;
    setNow(new Date());
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  async function save() {
    if (!text.trim()) return;
    setSaving(true);
    const at = new Date();
    const date = dateKey(at);
    const time = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
    try {
      const r = await journal.saveJot(date, text, time);
      onSaved(date, r.jots, r.index);
      setText('');
      setOpen(false);
      toast({ text: `Jot saved · ${time}` });
    } catch (e) {
      toast({ text: explainError(e), error: true });
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <button type="button" className="fab" onClick={() => setOpen(true)} aria-label="Jot something down">
        + Jot{text.trim() && !open ? ' •' : ''}
      </button>
      {open && (
        <div className="jot-sheet" role="dialog" aria-modal="true" aria-label="Jot">
          <div className="jot-top">
            <span className="kicker">
              Jot · {formatDay(dateKey(now))} · {pad(now.getHours())}:{pad(now.getMinutes())}
            </span>
            <button type="button" className="iconbtn" aria-label="Close and keep this text" onClick={() => setOpen(false)}>
              ×
            </button>
          </div>
          <textarea
            id="jot-text"
            className="jot-text"
            autoFocus
            placeholder="Anything on your mind. No prompts, no rules."
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="jot-foot">
            <span className="tiny muted">{text.trim() ? 'Kept on this device until you save' : ''}</span>
            <button type="button" className="btn primary" disabled={saving || !text.trim()} onClick={save}>
              {saving ? 'Saving…' : 'Save jot'}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
