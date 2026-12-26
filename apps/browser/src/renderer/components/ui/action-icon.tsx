// Figma exports keep their native viewBox; only the 24px icon frames are scaled.
const sizes = { PanelRight: 16, Compass: 15, ShieldCheck: 14, ClaudeStep: 14, CodexStep: 14,
  CursorStep: 14, Retry: 12, Success: 14, Dismiss: 14, History: 15, ChevronDown: 15 };
type Glyph = 'PanelRight' | 'Search' | 'Google' | 'Compass' | 'PanelLeft' | 'ArrowLeft' | 'ArrowRight' | 'RotateCw' | 'Close' | 'Plus' | 'Settings' | 'ShieldOff' | 'GitBranch' | 'ShieldCheck' | 'ClaudeStack' | 'CursorStack' | 'Low' | 'Waiting' | 'CodexStack' | 'Medium' | 'Clock' | 'CursorTag' | 'CodexTag' | 'ClaudeTag' | 'CursorStep' | 'CodexStep' | 'Retry' | 'ClaudeStep' | 'Fork' | 'High' | 'Sequential' | 'Pending' | 'Success' | 'Dismiss' | 'ChevronDown' | 'History' | 'Complete' | 'Lock' | 'Expand' | 'LiveShield';
export function ActionIcon({ name }: { name: Glyph }) {
  const size = sizes[name as keyof typeof sizes];
  return <span className="act-icon" aria-hidden="true" data-icon={name}
    style={size ? { width: size, height: size } : undefined}>
    <img src={new URL(`../../assets/action/${name}.svg`, import.meta.url).href}
      alt="" draggable={false} style={size ? { transform: `scale(${size / 24})` } : undefined} />
  </span>;
}
