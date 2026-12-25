import { ExternalLink } from 'lucide-react';
import { Fragment } from 'react';

export interface CitedSource {
  id: string;
  title: string;
  site: string;
  url?: string;
  quote?: string;
  date?: string;
}

export interface CitedSegment {
  text: string;
  cite?: string[];
  paragraph?: boolean;
}

export interface CitedAnswerProps {
  segments: CitedSegment[];
  sources: CitedSource[];
  pagesRead?: number;
  onOpenSource?: (source: CitedSource) => void;
}

export function CitedAnswer({ segments, sources, pagesRead, onOpenSource }: CitedAnswerProps) {
  const sourceIndex = new Map<string, number>();
  sources.forEach((s, idx) => sourceIndex.set(s.id, idx + 1));

  // Group segments into paragraphs when `paragraph: true` is set
  const paragraphs: CitedSegment[][] = [];
  for (const seg of segments) {
    if (paragraphs.length === 0 || seg.paragraph) {
      paragraphs.push([seg]);
    } else {
      paragraphs[paragraphs.length - 1]!.push(seg);
    }
  }

  return (
    <div className="intra-cited">
      <div className="intra-cited__prose">
        {paragraphs.map((group, pIdx) => (
          <p key={`p_${pIdx}`}>
            {group.map((seg, sIdx) => (
              <Fragment key={`s_${pIdx}_${sIdx}`}>
                <span>{seg.text}</span>
                {seg.cite?.map((srcId) => {
                  const src = sources.find((s) => s.id === srcId);
                  const num = sourceIndex.get(srcId);
                  if (!src || !num) return null;
                  return (
                    <button
                      key={`c_${srcId}`}
                      type="button"
                      className="intra-cited__mark"
                      title={src.quote || src.title}
                      onClick={() => onOpenSource?.(src)}
                    >
                      {num}
                    </button>
                  );
                })}
              </Fragment>
            ))}
          </p>
        ))}
      </div>

      {sources.length > 0 ? (
        <div className="intra-cited__sources">
          {pagesRead !== undefined ? (
            <div className="intra-cited__meta">{pagesRead} source(s) verified</div>
          ) : null}
          <div className="intra-cited__chips">
            {sources.map((src, idx) => (
              <button
                key={src.id}
                type="button"
                className="intra-cited__chip"
                onClick={() => onOpenSource?.(src)}
                title={src.quote || src.url || src.title}
              >
                <span className="intra-cited__chip-num">{idx + 1}</span>
                <span className="intra-cited__chip-site">{src.site}</span>
                {src.date ? <span className="intra-cited__chip-date">{src.date}</span> : null}
                <ExternalLink size={10.5} aria-hidden="true" />
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
