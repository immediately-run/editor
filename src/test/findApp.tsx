// The whole app with its Find bar, over the fake host and with fake timers.
import { act, fireEvent, render, screen } from '@testing-library/react';
import { EditorView } from '@codemirror/view';
import { vi } from 'vitest';
import App from '../App';
import { host } from './fakeHost';

export const wait = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

export async function open() {
  const r = render(<App />);
  await wait();
  const view = EditorView.findFromDOM(r.container)!;
  return { ...r, view, text: () => view.state.doc.toString(), rerender: () => r.rerender(<App />) };
}
export type Editor = Awaited<ReturnType<typeof open>>;

/** Somebody else, perhaps an agent, writes the file. The editor sees it after a moment. */
export function changeOutside(path: string, text: string): void {
  host.files.set(`/wt${path}`, text);
  act(() => host.fsListeners.forEach((listener) => listener({ paths: [path], epoch: 1 })));
}

export const field = (name: 'Find' | 'With' = 'Find') => screen.getByRole<HTMLInputElement>('textbox', { name });
export const bar = () => screen.queryByRole('search', { name: 'Find in file' });
export const button = (name: string) => screen.getByRole('button', { name });
export const press = (name: string) => fireEvent.click(button(name));
export const count = () => document.querySelector('.ed-find-count')?.textContent;
export const said = () => screen.getByRole('status').textContent?.trim();
export const type = async (value: string, into: 'Find' | 'With' = 'Find') => {
  fireEvent.change(field(into), { target: { value } });
  await wait();
};
export const key = (target: Element, name: string, more: object = {}) =>
  fireEvent.keyDown(target, { key: name, keyCode: { Enter: 13, Escape: 27, Tab: 9, f: 70, h: 72 }[name], ...more });
/** Whether the browser still gets the key. */
export const ctrlF = (target: Element) => key(target, 'f', { ctrlKey: true });
export const selected = ({ view }: Editor) => {
  const { from, to } = view.state.selection.main;
  return view.state.sliceDoc(from, to);
};
