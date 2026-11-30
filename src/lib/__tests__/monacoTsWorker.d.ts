// Monaco ships no types for its TypeScript worker's module; the tests use
// its TypeScriptWorker class directly (story CV2).
declare module "monaco-editor/esm/vs/language/typescript/tsWorker.js" {
  export class TypeScriptWorker {
    constructor(ctx: { getMirrorModels(): unknown[] }, createData: Record<string, unknown>);
  }
}
