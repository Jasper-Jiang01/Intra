// Figma exports have their own intrinsic size, including the small loading variants.
type ChatGlyph = 'History' | 'SquarePen' | 'ShieldOff' | 'IdlePlus' | 'IdleChevron' | 'IdleMic' | 'Send' | 'IdleShield' | 'Shield' | 'Plus' | 'Down' | 'Mic' | 'Arrow' | 'Globe' | 'Tabs' | 'Right' | 'Settings' | 'Sample' | 'Offline' | 'Ai' | 'Selected' | 'Page' | 'Remove' | 'Think' | 'Spin' | 'Fold' | 'Navigate' | 'Done' | 'Scan' | 'Read' | 'Busy' | 'Hand' | 'Clock' | 'Edit' | 'Close' | 'Checked' | 'Pending' | 'Verified' | 'Mask' | 'Success' | 'Copy' | 'Retry' | 'More' | 'List' | 'Open' | 'Dismiss' | 'Search' | 'Chat' | 'New' | 'Takeover' | 'Error' | 'Failed' | 'Stop' | 'Pencil' | 'Refresh' | 'Freeze' | 'Resume';

export function ChatIcon({ name }: { name: ChatGlyph }) {
  return <img className="chat-icon" data-glyph={name} aria-hidden="true" draggable={false}
    alt="" src={new URL(`../../assets/chat/${name}.svg`, import.meta.url).href} />;
}
