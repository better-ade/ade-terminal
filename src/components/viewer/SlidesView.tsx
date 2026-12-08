import { useEffect, useState } from "react";
import { readSlides, TooLarge, type Slide } from "../../lib/ooxml";
import { Centered, Status } from "./shared";
import "./OfficeView.css";

type Read = { slides: Slide[]; total: number } | { error: "large" | "unreadable" };

/**
 * Story CT21: a .pptx as a reading view: each slide in the presentation's
 * order, its paragraphs' text, then its pictures. Not PowerPoint's look.
 * The text goes in as React text, never as HTML.
 */
export default function SlidesView({ data }: { data: string }) {
  const [read, setRead] = useState<Read | null>(null);

  useEffect(() => {
    let cancelled = false;
    readSlides(data).then(
      (r) => { if (!cancelled) setRead(r); },
      (e) => { if (!cancelled) setRead({ error: e instanceof TooLarge ? "large" : "unreadable" }); },
    );
    return () => { cancelled = true; };
  }, [data]);

  if (read === null) return <Centered>Loading…</Centered>;
  if ("error" in read) return <Status>{read.error === "large" ? "Too large to preview" : "Can't read this file"}</Status>;
  const { slides, total } = read;
  if (total === 0) return <Status>No slides</Status>;
  return (
    <div className="office-view">
      {total > slides.length && (
        <div className="office-view__note">
          <Status inline>Showing the first {slides.length.toLocaleString("en-US")} slides of {total.toLocaleString("en-US")}.</Status>
        </div>
      )}
      {slides.map((slide, i) => (
        <section key={i} className="office-slide" aria-label={`Slide ${i + 1}`}>
          <h2>Slide {i + 1}</h2>
          {slide.texts.map((text, j) => <p key={j}>{text}</p>)}
          {slide.pictures.map((pic, j) => (
            <img key={j} src={`data:${pic.mime};base64,${pic.data}`} alt={`Slide ${i + 1}, picture ${j + 1}`} />
          ))}
        </section>
      ))}
    </div>
  );
}
