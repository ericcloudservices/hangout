// skins.js — the fixed lists of built-in skins and emotes. No imports: the browser AND the server use this file
// (server/room.js validates against it), so a new skin or emote only has to be added here and drawn in avatar-body.js.

/** Built-in skins. The avatar value of a player is `skin:<id>`; null (or '') is the classic buddy. */
export const SKINS = [
  { id: 'devil', label: 'Devil' },
  { id: 'angel', label: 'Angel' },
  { id: 'knight', label: 'Knight' },
  { id: 'wizard', label: 'Wizard' },
  { id: 'robot', label: 'Robot' },
  { id: 'skeleton', label: 'Skeleton' },
  { id: 'astronaut', label: 'Astronaut' },
  { id: 'alien', label: 'Alien' },
];
const SKIN_IDS = new Set(SKINS.map((s) => s.id));

/** 'skin:devil' -> 'devil'; anything else (uploads, null, unknown skins) -> null. */
export function skinId(value) {
  if (typeof value !== 'string' || !value.startsWith('skin:')) return null;
  const id = value.slice(5);
  return SKIN_IDS.has(id) ? id : null;
}

/** Emotes, in the order of the wheel (keys 1 to 8). `loop` ones last until the player moves. */
export const EMOTES = [
  { id: 'wave', label: 'Wave', icon: '👋' },
  { id: 'dance', label: 'Dance', icon: '🕺', loop: true },
  { id: 'cheer', label: 'Cheer', icon: '🎉' },
  { id: 'laugh', label: 'Laugh', icon: '😂' },
  { id: 'point', label: 'Point', icon: '👉' },
  { id: 'clap', label: 'Clap', icon: '👏' },
  { id: 'flex', label: 'Flex', icon: '💪' },
  { id: 'sit', label: 'Sit', icon: '🧘', loop: true },
];
const EMOTE_BY_ID = new Map(EMOTES.map((e) => [e.id, e]));
export const emoteById = (id) => (typeof id === 'string' ? EMOTE_BY_ID.get(id) || null : null);
