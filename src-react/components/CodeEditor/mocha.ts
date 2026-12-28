import { defaultHighlightStyle, HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import { tags } from '@lezer/highlight';

const pink = 'var(--mantine-primary-color-filled)';
const selection = 'var(--mantine-color-dark-5)';
const lightSelection = 'color-mix(in srgb, var(--mantine-primary-color-filled) 16%, transparent)';

export const mocha = [
  EditorView.theme({
    '&': { color: 'var(--mantine-color-text)', backgroundColor: 'var(--mantine-color-dark-9)' },
    '.cm-gutters, .cm-panels': { color: 'var(--mantine-color-dimmed)', backgroundColor: 'var(--mantine-color-dark-8)' },
    '.cm-gutters, .cm-panels-top': { borderColor: 'var(--mantine-color-default-border)' },
    '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'var(--mantine-color-dark-7)' },
    '.cm-content': { caretColor: pink },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: pink },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': { backgroundColor: selection },
    '&.cm-focused .cm-matchingBracket': { color: pink, backgroundColor: selection },
    '.cm-searchMatch': { backgroundColor: selection },
    '.cm-searchMatch.cm-searchMatch-selected': { outline: `1px solid ${pink}` },
  }, { dark: true }),
  syntaxHighlighting(HighlightStyle.define([
    { tag: tags.propertyName, color: '#89b4fa' },
    { tag: tags.string, color: '#a6e3a1' },
    { tag: [tags.number, tags.bool, tags.null], color: '#fab387' },
    { tag: tags.punctuation, color: 'var(--mantine-color-dimmed)' },
  ])),
];

export const latte = [
  EditorView.theme({
    '&': { color: 'var(--mantine-color-text)', backgroundColor: 'var(--mantine-color-body)' },
    '.cm-gutters, .cm-panels': { color: 'var(--mantine-color-dimmed)', backgroundColor: 'var(--mantine-color-gray-0)' },
    '.cm-gutters, .cm-panels-top': { borderColor: 'var(--mantine-color-default-border)' },
    '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'color-mix(in srgb, var(--mantine-primary-color-filled) 6%, transparent)' },
    '.cm-content': { caretColor: pink },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: pink },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': { backgroundColor: lightSelection },
    '&.cm-focused .cm-matchingBracket': { color: pink, backgroundColor: lightSelection },
    '.cm-searchMatch': { backgroundColor: lightSelection },
    '.cm-searchMatch.cm-searchMatch-selected': { outline: `1px solid ${pink}` },
  }, { dark: false }),
  syntaxHighlighting(defaultHighlightStyle),
];
