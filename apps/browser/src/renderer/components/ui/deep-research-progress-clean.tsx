"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

/*
 * Deep Research Progress – an agent researching a question, in a single self-contained file.
 *   · the agent on top, its pixel mark twinkling while it works, the time it has taken and Stop
 *   · sources and citations count up as it goes; a ring shows how many sections of the report are written
 *   · on the left the sources it found, each with its site's logo – the one it reads shimmers
 *   · on the right the report taking shape, section by section – the one it writes has a turning ring
 *   · a line runs straight across and down, with rounded corners, from the source it reads to the section it writes, a light running along it; when the source is
 *     read, its logo drops into the section's stack of citations
 *   · point at, focus or click a source and a card shows the passage it took and where it is cited
 *   · Dig deeper on a section asks the agent to spend more time on it
 * The styles are injected below, so no extra files are needed.
 */

export type ResearchSourceStatus = "queued" | "reading" | "read" | "skipped";
export type ResearchSectionStatus = "queued" | "writing" | "done";

export type ResearchSource = {
  id: string;
  /** The page's title – "Agentforce pricing" */
  title: string;
  /** Where it lives – "salesforce.com" */
  domain: string;
  /** The site's logo – a small node, drawn on a white tile; without one, the domain's first letter */
  logo?: ReactNode;
  /** Without a logo: the site's brand color – the letter sits white on a tile of it, like an app icon */
  color?: string;
  /** The logo is a whole app icon with its own background (Adobe's PDF, Stripe) – it fills the tile edge to edge */
  full?: boolean;
  status: ResearchSourceStatus;
  /** The passage it took – shown in the source's card */
  quote?: string;
  /** Words in the quote to mark – "$2 per conversation" */
  mark?: string;
  /** Ids of the sections it feeds – the line runs to the first one that is not written yet */
  sections?: string[];
};

export type ResearchSection = {
  id: string;
  title: string;
  status: ResearchSectionStatus;
  /** One line about what it says so far */
  summary?: string;
  /** Words written */
  words?: number;
  /** Ids of the sources it cites – their logos stack up beside it */
  cites?: string[];
  /** Asked to go deeper – a quiet tag beside its title */
  deeper?: boolean;
};

export type DeepResearchProgressProps = {
  /** What it was asked – not shown; it names the region for screen readers */
  question?: string;
  sources: ResearchSource[];
  sections: ResearchSection[];
  /** The agent – id draws its mark */
  agent?: { id: string; name: string; model?: string; logo?: ReactNode };
  /** Seconds since it started */
  elapsed?: number;
  /** running (default), done or stopped */
  status?: "running" | "done" | "stopped";
  /** Shows Stop while it runs */
  onStop?: () => void;
  /** Shows Dig deeper on every section that isn't done */
  onDeeper?: (sectionId: string) => void;
  /** Shows Open report when it is done */
  onOpen?: () => void;
  /** The source list is as tall as the report beside it – but never shows fewer rows than this. Default 4 */
  rows?: number;
  className?: string;
};

/* ---------- Marks and icons ---------- */

/* The agent's mark – Collaboration Stream's 3×3 pixel pattern, mirrored and drawn from its id; it twinkles while it works */
const WAVE = [0, 120, 240, 120, 240, 360, 240, 360, 480];
const pattern = (id: string) => {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  for (let k = 0; k < 64; k++) {
    const bits = (h >> (k % 26)) & 63;
    const cells = [0, 1, 2].flatMap((r) => {
      const a = (bits >> (r * 2)) & 1;
      const b = (bits >> (r * 2 + 1)) & 1;
      return [a, b, a];
    });
    if (cells.filter(Boolean).length >= 5) return cells;
    h = (h * 1103515245 + 12345) >>> 0;
  }
  return [1, 0, 1, 0, 1, 0, 1, 0, 1];
};
function Mark({ id, busy }: { id: string; busy?: boolean }) {
  return (
    <span className="ui-rshc__mark" data-busy={busy ? "" : undefined} aria-hidden="true">
      {pattern(id).map((on, i) => (
        <i key={i} data-on={on ? "" : undefined} style={{ animationDelay: `${WAVE[i]}ms` }} />
      ))}
    </span>
  );
}

/* Hugeicons Free (MIT, © Hugeicons, hugeicons.com) */
const Check = () => (
  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M5 13l4 4L19 7" />
  </svg>
);
const Stop = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <rect x="5" y="5" width="14" height="14" rx="3.5" />
  </svg>
);
const Deeper = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M17.5 17.5L22 22" />
    <path d="M20 11C20 6.02944 15.9706 2 11 2C6.02944 2 2 6.02944 2 11C2 15.9706 6.02944 20 11 20C15.9706 20 20 15.9706 20 11Z" />
    <path d="M11 7.5V14.5M7.5 11H14.5" />
  </svg>
);
const Doc = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3.5 10C3.5 6.22876 3.5 4.34315 4.7448 3.17157C5.98959 2 7.99306 2 12 2H12.7727C16.0339 2 17.6645 2 18.7969 2.79784C19.1214 3.02643 19.4094 3.29752 19.6523 3.60289C20.5 4.66867 20.5 6.20336 20.5 9.27273V11.8182C20.5 14.7814 20.5 16.2629 20.0311 17.4462C19.2772 19.3486 17.6829 20.8491 15.6616 21.5586C14.4044 22 12.8302 22 9.68182 22C7.88275 22 6.98322 22 6.26478 21.7478C5.10979 21.3424 4.19875 20.4849 3.76796 19.3979C3.5 18.7217 3.5 17.8751 3.5 16.1818V10Z" />
    <path d="M8 7H16M8 11.5H16M8 16H12" />
  </svg>
);

