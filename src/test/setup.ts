// Vitest setup: jest-dom matchers (toBeInTheDocument, toHaveAttribute, …) and a
// per-test DOM cleanup.
import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';

afterEach(() => {
  cleanup();
});

// jsdom lays nothing out. CodeMirror asks for these when it measures the text.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
// So nothing ever changes size either.
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

// jsdom has no URL.createObjectURL; the R3-804 image overlay builds one per
// shown image. A counter-backed stub keeps the URLs distinct so tests can
// assert a re-read swapped the src.
let objectUrlSeq = 0;
URL.createObjectURL = () => `blob:mock-${++objectUrlSeq}`;
URL.revokeObjectURL = () => {};

// jsdom has no modal dialogs. These two do what the duplicate dialog relies on: `open`, and
// a `close` event after the call. The focus trap, Escape and the returned focus are the
// browser's own.
HTMLDialogElement.prototype.showModal = function () {
  this.open = true;
};
HTMLDialogElement.prototype.close = function () {
  if (!this.open) return;
  this.open = false;
  queueMicrotask(() => this.dispatchEvent(new Event('close')));
};
