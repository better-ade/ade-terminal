import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, cleanup } from "@testing-library/react";

/**
 * Story DH1: `CodeView` takes an optional `language`, which the editor gets
 * in place of `detectLanguage`'s answer. Each describe is one acceptance
 * criterion, named as the story names it.
 */

vi.mock("@monaco-editor/react", () => import("../../editor/__tests__/monacoStub"));
// Its `?worker` imports don't load under vitest.
vi.mock("../../editor/monacoSetup", () => ({}));

import { stub } from "../../editor/__tests__/monacoStub";
import CodeView from "../CodeView";
import { detectLanguage } from "../../editor/MonacoWrapper";

const head = (text: string) => ({ text, size: text.length, truncated: false, binary: false, lossy: false });
const lastRender = () => stub.renders[stub.renders.length - 1];

beforeEach(() => {
  cleanup();
  stub.reset();
});

describe("dh1_codeview_language", () => {
  it("dh1_codeview_language: a given language is the editor's, whatever the path says", () => {
    render(<CodeView path="/r/.task-abc1234/src/a.ts.diff" head={head("+const a = 1;")} focusOnMount={false} language="typescript" />);
    expect(lastRender().language).toBe("typescript");
  });

  it("dh1_codeview_language: without one, the editor gets detectLanguage(path) as before", () => {
    render(<CodeView path="/r/src/a.ts" head={head("const a = 1;")} focusOnMount={false} />);
    expect(lastRender().language).toBe("typescript");
    expect(lastRender().language).toBe(detectLanguage("/r/src/a.ts"));
    cleanup();
    // The text is still read when nothing is given (story CT16's `#!` line).
    render(<CodeView path="/r/bin/tool" head={head("#!/usr/bin/env python3\nprint(1)")} focusOnMount={false} />);
    expect(lastRender().language).toBe("python");
    cleanup();
    render(<CodeView path="/r/src/a.ts.diff" head={head("+const a = 1;")} focusOnMount={false} />);
    expect(lastRender().language).toBe("plaintext");
  });
});

describe("dh1_no_error_marks", () => {
  it("dh1_no_error_marks: a given language changes only the language; the options stay the read-only ones, validation marks off", () => {
    render(<CodeView path="/r/src/a.ts" head={head("x")} focusOnMount={false} />);
    const plain = lastRender();
    cleanup();
    render(<CodeView path="/r/.pr-7/src/a.ts.diff" head={head("x")} focusOnMount={false} language="typescript" />);
    const given = lastRender();
    expect((given.options as Record<string, unknown>).renderValidationDecorations).toBe("off");
    const { ariaLabel: _a, ...givenRest } = given.options as Record<string, unknown>;
    const { ariaLabel: _b, ...plainRest } = plain.options as Record<string, unknown>;
    expect(givenRest).toEqual(plainRest);
  });
});

describe("dh1_diff_text_not_read", () => {
  it("dh1_diff_text_not_read: with a language given, a `#!` first line is not read", () => {
    render(<CodeView path="/r/.task-abc1234/notes.diff" head={head("#!/usr/bin/env python3\n+hello")} focusOnMount={false} language="plaintext" />);
    expect(lastRender().language).toBe("plaintext");
  });
});
