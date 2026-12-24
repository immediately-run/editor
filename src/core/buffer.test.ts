import { describe, it, expect } from 'vitest';
import {
  openBuffer,
  isDirty,
  canSave,
  applyEdit,
  applyExternalChange,
  applyOwnWriteEcho,
  applyExternalDelete,
  resolveKeepMine,
  resolveTakeTheirs,
  markSaved,
  serialize,
  applyUnreadableChange,
} from './buffer';

describe('buffer state machine', () => {
  it('opens clean and not dirty', () => {
    const b = openBuffer('/src/a.ts', 'hello');
    expect(isDirty(b)).toBe(false);
    expect(canSave(b)).toBe(false);
    expect(b.conflict).toBeNull();
    expect(b.vanished).toBe(false);
  });

  it('becomes dirty and savable on edit', () => {
    const b = applyEdit(openBuffer('/a', 'x'), 'xy');
    expect(isDirty(b)).toBe(true);
    expect(canSave(b)).toBe(true);
  });

  it('editing back to baseline is clean again', () => {
    let b = openBuffer('/a', 'x');
    b = applyEdit(b, 'xy');
    b = applyEdit(b, 'x');
    expect(isDirty(b)).toBe(false);
  });

  describe('external change (§6 conflict)', () => {
    it('clean buffer adopts an external change silently', () => {
      const b = applyExternalChange(openBuffer('/a', 'x'), 'y');
      expect(b.buffer).toBe('y');
      expect(b.baseline).toBe('y');
      expect(b.conflict).toBeNull();
      expect(isDirty(b)).toBe(false);
    });

    it('dirty buffer does NOT change and raises a blocking conflict', () => {
      let b = applyEdit(openBuffer('/a', 'base'), 'mine');
      b = applyExternalChange(b, 'theirs');
      // user keystrokes untouched:
      expect(b.buffer).toBe('mine');
      // blocking conflict raised, save refused:
      expect(b.conflict).toEqual({ theirs: 'theirs' });
      expect(canSave(b)).toBe(false);
    });

    it('dirty buffer where external bytes equal mine just re-baselines (no conflict)', () => {
      let b = applyEdit(openBuffer('/a', 'base'), 'same');
      b = applyExternalChange(b, 'same');
      expect(b.conflict).toBeNull();
      expect(isDirty(b)).toBe(false);
    });

    it('a second external change while already conflicting keeps the buffer untouched', () => {
      let b = applyEdit(openBuffer('/a', 'base'), 'mine');
      b = applyExternalChange(b, 'theirs1');
      b = applyExternalChange(b, 'theirs2');
      expect(b.buffer).toBe('mine');
      expect(b.conflict).toEqual({ theirs: 'theirs2' });
    });
  });

  describe('conflict resolution', () => {
    it('keep-mine lifts the block and a save overwrites theirs', () => {
      let b = applyEdit(openBuffer('/a', 'base'), 'mine');
      b = applyExternalChange(b, 'theirs');
      b = resolveKeepMine(b);
      expect(b.conflict).toBeNull();
      expect(b.buffer).toBe('mine');
      expect(b.baseline).toBe('theirs'); // baseline = disk, so still dirty
      expect(isDirty(b)).toBe(true);
      expect(canSave(b)).toBe(true);
    });

    it('take-theirs replaces the buffer and goes clean', () => {
      let b = applyEdit(openBuffer('/a', 'base'), 'mine');
      b = applyExternalChange(b, 'theirs');
      b = resolveTakeTheirs(b);
      expect(b.conflict).toBeNull();
      expect(b.buffer).toBe('theirs');
      expect(isDirty(b)).toBe(false);
      expect(canSave(b)).toBe(false);
    });

    it('resolving with no conflict is a no-op', () => {
      const b = applyEdit(openBuffer('/a', 'x'), 'xy');
      expect(resolveKeepMine(b)).toEqual(b);
      expect(resolveTakeTheirs(b)).toEqual(b);
    });
  });

  describe('vanished (§12.4)', () => {
    it('an external delete marks vanished and blocks save (no resurrection)', () => {
      let b = applyEdit(openBuffer('/a', 'base'), 'mine');
      b = applyExternalDelete(b);
      expect(b.vanished).toBe(true);
      expect(canSave(b)).toBe(false);
      // buffer preserved so the user can copy it out:
      expect(b.buffer).toBe('mine');
    });

    it('re-creating a vanished file adopts the new content', () => {
      let b = applyExternalDelete(openBuffer('/a', 'base'));
      b = applyExternalChange(b, 'recreated');
      expect(b.vanished).toBe(false);
      expect(b.buffer).toBe('recreated');
    });
  });


  describe('own-write echo (origin exclusion)', () => {
    it('re-baselines onto our own bytes while the user keeps typing — no conflict', () => {
      // The regression: the user types 'x', the debounced write of "basex" goes out,
      // and 'y' lands before the echo comes back. `applyExternalChange` would see
      // theirs("basex") !== buffer("basexy") and raise a BLOCKING conflict against
      // a writer that does not exist.
      let b = applyEdit(openBuffer('/a', 'base'), 'basex');
      b = applyEdit(b, 'basexy');
      b = applyOwnWriteEcho(b, 'basex');

      expect(b.conflict).toBeNull();
      expect(b.buffer).toBe('basexy'); // keystrokes untouched
      expect(b.baseline).toBe('basex'); // …and still dirty against what is on disk
      expect(isDirty(b)).toBe(true);
      expect(canSave(b)).toBe(true);
    });

    it('the settled case is clean', () => {
      let b = applyEdit(openBuffer('/a', 'base'), 'mine');
      b = applyOwnWriteEcho(b, 'mine');
      expect(isDirty(b)).toBe(false);
      expect(b.conflict).toBeNull();
    });

    it('never resurrects a vanished file', () => {
      const gone = applyExternalDelete(applyEdit(openBuffer('/a', 'base'), 'mine'));
      expect(applyOwnWriteEcho(gone, 'mine')).toEqual(gone);
    });

    it('never clears a conflict the user still owes an answer to', () => {
      let b = applyEdit(openBuffer('/a', 'base'), 'mine');
      b = applyExternalChange(b, 'theirs');
      expect(b.conflict).toEqual({ theirs: 'theirs' });
      expect(applyOwnWriteEcho(b, 'mine')).toEqual(b);
    });
  });

  it('markSaved re-baselines to the buffer (clean)', () => {
    let b = applyEdit(openBuffer('/a', 'base'), 'mine');
    b = markSaved(b);
    expect(b.baseline).toBe('mine');
    expect(isDirty(b)).toBe(false);
  });

  describe('a file with its own format', () => {
    const crlf = openBuffer('/a', '\uFEFFone\r\ntwo\r\n');

    it('opens clean and is written back in that format', () => {
      expect(crlf.buffer).toBe('one\ntwo\n');
      expect(isDirty(crlf)).toBe(false);
      const b = applyEdit(crlf, 'one\ntwo\nthree\n');
      expect(serialize(b)).toBe('\uFEFFone\r\ntwo\r\nthree\r\n');
      expect(markSaved(b).baseline).toBe(serialize(b));
      expect(isDirty(markSaved(b))).toBe(false);
    });

    it('keep-mine keeps my format through a second conflict, until it is saved', () => {
      let b = applyEdit(crlf, 'mine\n');
      b = resolveKeepMine(applyExternalChange(b, 'theirs\n'));
      b = resolveKeepMine(applyExternalChange(b, 'theirs again\n'));
      expect(serialize(b)).toBe('\uFEFFmine\r\n');
      expect(serialize(markSaved(b))).toBe('\uFEFFmine\r\n');
    });

    it('external text equal to mine is taken with its format', () => {
      const b = applyExternalChange(applyEdit(crlf, 'same\n'), 'same\n');
      expect(b.conflict).toBeNull();
      expect(serialize(b)).toBe('same\n');
    });
  });

  it('an external change that is not text blocks, and keep-mine still leaves something to save', () => {
    const b = applyUnreadableChange(applyEdit(openBuffer('/a', 'base'), 'mine'), 'not UTF-8');
    expect(b.buffer).toBe('mine');
    expect(b.conflict?.unreadable).toBe('not UTF-8');
    expect(canSave(b)).toBe(false);
    expect(canSave(resolveKeepMine(b))).toBe(true);
    expect(serialize(resolveKeepMine(b))).toBe('mine');
  });
});
