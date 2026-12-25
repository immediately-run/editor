// The two texts the plan measures search on (hq, plans/editor-text-editing §3). Built
// here, so their size and contents are the same everywhere.

const PARAGRAPH =
  'Marta Kovács rewrote the opening of [the guide](https://example.com/guide) on Tuesday. ' +
  'The café near the station was closed, so Marta Kovács worked from the library instead. ' +
  'She kept the title, cut two examples and added one about émigré poets.\n\n';

/** A Markdown post of about 100 KiB: one paragraph with a name and a link, repeated. */
export function markdownPost(bytes = 100 * 1024): string {
  return grow('# Field notes\n\n', () => PARAGRAPH, '', bytes);
}

const VALUES = ['Save', 'Enregistrer l’élément {name}', 'Über {count} Einträge', 'Déjà enregistré', 'Close'];

/** A JSON locale file of about 1 MiB: unique keys, values with a common letter, accented
 *  words and placeholders. */
export function localeFile(bytes = 1024 * 1024): string {
  const entry = (i: number) =>
    `  "screen.section${Math.floor(i / 50)}.label${i}": "${VALUES[i % VALUES.length]}",\n`;
  return grow('{\n', entry, '  "end": "e"\n}\n', bytes);
}

function grow(head: string, part: (i: number) => string, tail: string, bytes: number): string {
  const encoder = new TextEncoder();
  const parts = [head];
  let size = head.length + tail.length;
  for (let i = 0; size < bytes; i++) {
    const next = part(i);
    parts.push(next);
    size += encoder.encode(next).length;
  }
  return parts.join('') + tail;
}
