import { describe, expect, it } from 'vitest';
import { enteredName, folderOf, nameProblem, siblingPath, stemLength, suggestCopyName } from './copyName';

describe('suggestCopyName', () => {
  it.each([
    ['en.json', 'en copy.json'],
    ['README', 'README copy'],
    ['.env', '.env copy'],
    ['.env.local', '.env copy.local'],
    ['..dots', '..dots copy'],
    ['archive.tar.gz', 'archive.tar copy.gz'],
    ['日本語.md', '日本語 copy.md'],
    ['e\u0301te\u0301.txt', 'e\u0301te\u0301 copy.txt'],
    ['👩‍💻.txt', '👩‍💻 copy.txt'],
    ['ملف.json', 'ملف copy.json'],
    ['copy.json', 'copy copy.json'],
  ])('%s → %s', (name, copy) => {
    expect(suggestCopyName(name, [name])).toBe(copy);
  });

  it('counts on from the first number that is free', () => {
    expect(suggestCopyName('en.json', ['en.json', 'en copy.json'])).toBe('en copy 2.json');
    expect(suggestCopyName('en.json', ['en copy.json', 'en copy 2.json', 'en copy 4.json'])).toBe('en copy 3.json');
  });

  it('continues the count of a copy instead of copying the word', () => {
    expect(suggestCopyName('en copy.json', [])).toBe('en copy 2.json');
    expect(suggestCopyName('en copy 9.json', ['en copy 10.json'])).toBe('en copy 11.json');
    expect(suggestCopyName('en copy 0.json', [])).toBe('en copy 0 copy.json');
  });
});

it.each([
  ['en.json', 'en'],
  ['.env', '.env'],
  ['README', 'README'],
  ['a.b.c', 'a.b'],
  ['', ''],
])('the stem of %j is %j', (name, stem) => {
  expect(name.slice(0, stemLength(name))).toBe(stem);
});

describe('nameProblem', () => {
  it.each(['fr.json', '.env', 'README', 'a.b.c', 'naïve ملف 日本.md', '...', 'a b%20#?.txt', '.gitignore'])(
    'has nothing against %s',
    (name) => {
      expect(nameProblem(name)).toBeNull();
    },
  );

  it.each([
    ['', /Enter a name/],
    ['a/b', /only a name/],
    ['../fr.json', /only a name/],
    ['/etc', /only a name/],
    ['a\\b', /only a name/],
    ['.', /reserved/],
    ['..', /reserved/],
    ['.GIT', /reserved/],
    ['a\0b', /character/],
    ['a\nb', /character/],
  ])('refuses %j', (name, words) => {
    expect(nameProblem(name)).toMatch(words);
  });

  it('refuses a name of nothing but spaces, as entered', () => {
    expect(nameProblem(enteredName('  \u3000 '))).toMatch(/Enter a name/);
    expect(enteredName(' fr.json ')).toBe('fr.json');
  });
});

it('places the copy next to its source', () => {
  expect(siblingPath('/locales/en.json', 'fr.json')).toBe('locales/fr.json');
  expect(siblingPath('en.json', 'fr.json')).toBe('fr.json');
  expect(folderOf('/a/b/c.txt')).toBe('a/b');
  expect(folderOf('/c.txt')).toBe('');
});
