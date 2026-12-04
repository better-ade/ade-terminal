import type { PrError } from "../../lib/pullRequests";

/** gh missing or signed out: the message and the command that fixes it (also shown in the dialog). */
export default function GhNote({ error }: { error: PrError }) {
  return (
    <p className="ct-panel__note pr-list__gh" role="status">
      {error.message}.{" "}
      {error.kind === "missing" ? (
        <>Install it with <code>brew install gh</code>, then run <code>gh auth login</code>.</>
      ) : (
        <>Run <code>gh auth login</code> in a terminal.</>
      )}
    </p>
  );
}
