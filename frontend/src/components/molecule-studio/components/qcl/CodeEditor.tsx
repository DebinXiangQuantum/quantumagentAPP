import { useEffect, useRef } from 'react';
import { basicSetup, EditorView } from 'codemirror';
import { python } from '@codemirror/lang-python';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { placeholder as placeholderExt } from '@codemirror/view';
import { tags } from '@lezer/highlight';

/** 编辑器配色全部取自设计 token，随主题切换自动生效。 */
const editorTheme = EditorView.theme({
  '&': {
    height: '100%',
    backgroundColor: 'var(--bg-inset)',
    color: 'var(--text-primary)',
    fontSize: 'var(--fs-body)',
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--font-data)', lineHeight: 'var(--lh-data)' },
  '.cm-content': { caretColor: 'var(--accent-cyan)' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--accent-cyan)' },
  '.cm-gutters': {
    backgroundColor: 'var(--bg-inset)',
    color: 'var(--text-faint)',
    borderRight: '1px solid var(--border-default)',
  },
  '.cm-activeLine': { backgroundColor: 'var(--accent-soft)' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--accent-soft)', color: 'var(--text-secondary)' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground': {
    backgroundColor: 'var(--info-soft)',
  },
  '.cm-placeholder': { color: 'var(--text-secondary)' },
  '.cm-matchingBracket': { backgroundColor: 'var(--accent-soft)', outline: '1px solid var(--border-strong)' },
});

const highlight = HighlightStyle.define([
  { tag: tags.keyword, color: 'var(--accent-violet)' },
  { tag: [tags.string, tags.special(tags.string)], color: 'var(--success)' },
  { tag: tags.number, color: 'var(--warning)' },
  { tag: tags.comment, color: 'var(--text-secondary)', fontStyle: 'italic' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: 'var(--accent-cyan)' },
  { tag: [tags.meta, tags.annotation], color: 'var(--info)' },
  { tag: [tags.operator, tags.punctuation], color: 'var(--text-secondary)' },
]);

interface Props {
  value: string;
  onChange: (value: string) => void;
  label: string;
  placeholder: string;
}

/** 基于 CodeMirror 6 的代码编辑器（Python 语法高亮、行号）。 */
export function CodeEditor({ value, onChange, label, placeholder }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    const view = new EditorView({
      parent: hostRef.current!,
      state: EditorState.create({
        doc: value,
        extensions: [
          basicSetup,
          python(),
          editorTheme,
          syntaxHighlighting(highlight),
          placeholderExt(placeholder),
          EditorView.contentAttributes.of({ 'aria-label': label }),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) onChangeRef.current(u.state.doc.toString());
          }),
        ],
      }),
    });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // 编辑器只创建一次；value / label / placeholder 的初始值在创建时读取，
    // 之后的外部值变化由下面的 effect 同步
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (view && view.state.doc.toString() !== value) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } });
    }
  }, [value]);

  return <div ref={hostRef} className="code-editor" />;
}