/* Sources, citations and words in the footer – Hugeicons Free (MIT, © Hugeicons, hugeicons.com) */
const StatIcon = ({ children }: { children: ReactNode }) => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="ui-rshc__stat-icon">
    {children}
  </svg>
);
const SourcesIcon = () => (
  <StatIcon>
    <circle cx="12" cy="12" r="10" />
    <path d="M8 12C8 18 12 22 12 22C12 22 16 18 16 12C16 6 12 2 12 2C12 2 8 6 8 12Z" />
    <path d="M21 15H3" />
    <path d="M21 9H3" />
  </StatIcon>
);
const CitationsIcon = () => (
  <StatIcon>
    <path d="M14 16C14 14.1144 14 13.1716 14.5858 12.5858C15.1716 12 16.1144 12 18 12C19.8856 12 20.8284 12 21.4142 12.5858C22 13.1716 22 14.1144 22 16C22 17.8856 22 18.8284 21.4142 19.4142C20.8284 20 19.8856 20 18 20C16.1144 20 15.1716 20 14.5858 19.4142C14 18.8284 14 17.8856 14 16Z" />
    <path d="M14 16V11.8626C14 8.19569 16.5157 5.08584 20 4" />
    <path d="M2 16C2 14.1144 2 13.1716 2.58579 12.5858C3.17157 12 4.11438 12 6 12C7.88562 12 8.82843 12 9.41421 12.5858C10 13.1716 10 14.1144 10 16C10 17.8856 10 18.8284 9.41421 19.4142C8.82843 20 7.88562 20 6 20C4.11438 20 3.17157 20 2.58579 19.4142C2 18.8284 2 17.8856 2 16Z" />
    <path d="M2 16V11.8626C2 8.19569 4.51571 5.08584 8 4" />
  </StatIcon>
);
const WordsIcon = () => (
  <StatIcon>
    <path d="M3 6H21" />
    <path d="M3 10H15" />
    <path d="M3 14H21" />
    <path d="M3 18H11" />
  </StatIcon>
);

/** A site's logo on a small white tile – or the domain's first letter */
function Tile({ src, small }: { src: Pick<ResearchSource, "logo" | "domain" | "color" | "full">; small?: boolean }) {
  const letter = Array.from(String(src.domain || "?").replace(/^www\./, "").trim())[0]?.toUpperCase() || "?";
  const tint = !src.logo && src.color ? src.color : undefined;
  return (
    <span className="ui-rshc__tile" data-small={small ? "" : undefined} data-tint={tint ? "" : undefined} data-full={src.logo && src.full ? "" : undefined} style={tint ? { background: tint } : undefined} aria-hidden="true">
      {src.logo ?? <span className="ui-rshc__letter">{letter}</span>}
    </span>
  );
}

/* ---------- Helpers ---------- */

const reduced = () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
const num = (n: unknown) => (typeof n === "number" && Number.isFinite(n) && n > 0 ? n : 0);
const fmt = (n: number) => Math.round(n).toLocaleString("en-US");
/** Big numbers short – 12.4K, 1B – so a count never pushes a title out */
const short = (n: number) => (n >= 10000 ? new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(n) : fmt(n));
const clock = (s: number) => {
  const t = Math.floor(num(s));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const ss = String(t % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
};

/** A number that rolls to its new value instead of jumping */
function useRoll(value: number) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    if (reduced()) {
      from.current = value;
      setShown(value);
      return;
    }
    const start = performance.now();
    const a = from.current;
    let raf = 0;
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / 520);
      const v = a + (value - a) * (1 - Math.pow(1 - p, 3));
      from.current = v;
      setShown(v);
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return shown;
}

/** Marks the words in a quote */
function Quote({ text, mark }: { text: string; mark?: string }) {
  const at = mark ? text.toLowerCase().indexOf(mark.toLowerCase()) : -1;
  if (!mark || at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark>{text.slice(at, at + mark.length)}</mark>
      {text.slice(at + mark.length)}
    </>
  );
}

/* ---------- The component ---------- */

type Wire = { d: string; from: [number, number]; to: [number, number] };
const MAX_CITES = 3;

