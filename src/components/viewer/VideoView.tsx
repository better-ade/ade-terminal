import { useEffect, useState } from "react";
import { videoMime } from "../../lib/viewerKind";
import { base64ToBytes, Status } from "./shared";

/**
 * Plays a video from base64 file bytes through a blob: URL (the CSP allows
 * media-src blob:). It starts muted and never autoplays. The URL is revoked
 * when the file changes or the view closes.
 */
export default function VideoView({ path, data }: { path: string; data: string }) {
  const [shown, setShown] = useState<{ url: string; failed: boolean } | null>(null);

  useEffect(() => {
    const url = URL.createObjectURL(new Blob([base64ToBytes(data).buffer as ArrayBuffer], { type: videoMime(path) }));
    setShown({ url, failed: false });
    return () => URL.revokeObjectURL(url);
  }, [path, data]);

  if (!shown) return null;
  if (shown.failed) return <Status>This video format can't be played here</Status>;
  return (
    <div style={{
      height: "100%", display: "flex", alignItems: "center", justifyContent: "center",
      padding: "16px", backgroundColor: "var(--bg-primary)",
    }}>
      <video
        key={shown.url}
        src={shown.url}
        controls
        muted
        preload="metadata"
        aria-label={path.split("/").pop() ?? "video"}
        onError={() => setShown((s) => (s && s.url === shown.url ? { ...s, failed: true } : s))}
        style={{ maxWidth: "100%", maxHeight: "100%" }}
      />
    </div>
  );
}
