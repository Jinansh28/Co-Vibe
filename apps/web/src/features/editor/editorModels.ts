import * as monaco from 'monaco-editor';
export function getEditorModel(path: string) {
  return monaco.editor.getModel(monaco.Uri.parse(path));
}
