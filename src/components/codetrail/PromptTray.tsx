import { useState } from "react";
import { formatPrompt, sendPromptToScratchpad, sendPromptToTerminal, type LineComment, type SendResult } from "../../lib/linePrompt";

const NOTES: Record<Exclude<SendResult, "sent">, string> = {
  "no-terminal": "No terminal in this tab to type into.",
  "no-paste": "This terminal can't take a multi-line prompt without running it; send to the scratchpad instead.",
};

/**
 * Story CT10: the pending comments as one prompt, and where to send it. The
 * terminal gets it typed, never submitted; a send empties the tray.
 */
export default function PromptTray({
  comments,
  withRepo,
  onClear,
}: {
  comments: LineComment[];
  /** The trail lists more than one repository: each block names its own. */
  withRepo: boolean;
  onClear: () => void;
}) {
  const [note, setNote] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  if (comments.length === 0) return null;
  const prompt = formatPrompt(comments, withRepo);

  const toTerminal = async () => {
    setSending(true);
    setNote(null);
    try {
      const result = await sendPromptToTerminal(prompt);
      if (result === "sent") onClear();
      else setNote(NOTES[result]);
    } catch (err) {
      setNote(String(err));
    } finally {
      setSending(false);
    }
  };
  const toScratchpad = () => {
    sendPromptToScratchpad(prompt);
    setNote(null);
    onClear();
  };
  const clear = () => {
    setNote(null);
    onClear();
  };

  return (
    <section className="ct-prompt" aria-label="Prompt">
      <div className="ct-prompt__head">
        <span className="ct-prompt__title">Prompt</span>
        <span className="ct-prompt__count">{comments.length === 1 ? "1 comment" : `${comments.length} comments`}</span>
        <button type="button" disabled={sending} onClick={() => void toTerminal()}
          title="Type it into this tab's terminal, without pressing Enter">Send to terminal</button>
        <button type="button" onClick={toScratchpad}>Send to scratchpad</button>
        <button type="button" onClick={clear}>Clear</button>
      </div>
      {note && <div className="ct-prompt__note" role="status">{note}</div>}
      <pre className="ct-prompt__text">{prompt}</pre>
    </section>
  );
}
