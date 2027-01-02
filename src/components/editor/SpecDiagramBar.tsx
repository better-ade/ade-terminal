import { useState } from "react";
import { writeSpecPrompt } from "../../lib/specPrompt";
import { useTabStore } from "../../stores/tabStore";
import { toolbarButton, toolbarStyle } from "../viewer/shared";

/** "Spec this diagram": turn the editor's text, unsaved edits included, into a draft spec prompt and open it. */
export default function SpecDiagramBar({ filePath, content }: { filePath: string; content: string }) {
  // An error belongs to the text it was about: after an edit it no longer shows, however late it arrives.
  const [error, setError] = useState<{ content: string; message: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const spec = async () => {
    setBusy(true);
    setError(null);
    try {
      const { convert } = await import("ade-diagram");
      const result = convert(content);
      if (result.error) {
        const { line, message } = result.error;
        setError({ content, message: line ? `Line ${line}: ${message}` : message });
        return;
      }
      useTabStore.getState().addEditorTab(await writeSpecPrompt(filePath, result.prompt));
    } catch (err) {
      setError({ content, message: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={toolbarStyle}>
      <button
        style={toolbarButton}
        onClick={spec}
        disabled={busy}
        title="Write a draft spec prompt from this diagram, next to it"
      >
        Spec this diagram
      </button>
      {error?.content === content && <span role="alert" style={{ fontSize: "11px", color: "#f87171" }}>{error.message}</span>}
    </div>
  );
}
