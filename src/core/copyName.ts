// Names for a copy of a file (EDITOR_TEXT_EDITING_SPEC §5). The host decides whether a name
// can be used. This only suggests one and stops what can never be a filename.

/** Where the last suffix starts. `.env` and `README` have none, so this is their end. */
export function stemLength(name: string): number {
  const dot = name.lastIndexOf('.');
  return /^\.*$/.test(name.slice(0, Math.max(dot, 0))) ? name.length : dot;
}

/** `en.json` → `en copy.json` → `en copy 2.json` → …, the first one not in `taken`. */
export function suggestCopyName(name: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const suffix = name.slice(stemLength(name));
  const stem = name.slice(0, stemLength(name));
  const numbered = / copy(?: ([1-9]\d{0,8}))?$/.exec(stem);
  const first = numbered ? stem.slice(0, numbered.index) : stem;
  for (let n = numbered ? Number(numbered[1] ?? 1) + 1 : 1; ; n++) {
    const candidate = `${first} copy${n === 1 ? '' : ` ${n}`}${suffix}`;
    if (!used.has(candidate)) return candidate;
  }
}

/** The name a field's text stands for. Phone keyboards add a space after a word. */
export const enteredName = (text: string): string => text.trim();

/** What is wrong with `name` as one filename, in words for the user, or null. */
export function nameProblem(name: string): string | null {
  if (name === '') return 'Enter a name for the copy.';
  if (/[/\\]/.test(name)) return 'Enter only a name. It can’t contain / or \\.';
  if (name === '.' || name === '..' || name.toLowerCase() === '.git') return `“${name}” is reserved. Choose another name.`;
  if (/\p{Cc}/u.test(name)) return 'The name contains a character that can’t be used.';
  return null;
}

/** The folder of a tree path without the leading slash, or '' for the top folder. */
export function folderOf(path: string): string {
  return path.split('/').filter(Boolean).slice(0, -1).join('/');
}

/** The path the copy of `source` gets when it is called `name`. */
export function siblingPath(source: string, name: string): string {
  const folder = folderOf(source);
  return folder ? `${folder}/${name}` : name;
}