export function DeepResearchProgress({
  question,
  sources: rawSources,
  sections: rawSections,
  agent = { id: "research", name: "Research agent" },
  elapsed,
  status = "running",
  onStop,
  onDeeper,
  onOpen,
  rows = 4,
  className,
}: DeepResearchProgressProps) {
  // Duplicate ids would mix up rows – the first one wins
  const uniq = <T extends { id: string }>(list: T[] | undefined) => {
    const seen = new Set<string>();
    return (Array.isArray(list) ? list : []).filter((x) => x && typeof x.id === "string" && !seen.has(x.id) && !!seen.add(x.id));
  };
  const sources = uniq(rawSources);
  const sections = uniq(rawSections);
  const byId = new Map(sources.map((s) => [s.id, s]));
  const running = status === "running";

  const reading = running ? sources.find((s) => s.status === "reading") : undefined;
  const writing = running ? sections.find((s) => s.status === "writing") : undefined;
  // The line runs from the source it reads to the first of its sections not written yet – else the one being written
  const target = reading
    ? (reading.sections ?? []).map((id) => sections.find((s) => s.id === id)).find((s) => s && s.status !== "done") ?? writing
    : undefined;

  const read = sources.filter((s) => s.status === "read").length;
  const cites = sections.reduce((n, s) => n + (s.cites ?? []).filter((id) => byId.has(id)).length, 0);
  const words = sections.reduce((n, s) => n + num(s.words), 0);
  const done = sections.filter((s) => s.status === "done").length;

  const readN = useRoll(read);
  const citesN = useRoll(cites);
  const wordsN = useRoll(words);

  // The source list – roving focus with the arrows, a card per source
  const listRef = useRef<HTMLUListElement>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const [kbd, setKbd] = useState<string | null>(null);
  const cardId = opened ?? kbd ?? hover;
  const card = cardId ? byId.get(cardId) : undefined;
  const popId = "ui-rshc-pop" + useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const tabId = focusId && byId.has(focusId) ? focusId : (reading?.id ?? sources[0]?.id);

  // Keep the source being read in view – unless a card is open
  useEffect(() => {
    if (!reading || cardId) return;
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>(`[data-id="${CSS.escape(reading.id)}"]`);
    if (!list || !row) return;
    const top = row.offsetTop - list.offsetTop;
    if (top < list.scrollTop || top + row.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTo({ top: Math.max(0, top - list.clientHeight / 2 + row.offsetHeight / 2), behavior: reduced() ? "auto" : "smooth" });
  }, [reading?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // More below: the list's foot fades out
  const [more, setMore] = useState(false);
  const checkMore = () => {
    const l = listRef.current;
    setMore(!!l && l.scrollHeight - l.scrollTop - l.clientHeight > 4);
  };
  useLayoutEffect(checkMore, [sources.length, rows]); // eslint-disable-line react-hooks/exhaustive-deps

  // A click outside or Esc closes an opened card
  useEffect(() => {
    if (!opened) return;
    const down = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (t?.closest?.(".ui-rshc__src, .ui-rshc__pop")) return;
      setOpened(null);
    };
    document.addEventListener("pointerdown", down);
    return () => document.removeEventListener("pointerdown", down);
  }, [opened]);

  const onKey = (e: KeyboardEvent<HTMLUListElement>) => {
    const ids = sources.map((s) => s.id);
    const i = ids.indexOf(tabId ?? "");
    let next: string | undefined;
    if (e.key === "ArrowDown") next = ids[Math.min(ids.length - 1, i + 1)];
    else if (e.key === "ArrowUp") next = ids[Math.max(0, i - 1)];
    else if (e.key === "Home") next = ids[0];
    else if (e.key === "End") next = ids[ids.length - 1];
    else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (tabId) setOpened((o) => (o === tabId ? null : tabId));
      return;
    } else if (e.key === "Escape") {
      if (opened || kbd) {
        e.stopPropagation();
        setOpened(null);
        setKbd(null);
      }
      return;
    } else return;
    e.preventDefault();
    if (!next) return;
    setFocusId(next);
    setOpened(null);
    setKbd(next);
    listRef.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(next)}"]`)?.focus();
  };

  // The line – from the source row being read to the section being written, measured from the layout
  const root = useRef<HTMLDivElement>(null);
  const [wire, setWire] = useState<Wire | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const place = () => {
      setSize({ w: el.offsetWidth, h: el.offsetHeight });
      checkMore();
      const stacked = getComputedStyle(el).getPropertyValue("--ui-rshc-stacked").trim() === "1";
      if (!reading || !target || stacked) return setWire(null);
      const box = el.getBoundingClientRect();
      const k = el.offsetWidth ? box.width / el.offsetWidth : 1;
      const list = listRef.current;
      const row = list?.querySelector<HTMLElement>(`[data-id="${CSS.escape(reading.id)}"]`);
      const sec = el.querySelector<HTMLElement>(`[data-sec="${CSS.escape(target.id)}"]`);
      if (!row || !sec || !list) return setWire(null);
      const r = row.getBoundingClientRect();
      const lb = list.getBoundingClientRect();
      const s = sec.getBoundingClientRect();
      // Out of the list's view: the line leaves from the list's edge
      const y1 = (Math.min(Math.max((r.top + r.bottom) / 2, lb.top + 10), lb.bottom - 10) - box.top) / k;
      const x1 = (lb.right - box.left) / k + 8;
      const x2 = (s.left - box.left) / k;
      const y2 = (s.top + 22 - box.top) / k;
      // Straight lines only – across, down or up in the middle, across again – with rounded corners like Agent Tree's
      const mx = Math.round((x1 + x2) / 2);
      const dy = y2 - y1;
      const rad = Math.min(8, Math.abs(dy) / 2, (x2 - x1) / 4);
      const d =
        Math.abs(dy) < 1
          ? `M${x1} ${y1}H${x2}`
          : `M${x1} ${y1}H${mx - rad}Q${mx} ${y1} ${mx} ${y1 + Math.sign(dy) * rad}V${y2 - Math.sign(dy) * rad}Q${mx} ${y2} ${mx + rad} ${y2}H${x2}`;
      setWire({ d, from: [x1, y1], to: [x2, y2] });
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(el);
    const list = listRef.current;
    list?.addEventListener("scroll", place, { passive: true });
    // The list scrolls smoothly to the source – follow it for a moment
    let raf = 0;
    const until = performance.now() + 600;
    const follow = () => {
      place();
      if (performance.now() < until) raf = requestAnimationFrame(follow);
    };
    raf = requestAnimationFrame(follow);
    return () => {
      ro.disconnect();
      list?.removeEventListener("scroll", place);
      cancelAnimationFrame(raf);
    };
  }, [reading?.id, target?.id, sources.length, sections.length]);

  // Card position – under its row, inside the sources column
  const colRef = useRef<HTMLDivElement>(null);
  const [cardTop, setCardTop] = useState(0);
  useLayoutEffect(() => {
    if (!card) return;
    const col = colRef.current;
    const row = listRef.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(card.id)}"]`);
    if (!col || !row) return;
    const c = col.getBoundingClientRect();
    const r = row.getBoundingClientRect();
    const k = col.offsetWidth ? c.width / col.offsetWidth : 1;
    setCardTop((r.bottom - c.top) / k + 6);
  }, [card?.id]);

  const live =
    status === "done"
      ? `Report ready – ${sections.length} sections, ${fmt(words)} words, ${read} sources`
      : status === "stopped"
        ? "Research stopped"
        : reading
          ? `Reading ${reading.title}`
          : writing
            ? `Writing ${writing.title}`
            : "Searching";

  const ring = sections.length ? done / sections.length : 0;

  return (
    <section className={["ui-rshc", className].filter(Boolean).join(" ")} aria-label={question ? `Deep research: ${question}` : "Deep research"} data-status={status}>
      <style href="ui-deep-research-progress-clean" precedence="default">
        {css}
      </style>

      {/* Who works on what */}
      <header className="ui-rshc__head">
        <span className="ui-rshc__agent">
          <Mark id={agent.id} busy={running} />
          <span className="ui-rshc__agent-name" dir="auto">
            {agent.name || "Research agent"}
          </span>
          {agent.model ? (
            <span className="ui-rshc__model">
              {agent.logo ? <span className="ui-rshc__model-logo">{agent.logo}</span> : null}
              <span dir="auto">{agent.model}</span>
            </span>
          ) : null}
        </span>
        <span className="ui-rshc__state" data-status={status}>
          {status === "done" ? "Ready" : status === "stopped" ? "Stopped" : clock(elapsed ?? 0)}
        </span>
        {running && onStop ? (
          <button type="button" className="ui-rshc__btn" onClick={onStop}>
            <Stop />
            Stop
          </button>
        ) : null}
      </header>


      <div ref={root} className="ui-rshc__body">
        <svg className="ui-rshc__wires" width={size.w} height={size.h} viewBox={`0 0 ${size.w || 1} ${size.h || 1}`} aria-hidden="true">
          {wire ? (
            <>
              <path d={wire.d} className="ui-rshc__wire" />
              <Light key={`${reading?.id}-${target?.id}`} d={wire.d} />
              {[wire.from, wire.to].map((p, i) => (
                <circle key={i} cx={p[0]} cy={p[1]} r={3.25} className="ui-rshc__port" />
              ))}
            </>
          ) : null}
        </svg>

        {/* What it found */}
        <div ref={colRef} className="ui-rshc__col ui-rshc__col--src">
          <div className="ui-rshc__col-head">
            <span>Sources</span>
            {reading ? <span className="ui-rshc__now">Reading</span> : null}
          </div>
          {sources.length ? (
            <ul ref={listRef} className="ui-rshc__srcs" role="listbox" aria-label="Sources" onKeyDown={onKey} onScroll={checkMore} data-more={more ? "" : undefined} style={{ minHeight: Math.min(sources.length, Math.max(1, Math.round(num(rows) || 4))) * 36 + 4 }}>
              {sources.map((s) => (
                <li
                  key={s.id}
                  data-id={s.id}
                  role="option"
                  aria-selected={cardId === s.id}
                  aria-controls={cardId === s.id ? popId : undefined}
                  aria-label={`${s.title || s.domain}, ${s.domain}, ${s.status === "read" ? "read" : s.status === "reading" ? "reading now" : s.status === "skipped" ? "skipped" : "queued"}`}
                  tabIndex={s.id === tabId ? 0 : -1}
                  className="ui-rshc__src"
                  data-status={s.status}
                  data-open={cardId === s.id ? "" : undefined}
                  onPointerEnter={(e) => e.pointerType === "mouse" && setHover(s.id)}
                  onPointerLeave={() => setHover((h) => (h === s.id ? null : h))}
                  onFocus={(e) => {
                    setFocusId(s.id);
                    if (e.currentTarget.matches(":focus-visible")) setKbd(s.id);
                  }}
                  onBlur={() => setKbd(null)}
                  onClick={() => setOpened((o) => (o === s.id ? null : s.id))}
                >
                  <Tile src={s} />
                  <span className="ui-rshc__src-text">
                    <span className="ui-rshc__src-title" dir="auto" data-shine={s.status === "reading" && running ? "" : undefined}>
                      {s.title || s.domain || "Untitled source"}
                    </span>
                    <span className="ui-rshc__src-domain" dir="auto">
                      {s.domain}
                    </span>
                  </span>
                  <span className="ui-rshc__src-state" aria-hidden="true">
                    {s.status === "read" ? <Check /> : s.status === "reading" && running ? <span className="ui-rshc__spin" /> : s.status === "skipped" ? "Skipped" : null}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="ui-rshc__empty">{running ? "Searching the web…" : "No sources"}</p>
          )}

          {card ? (
            <div id={popId} className="ui-rshc__pop" role="tooltip" style={{ top: cardTop }}>
              <div className="ui-rshc__pop-head">
                <Tile src={card} />
                <span className="ui-rshc__pop-who">
                  <b dir="auto">{card.title || card.domain || "Untitled source"}</b>
                  <span dir="auto">{card.domain}</span>
                </span>
              </div>
              {card.quote ? (
                <blockquote className="ui-rshc__quote" dir="auto">
                  <Quote text={card.quote} mark={card.mark} />
                </blockquote>
              ) : null}
              <div className="ui-rshc__pop-foot">
                {(() => {
                  const where = sections.filter((x) => (x.cites ?? []).includes(card.id));
                  return where.length ? (
                    <>
                      <span>Cited in</span>
                      {where.map((x) => (
                        <span key={x.id} className="ui-rshc__chip" dir="auto">
                          {x.title}
                        </span>
                      ))}
                    </>
                  ) : (
                    <span>{card.status === "skipped" ? "Skipped – not relevant" : card.status === "reading" ? "Reading now" : "Not cited yet"}</span>
                  );
                })()}
              </div>
            </div>
          ) : null}
        </div>

        {/* The report taking shape */}
        <div className="ui-rshc__col ui-rshc__col--rep">
          <div className="ui-rshc__col-head">
            <span className="ui-rshc__doc">
              <Doc />
              Report
            </span>
          </div>
          {sections.length ? null : <p className="ui-rshc__empty">{running ? "The outline comes once it has searched" : "No sections"}</p>}
          <ol className="ui-rshc__secs">
            {sections.map((s, i) => {
              const list = (s.cites ?? []).map((id) => byId.get(id)).filter(Boolean) as ResearchSource[];
              const isWriting = s.status === "writing" && running;
              return (
                <li key={s.id} data-sec={s.id} className="ui-rshc__sec" data-status={s.status} data-now={isWriting ? "" : undefined} data-hit={target?.id === s.id ? "" : undefined}>
                  <span className="ui-rshc__sec-icon" aria-hidden="true">
                    {s.status === "done" ? <Check /> : isWriting ? <span className="ui-rshc__spin" /> : <span className="ui-rshc__dash" />}
                  </span>
                  <span className="ui-rshc__sec-text">
                    <span className="ui-rshc__sec-title">
                      <span className="ui-rshc__sec-n">{i + 1}</span>
                      <span dir="auto" data-shine={isWriting ? "" : undefined}>
                        {s.title}
                      </span>
                      {s.deeper ? <span className="ui-rshc__tag">Deeper</span> : null}
                      <span className="ui-rshc__words">{num(s.words) ? `${short(num(s.words))} words` : ""}</span>
                      {onDeeper && running && s.status !== "done" && !s.deeper ? (
                        <button type="button" className="ui-rshc__deeper" aria-label={`Dig deeper into ${s.title}`} title="Dig deeper" onClick={() => onDeeper(s.id)}>
                          <Deeper />
                        </button>
                      ) : null}
                    </span>
                    <span className="ui-rshc__sec-line">
                      <span className="ui-rshc__sec-sum" dir="auto">
                        {s.summary || (s.status === "queued" ? "Waiting for sources" : isWriting ? "Writing…" : "")}
                      </span>
                      {list.length ? (
                        <span className="ui-rshc__cites" aria-label={`${list.length} citations`}>
                          {list.slice(-MAX_CITES).map((c) => (
                            <span key={c.id} className="ui-rshc__cite">
                              <Tile src={c} small />
                            </span>
                          ))}
                          {list.length > MAX_CITES ? <span className="ui-rshc__more">+{list.length - MAX_CITES}</span> : null}
                        </span>
                      ) : null}
                    </span>
                  </span>
                </li>
              );
            })}
          </ol>
        </div>
      </div>

      {/* The numbers, in a footer row – the ring on the right, Open report there once it's done */}
      <footer className="ui-rshc__foot">
        <div className="ui-rshc__stats">
          <div className="ui-rshc__stat">
            <SourcesIcon />
            <span>Sources</span>
            <b>
              {fmt(readN)}
              <i> / {fmt(sources.filter((s) => s.status !== "skipped").length)}</i>
            </b>
          </div>
          <div className="ui-rshc__stat">
            <CitationsIcon />
            <span>Citations</span>
            <b>{fmt(citesN)}</b>
          </div>
          <div className="ui-rshc__stat">
            <WordsIcon />
            <span>Words</span>
            <b>{short(wordsN)}</b>
          </div>
        </div>
        {status === "done" && onOpen ? (
          <button type="button" className="ui-rshc__btn ui-rshc__btn--primary" onClick={onOpen}>
            Open report
          </button>
        ) : (
          <div className="ui-rshc__stat ui-rshc__stat--ring" aria-label={`${done} of ${sections.length} sections written`}>
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" className="ui-rshc__ring">
              <circle cx="8" cy="8" r="6" />
              <circle cx="8" cy="8" r="6" pathLength="100" style={{ strokeDasharray: `${ring * 100} 100` }} data-fill="" />
            </svg>
            <b>
              {done}/{sections.length}
            </b>
            <span>sections</span>
          </div>
        )}
      </footer>

      <span className="ui-rshc__sr" aria-live="polite">
        {live}
      </span>
    </section>
  );
}

/*
 * A light that runs along the line – Agent Crew's way: stacked dashes of growing length share one head, so it's full at
 * the front and fades to nothing at the tail
 */
const LAYERS = 8;
function Light({ d }: { d: string }) {
  const ref = useRef<SVGGElement>(null);
  const len = useRef(0);
  useEffect(() => {
    const g = ref.current;
    if (!g || reduced()) return;
    const paths = [...g.querySelectorAll("path")];
    const total = paths[0]?.getTotalLength() ?? 0;
    if (!total) return;
    // Only restart when the line really changed length – it is re-measured while the list scrolls
    if (Math.abs(total - len.current) < 2 && g.dataset.on) return;
    len.current = total;
    g.dataset.on = "1";
    const L = Math.min(80, total * 0.6);
    const runs = paths.map((el, k) => {
      const l = (L * (k + 1)) / LAYERS;
      el.style.strokeDasharray = `${l} ${total + L * 2}`;
      return el.animate([{ strokeDashoffset: l }, { strokeDashoffset: -(total + L) + l }], {
        duration: Math.max(900, total * 4.5),
        easing: "cubic-bezier(0.45, 0, 0.25, 1)",
        iterations: Infinity,
      });
    });
    return () => {
      g.dataset.on = "";
      runs.forEach((r) => r.cancel());
    };
  }, [d]);
  return (
    <g ref={ref} className="ui-rshc__light">
      {Array.from({ length: LAYERS }, (_, k) => (
        <path key={k} d={d} style={{ strokeDasharray: `0 ${1e6}` }} />
      ))}
    </g>
  );
}

export default DeepResearchProgress;

/* ---------- Styles ---------- */

const css = /* css */ `
/* Colors and motion as variables – override them on .ui-rshc */
.ui-rshc {
  --ui-rshc-card: var(--aui-surface, #ffffff);
  --ui-rshc-strong: var(--aui-ink, #000000);
  --ui-rshc-ink: var(--aui-ink, rgba(0, 0, 0, 0.88));
  --ui-rshc-text: var(--aui-muted, rgba(0, 0, 0, 0.61));
  --ui-rshc-muted: var(--aui-muted, rgba(0, 0, 0, 0.45));
  --ui-rshc-faint: rgba(0, 0, 0, 0.28);
  --ui-rshc-line: var(--aui-border, rgba(0, 0, 0, 0.06));
  --ui-rshc-fill: rgba(0, 0, 0, 0.03);
  --ui-rshc-hover: rgba(0, 0, 0, 0.04);
  --ui-rshc-edge: rgba(0, 0, 0, 0.08);
  --ui-rshc-tag: rgba(0, 0, 0, 0.05);
  --ui-rshc-blue: rgba(0, 96, 226, 0.78);
  --ui-rshc-blue-fg: #0060e2;
  --ui-rshc-blue-bg: rgba(0, 96, 226, 0.06);
  --ui-rshc-wire: rgba(0, 96, 226, 0.3);
  --ui-rshc-ok: color-mix(in srgb, var(--aui-green, #5fc88a) 55%, #000);
  --ui-rshc-ok-bg: color-mix(in srgb, var(--aui-green, #5fc88a) 16%, transparent);
  --ui-rshc-mark-bg: color-mix(in srgb, var(--aui-amber, #e8b000) 28%, transparent);
  --ui-rshc-focus: rgba(0, 96, 226, 0.7);
  --ui-rshc-mark: rgba(0, 96, 226, 0.78);
  --ui-rshc-shadow: 0 0 0 0.5px var(--aui-border, rgba(0, 0, 0, 0.06)), 0 1px 1px -1px rgba(0, 0, 0, 0.1), 0 1px 2px 0 rgba(0, 0, 0, 0.05);
  --ui-rshc-card-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.06), 0 1px 2px -1px rgba(0, 0, 0, 0.06), 0 6px 20px -6px rgba(0, 0, 0, 0.08);
  --ui-rshc-pop-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.08), 0 2px 6px -1px rgba(0, 0, 0, 0.06), 0 14px 32px -8px rgba(0, 0, 0, 0.18);
  --ui-rshc-ease: cubic-bezier(0.32, 0.72, 0.24, 1);
  --ui-rshc-stacked: 0;
  position: relative;
  box-sizing: border-box;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  width: 100%;
  border-radius: calc(var(--aui-radius-lg, 12px) + 4px);
  background: var(--ui-rshc-card);
  box-shadow: var(--aui-shadow-card, var(--ui-rshc-card-shadow));
  font-family: var(--aui-font, "Inter", "InterVariable", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif);
  font-size: 13px;
  line-height: 20px;
  color: var(--ui-rshc-text);
  text-align: left;
  -webkit-font-smoothing: antialiased;
  font-variant-numeric: tabular-nums;
  container-type: inline-size;
}
.ui-rshc *, .ui-rshc *::before, .ui-rshc *::after { box-sizing: border-box; }
.ui-rshc :where(p, ol, ul, blockquote) { margin: 0; padding: 0; }
.ui-rshc :where(ol, ul) { list-style: none; }
.ui-rshc svg { display: block; flex: none; }
.ui-rshc b { font-weight: 500; color: var(--ui-rshc-strong); }
.ui-rshc button { margin: 0; border: 0; font: inherit; cursor: pointer; -webkit-tap-highlight-color: transparent; }
.ui-rshc button:focus-visible { outline: 2px solid var(--ui-rshc-focus); outline-offset: 2px; }
.ui-rshc__sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }

/* The agent's mark */
.ui-rshc__mark { display: grid; flex: none; grid-template-columns: repeat(3, 3px); grid-auto-rows: 3px; gap: 1.5px; place-content: center; width: 16px; height: 16px; }
.ui-rshc__mark i { border-radius: 0.75px; background: var(--ui-rshc-mark); opacity: 0; }
.ui-rshc__mark i[data-on] { opacity: 1; }
.ui-rshc__mark[data-busy] i { animation: ui-rshc-pixel 1.2s ease-in-out infinite both; }
.ui-rshc__mark[data-busy] i:not([data-on]) { opacity: 0.16; }

/* Head: the agent, its model, the clock and Stop */
.ui-rshc__head { display: flex; align-items: center; gap: 8px; min-width: 0; padding: 14px 14px 0 18px; }
.ui-rshc__agent { display: flex; flex: 1; align-items: center; gap: 8px; min-width: 0; }
.ui-rshc__agent-name { min-width: 0; overflow: hidden; font-weight: 500; color: var(--ui-rshc-strong); white-space: nowrap; text-overflow: ellipsis; }
.ui-rshc__model { display: inline-flex; flex: 0 1 auto; align-items: center; gap: 5px; min-width: 0; height: 22px; padding: 0 7px 0 6px; border-radius: 6px; background: var(--ui-rshc-tag); font-size: 12px; color: var(--ui-rshc-text); white-space: nowrap; }
.ui-rshc__model > span:last-child { overflow: hidden; text-overflow: ellipsis; }
.ui-rshc__model-logo { display: grid; flex: none; place-items: center; width: 12px; height: 12px; }
.ui-rshc__model-logo > svg { width: 12px; height: 12px; }
.ui-rshc__state { flex: none; font-size: 12px; color: var(--ui-rshc-muted); }
.ui-rshc__state[data-status="done"] { height: 22px; padding: 0 8px; border-radius: 6px; background: var(--ui-rshc-ok-bg); color: var(--ui-rshc-ok); font-weight: 500; line-height: 22px; }
.ui-rshc__btn { display: inline-flex; flex: none; align-items: center; gap: 6px; height: 28px; padding: 0 10px; border-radius: 8px; background: var(--ui-rshc-card); box-shadow: var(--ui-rshc-shadow); font-size: 13px; font-weight: 500; color: var(--ui-rshc-ink); transition: box-shadow 200ms ease; }
.ui-rshc__btn:hover { box-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.14), 0 1px 2px 0 rgba(0, 0, 0, 0.08); }
.ui-rshc__btn--primary { background: var(--ui-rshc-strong); box-shadow: none; color: var(--ui-rshc-card); }
.ui-rshc__btn--primary:hover { box-shadow: none; opacity: 0.88; }


/* The numbers */
.ui-rshc__stats { display: flex; align-items: center; gap: 6px 18px; flex-wrap: wrap; min-width: 0; }
.ui-rshc__stat { display: inline-flex; align-items: baseline; gap: 6px; font-size: 12px; line-height: 20px; white-space: nowrap; }
.ui-rshc__stat b { font-size: 13px; }
.ui-rshc__stat-icon { align-self: center; color: var(--ui-rshc-muted); }
.ui-rshc__stat b i { font-style: normal; font-weight: 400; color: var(--ui-rshc-muted); }
.ui-rshc__stat--ring { flex: none; align-items: center; gap: 6px; }
.ui-rshc__ring circle { fill: none; stroke: var(--ui-rshc-edge); stroke-width: 2; }
.ui-rshc__ring circle[data-fill] { stroke: var(--ui-rshc-blue); stroke-linecap: round; transform: rotate(-90deg); transform-origin: center; transition: stroke-dasharray 600ms var(--ui-rshc-ease); }

/* The body: sources | report, with the line between */
.ui-rshc__body { position: relative; display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.3fr); column-gap: 36px; padding: 12px 14px 14px; }
.ui-rshc__wires { position: absolute; top: 0; left: 0; z-index: 2; overflow: visible; pointer-events: none; }
.ui-rshc__wire { fill: none; stroke: var(--ui-rshc-wire); stroke-width: 1.25; stroke-linecap: round; }
.ui-rshc__port { fill: var(--ui-rshc-card); stroke: var(--ui-rshc-blue); stroke-width: 1.5; }
.ui-rshc__light { filter: drop-shadow(0 0 3px color-mix(in srgb, var(--ui-rshc-blue) 60%, transparent)); }
.ui-rshc__light > path { fill: none; stroke: var(--ui-rshc-blue); stroke-width: 2; stroke-opacity: 0.3; stroke-linecap: butt; }
.ui-rshc__col { position: relative; min-width: 0; }
/* The sources end where the report ends: the column stretches to the report's height and the list fills it, scrolling */
.ui-rshc__col--src { display: flex; flex-direction: column; }
.ui-rshc__col-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; height: 24px; padding: 0 6px; font-size: 12px; color: var(--ui-rshc-muted); }
.ui-rshc__doc { display: inline-flex; align-items: center; gap: 6px; }
.ui-rshc__now { display: inline-flex; align-items: center; height: 18px; padding: 0 6px; border-radius: 5px; background: var(--ui-rshc-blue-bg); color: var(--ui-rshc-blue-fg); font-size: 11px; font-weight: 500; }
.ui-rshc__empty { padding: 10px 6px; font-size: 12px; color: var(--ui-rshc-muted); }

/* A site's logo tile */
.ui-rshc__tile { display: grid; flex: none; place-items: center; width: 24px; height: 24px; border-radius: 7px; background: #ffffff; box-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.08), 0 1px 2px rgba(0, 0, 0, 0.06); }
.ui-rshc__tile > svg { width: 14px; height: 14px; }
.ui-rshc__tile[data-small] { width: 18px; height: 18px; border-radius: 5px; }
.ui-rshc__tile[data-small] > svg { width: 11px; height: 11px; }
.ui-rshc__letter { font-size: 11px; font-weight: 600; line-height: 1; color: rgba(0, 0, 0, 0.6); }
.ui-rshc__tile[data-small] .ui-rshc__letter { font-size: 9px; }
.ui-rshc__tile[data-tint] { box-shadow: inset 0 0 0 0.5px rgba(0, 0, 0, 0.12); }
.ui-rshc__tile[data-full] { overflow: hidden; box-shadow: inset 0 0 0 0.5px rgba(0, 0, 0, 0.12), 0 1px 2px rgba(0, 0, 0, 0.06); }
.ui-rshc__tile[data-full] > svg, .ui-rshc__tile[data-small][data-full] > svg { width: 100%; height: 100%; }
.ui-rshc__tile[data-tint] .ui-rshc__letter { color: #ffffff; font-weight: 700; }

/* Sources: fixed 36px rows */
.ui-rshc__srcs { position: relative; display: grid; flex: 1 0 0; height: 0; align-content: start; grid-auto-rows: 36px; margin-top: 4px; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: none; outline: none; }
.ui-rshc__srcs::-webkit-scrollbar { display: none; }
.ui-rshc__srcs[data-more] { -webkit-mask-image: linear-gradient(to bottom, #000 calc(100% - 22px), transparent); mask-image: linear-gradient(to bottom, #000 calc(100% - 22px), transparent); }
.ui-rshc__src { display: flex; align-items: center; gap: 10px; min-width: 0; padding: 0 8px 0 6px; border-radius: 8px; cursor: pointer; outline: none; transition: background-color 200ms ease, opacity 300ms ease; animation: ui-rshc-in 380ms var(--ui-rshc-ease) both; }
.ui-rshc__src:hover, .ui-rshc__src[data-open] { background: var(--ui-rshc-hover); }
.ui-rshc__src:focus-visible { outline: 2px solid var(--ui-rshc-focus); outline-offset: -2px; }
.ui-rshc__src[data-status="reading"] { background: var(--ui-rshc-blue-bg); }
.ui-rshc__src[data-status="queued"] { opacity: 0.5; }
.ui-rshc__src[data-status="skipped"] { opacity: 0.45; }
.ui-rshc__src[data-status="skipped"] .ui-rshc__src-title { text-decoration: line-through; text-decoration-color: var(--ui-rshc-faint); }
.ui-rshc__src-text { display: grid; flex: 1; min-width: 0; line-height: 15px; }
.ui-rshc__src-title { min-width: 0; overflow: hidden; color: var(--ui-rshc-ink); white-space: nowrap; text-overflow: ellipsis; }
.ui-rshc__src-domain { min-width: 0; overflow: hidden; font-size: 11.5px; color: var(--ui-rshc-muted); white-space: nowrap; text-overflow: ellipsis; }
.ui-rshc__src-state { display: grid; flex: none; place-items: center; min-width: 14px; height: 14px; font-size: 11px; color: var(--ui-rshc-muted); }
.ui-rshc__src[data-status="read"] .ui-rshc__src-state { color: var(--ui-rshc-ok); }
.ui-rshc__spin { width: 12px; height: 12px; border: 1.5px solid color-mix(in srgb, var(--ui-rshc-blue) 22%, transparent); border-top-color: var(--ui-rshc-blue); border-radius: 50%; animation: ui-rshc-spin 800ms linear infinite; }
.ui-rshc [data-shine] { background: linear-gradient(90deg, var(--ui-rshc-text) 0 35%, var(--ui-rshc-strong) 50%, var(--ui-rshc-text) 65% 100%) 100% 0 / 260% 100%; -webkit-background-clip: text; background-clip: text; -webkit-text-fill-color: transparent; animation: ui-rshc-shine 2s linear infinite; }

/* A source's card */
.ui-rshc__pop { position: absolute; right: -6px; left: -6px; z-index: 6; display: grid; gap: 10px; padding: 12px; border-radius: 12px; background: var(--ui-rshc-card); box-shadow: var(--ui-rshc-pop-shadow); pointer-events: auto; transform-origin: top center; animation: ui-rshc-pop 180ms var(--ui-rshc-ease) both; }
.ui-rshc__pop-head { display: flex; align-items: center; gap: 10px; min-width: 0; }
.ui-rshc__pop-who { display: grid; flex: 1; min-width: 0; line-height: 16px; }
.ui-rshc__pop-who > * { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.ui-rshc__pop-who > span { font-size: 12px; color: var(--ui-rshc-muted); }
.ui-rshc__quote { padding: 8px 10px; border-radius: 8px; background: var(--ui-rshc-fill); box-shadow: inset 0 0 0 0.5px var(--ui-rshc-edge); font-size: 12.5px; line-height: 19px; color: var(--ui-rshc-ink); overflow-wrap: anywhere; display: -webkit-box; overflow: hidden; -webkit-box-orient: vertical; -webkit-line-clamp: 5; }
.ui-rshc__quote mark { padding: 0 2px; border-radius: 3px; background: var(--ui-rshc-mark-bg); color: inherit; }
.ui-rshc__pop-foot { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; min-width: 0; font-size: 12px; color: var(--ui-rshc-muted); }
.ui-rshc__chip { max-width: 100%; overflow: hidden; padding: 0 6px; border-radius: 5px; background: var(--ui-rshc-tag); color: var(--ui-rshc-text); font-size: 11.5px; line-height: 18px; white-space: nowrap; text-overflow: ellipsis; }

/* The report: one row per section */
.ui-rshc__secs { display: grid; gap: 6px; margin-top: 4px; }
.ui-rshc__sec { position: relative; display: flex; align-items: flex-start; gap: 10px; min-width: 0; min-height: 56px; padding: 10px 10px 10px 12px; border-radius: 10px; background: var(--ui-rshc-card); box-shadow: var(--ui-rshc-shadow); transition: box-shadow 300ms ease, background-color 300ms ease, opacity 300ms ease; }
.ui-rshc__sec[data-status="queued"] { background: transparent; box-shadow: inset 0 0 0 1px var(--ui-rshc-line); }
.ui-rshc__sec[data-status="queued"] .ui-rshc__sec-text { opacity: 0.6; }
.ui-rshc__sec[data-now] { background: color-mix(in srgb, var(--ui-rshc-blue) 4%, var(--ui-rshc-card)); box-shadow: 0 0 0 0.5px color-mix(in srgb, var(--ui-rshc-blue) 30%, transparent), 0 2px 8px -2px color-mix(in srgb, var(--ui-rshc-blue) 18%, transparent); }
.ui-rshc__sec-icon { display: grid; flex: none; place-items: center; width: 16px; height: 20px; color: var(--ui-rshc-ok); }
.ui-rshc__sec[data-status="done"] .ui-rshc__sec-icon > svg { width: 16px; height: 16px; padding: 3px; border-radius: 50%; background: var(--ui-rshc-ok-bg); animation: ui-rshc-pop-in 360ms var(--ui-rshc-ease) both; }
.ui-rshc__dash { width: 12px; height: 12px; border: 1.25px dashed var(--ui-rshc-faint); border-radius: 50%; }
.ui-rshc__sec-text { display: grid; flex: 1; min-width: 0; gap: 1px; }
.ui-rshc__sec-title { display: flex; align-items: center; gap: 6px; min-width: 0; color: var(--ui-rshc-ink); font-weight: 500; }
.ui-rshc__sec-title > span[dir] { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.ui-rshc__sec-n { flex: none; color: var(--ui-rshc-muted); font-weight: 400; }
.ui-rshc__tag { flex: none; padding: 0 6px; border-radius: 5px; background: var(--ui-rshc-blue-bg); color: var(--ui-rshc-blue-fg); font-size: 11px; font-weight: 500; line-height: 18px; }
.ui-rshc__sec-sum { min-width: 0; overflow: hidden; font-size: 12px; line-height: 18px; color: var(--ui-rshc-muted); white-space: nowrap; text-overflow: ellipsis; }
.ui-rshc__sec-line { display: flex; align-items: center; gap: 10px; min-width: 0; height: 20px; }
.ui-rshc__sec-line > .ui-rshc__sec-sum { flex: 1; }
.ui-rshc__cites { display: flex; align-items: center; }
.ui-rshc__cite { display: block; margin-left: -5px; border-radius: 6px; box-shadow: 0 0 0 1.5px var(--ui-rshc-card); animation: ui-rshc-drop 520ms var(--ui-rshc-ease) both; }
.ui-rshc__cite:first-child { margin-left: 0; }
.ui-rshc__more { margin-left: 4px; font-size: 11.5px; color: var(--ui-rshc-muted); }
.ui-rshc__words { flex: none; margin-left: auto; padding-left: 6px; font-size: 12px; font-weight: 400; color: var(--ui-rshc-muted); white-space: nowrap; }
.ui-rshc__deeper { position: absolute; top: 9px; right: 8px; display: grid; place-items: center; width: 22px; height: 22px; border-radius: 6px; background: none; color: var(--ui-rshc-muted); opacity: 0; transition: opacity 160ms ease, background-color 160ms ease, color 160ms ease; }
.ui-rshc__sec:hover .ui-rshc__deeper, .ui-rshc__deeper:focus-visible { opacity: 1; }
.ui-rshc__words { transition: opacity 160ms ease; }
.ui-rshc__sec:hover:has(.ui-rshc__deeper) .ui-rshc__words, .ui-rshc__sec:has(.ui-rshc__deeper:focus-visible) .ui-rshc__words { opacity: 0; }
.ui-rshc__deeper:hover { background: var(--ui-rshc-hover); color: var(--ui-rshc-ink); }

/* Done */
.ui-rshc__foot { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 52px; padding: 8px 14px 8px 18px; border-top: 0.5px solid var(--ui-rshc-line); }
.ui-rshc__foot > .ui-rshc__btn { animation: ui-rshc-in 380ms var(--ui-rshc-ease) both; }

/* Narrow: report under the sources, the line steps aside */
@container (max-width: 560px) {
  .ui-rshc__body { --ui-rshc-stacked: 1; grid-template-columns: minmax(0, 1fr); row-gap: 14px; }
  .ui-rshc__wires { display: none; }
  .ui-rshc__srcs { flex: none; height: auto; min-height: 0 !important; max-height: 184px; }
  .ui-rshc__deeper { opacity: 1; }
  .ui-rshc .ui-rshc__words { display: none; }
  .ui-rshc__sec:has(.ui-rshc__deeper) .ui-rshc__sec-title { padding-right: 22px; }
}
@container (max-width: 440px) {
  /* The icons carry the meaning – the words step aside for screen readers only, so the numbers stay on one row */
  .ui-rshc__stats { gap: 14px; flex-wrap: nowrap; }
  .ui-rshc__stats .ui-rshc__stat > span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
}
@container (max-width: 380px) {
  .ui-rshc__head { padding-left: 14px; }
  .ui-rshc__foot { padding-left: 14px; }
  .ui-rshc__model { display: none; }
  .ui-rshc__body { padding-right: 10px; padding-left: 10px; }
  .ui-rshc__words { font-size: 11.5px; }
}

@keyframes ui-rshc-pixel { 0%, 100% { opacity: 1; } 50% { opacity: 0.2; } }
@keyframes ui-rshc-spin { to { transform: rotate(360deg); } }
@keyframes ui-rshc-shine { from { background-position: 100% 0; } to { background-position: 0 0; } }
@keyframes ui-rshc-in { from { opacity: 0; transform: translateY(-6px); } }
@keyframes ui-rshc-pop { from { opacity: 0; transform: translateY(-4px) scale(0.97); } }
@keyframes ui-rshc-pop-in { from { opacity: 0; transform: scale(0.5); } }
@keyframes ui-rshc-drop { 0% { opacity: 0; transform: translate(-14px, -10px) scale(0.6); } 60% { opacity: 1; transform: translate(0, 1px) scale(1.06); } }

@media (prefers-reduced-motion: reduce) {
  .ui-rshc *, .ui-rshc *::before, .ui-rshc *::after { animation: none !important; transition: none !important; }
  .ui-rshc [data-shine] { background: none; -webkit-text-fill-color: currentColor; }
  .ui-rshc__light { display: none; }
}

/* Dark mode: follows a .dark class or data-theme="dark" on any ancestor, e.g. <html> */
:where(.dark, [data-theme="dark"]) .ui-rshc {
  --ui-rshc-card: var(--aui-surface, #1c1c1e);
  --ui-rshc-strong: var(--aui-ink, #ffffff);
  --ui-rshc-ink: var(--aui-ink, rgba(255, 255, 255, 0.9));
  --ui-rshc-text: var(--aui-muted, rgba(255, 255, 255, 0.62));
  --ui-rshc-muted: var(--aui-muted, rgba(255, 255, 255, 0.46));
  --ui-rshc-faint: rgba(255, 255, 255, 0.3);
  --ui-rshc-line: var(--aui-border, rgba(255, 255, 255, 0.08));
  --ui-rshc-fill: rgba(255, 255, 255, 0.04);
  --ui-rshc-hover: rgba(255, 255, 255, 0.05);
  --ui-rshc-edge: rgba(255, 255, 255, 0.08);
  --ui-rshc-tag: rgba(255, 255, 255, 0.07);
  --ui-rshc-blue: rgba(77, 141, 255, 0.85);
  --ui-rshc-blue-fg: #8ab4ff;
  --ui-rshc-blue-bg: rgba(77, 141, 255, 0.12);
  --ui-rshc-wire: rgba(77, 141, 255, 0.34);
  --ui-rshc-ok: color-mix(in srgb, var(--aui-green, #5fc88a) 85%, #fff);
  --ui-rshc-ok-bg: color-mix(in srgb, var(--aui-green, #5fc88a) 18%, transparent);
  --ui-rshc-mark-bg: color-mix(in srgb, var(--aui-amber, #e8b000) 32%, transparent);
  --ui-rshc-focus: rgba(77, 141, 255, 0.8);
  --ui-rshc-mark: rgba(77, 141, 255, 0.85);
  --ui-rshc-shadow: 0 0 0 0.5px rgba(255, 255, 255, 0.08), 0 1px 2px rgba(0, 0, 0, 0.4);
  --ui-rshc-card-shadow: 0 0 0 0.5px rgba(255, 255, 255, 0.08), 0 8px 24px -8px rgba(0, 0, 0, 0.6);
  --ui-rshc-pop-shadow: 0 0 0 0.5px rgba(255, 255, 255, 0.1), 0 16px 40px -8px rgba(0, 0, 0, 0.7);
}
:where(.dark, [data-theme="dark"]) .ui-rshc .ui-rshc__btn:hover { box-shadow: 0 0 0 0.5px rgba(255, 255, 255, 0.2), 0 1px 2px 0 rgba(0, 0, 0, 0.4); }
`;
