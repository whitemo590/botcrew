import type { CSSProperties, ReactElement } from "react";

/**
 * A bot's face.
 *
 * Deliberately not an emoji, not a letter, and not a generated image: a flat, coloured little
 * monster per role, drawn with inline SVG and `currentColor`. Everything here is dependency-free,
 * crisp at any size, and identical in the sidebar and the stream.
 *
 * Two constraints shaped the drawing:
 * - One `<path>` per role, flat fill only. No `<defs>`/gradients: ids would collide as soon as two
 *   copies of the same avatar mount, and gradients would also fight the per-role colour variable.
 * - The eyes are a separate `<g>`, so CSS can blink the pair with a single `scaleY()` and no
 *   per-render state (a blinking avatar must never re-render the message list).
 */

export type AvatarRole =
  | "coordinator"
  | "researcher"
  | "writer"
  | "designer"
  | "critic"
  | "builder"
  | "other";

const KNOWN = new Set<string>([
  "coordinator",
  "researcher",
  "writer",
  "designer",
  "critic",
  "builder",
]);

function roleClass(role: string): AvatarRole {
  return KNOWN.has(role) ? (role as AvatarRole) : "other";
}

/**
 * Silhouettes in a 48×48 box, drawn once and filled with `currentColor` (set by avatar.css).
 *
 * Each one is chosen to survive a 26px message row: a different corner count and a different
 * outline, not just a different colour.
 */
const SHAPES: Record<AvatarRole | "user", string> = {
  // Rounded square: the coordinator — the steady hub of the group.
  coordinator:
    "M18 5 H30 C37.2 5 43 10.8 43 18 V30 C43 37.2 37.2 43 30 43 H18 " +
    "C10.8 43 5 37.2 5 30 V18 C5 10.8 10.8 5 18 5 Z",
  // Water drop: the researcher, pointing at the thing it is digging into.
  researcher:
    "M24 4.5 C24 4.5 9.5 20 9.5 30.5 A14.5 14.5 0 0 0 38.5 30.5 " +
    "C38.5 20 24 4.5 24 4.5 Z",
  // Horizontal capsule: the writer, a line of text with two round ends.
  writer:
    "M20 9 H28 A15 15 0 0 1 43 24 A15 15 0 0 1 28 39 H20 " +
    "A15 15 0 0 1 5 24 A15 15 0 0 1 20 9 Z",
  // Five-petal flower / cloud: the designer. Deep notches keep it a flower and not a blob at 26px.
  designer:
    "M31.38 13.84 A7.5 7.5 0 0 1 35.94 27.88 A7.5 7.5 0 0 1 24 36.55 " +
    "A7.5 7.5 0 0 1 12.06 27.88 A7.5 7.5 0 0 1 16.62 13.84 " +
    "A7.5 7.5 0 0 1 31.38 13.84 Z",
  // Pointy-top hexagon: the critic, all sharp facets.
  critic: "M24 4.5 L40.9 14.25 V33.75 L24 43.5 L7.1 33.75 V14.25 Z",
  // Cat head with two ears: the builder. The ear roots sit inside the head ellipse, otherwise the
  // gap between ear and skull shows as a pale slit at 26px. Both ears are wound the same way as the
  // head: a mirrored subpath keeps `fill-rule: nonzero` from punching the overlap out as a hole.
  builder:
    "M24 12.5 C33 12.5 40 19 40 27.5 C40 36 33 42.5 24 42.5 C15 42.5 8 36 8 27.5 " +
    "C8 19 15 12.5 24 12.5 Z " +
    "M9 26 L6.5 4.2 Q6.2 3.4 7.6 3.9 L22 18 Z " +
    "M39 26 L26 18 L40.4 3.9 Q41.8 3.4 41.5 4.2 Z",
  // Ghost with a wavy hem: every unrecognised role — friendly, still a monster.
  other:
    "M8 22 C8 13.4 15.2 6.5 24 6.5 C32.8 6.5 40 13.4 40 22 V37 " +
    "A5.33 5.33 0 0 1 29.34 37 A5.33 5.33 0 0 1 18.66 37 " +
    "A5.33 5.33 0 0 1 8 37 Z",
  // The human: same easy rounded square as the coordinator, in neutral grey.
  user:
    "M18 5 H30 C37.2 5 43 10.8 43 18 V30 C43 37.2 37.2 43 30 43 H18 " +
    "C10.8 43 5 37.2 5 30 V18 C5 10.8 10.8 5 18 5 Z",
};

/**
 * Eye height per silhouette, in the 48-unit box. The drop and the cat read better with the face
 * slightly above the geometric centre; the ghost keeps its eyes high so the wavy hem stays empty.
 */
const EYE_HEIGHT: Record<AvatarRole | "user", number> = {
  coordinator: 23.5,
  researcher: 22,
  writer: 24,
  designer: 23,
  critic: 23.5,
  builder: 25.5,
  other: 21.5,
  user: 23.5,
};

const EYE_LEFT = 17.6;
const EYE_RIGHT = 30.4;

/** FNV-1a. Stable across renders and across the sidebar/message copies of the same bot. */
function hashString(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * Blink rhythm, derived from the bot's name (or its role when it has no name).
 *
 * Two bots must never blink together in a message list, but each bot must blink at the same moments
 * every time it renders. A stable hash gives both: the inline `animation-delay` is negative, so the
 * animation starts mid-cycle instead of waiting up to a full duration before the first blink, and
 * the duration varies between 4.8s and 6.6s. The CSS blink keyframes take about 2% of that, i.e.
 * roughly 100–130ms per blink.
 */
function blinkTiming(seed: string): CSSProperties {
  const hash = hashString(seed);
  const durationMs = 4800 + (hash % 1800);
  const delayMs = -((hash >>> 9) % 7000);
  return { animationDelay: `${delayMs}ms`, animationDuration: `${durationMs}ms` };
}

function eyes(role: AvatarRole | "user", timing: CSSProperties): ReactElement {
  const cy = EYE_HEIGHT[role];
  return (
    <g className="avatar-eyes" style={timing}>
      <ellipse cx={EYE_LEFT} cy={cy} rx="4.7" ry="5.5" fill="#fff" />
      <ellipse cx={EYE_RIGHT} cy={cy} rx="4.7" ry="5.5" fill="#fff" />
      {/* Pupils sit a touch right and down, so every monster glances diagonally at the stream. */}
      <ellipse cx={EYE_LEFT + 1.2} cy={cy + 0.9} rx="2.1" ry="2.7" fill="#1c2030" />
      <ellipse cx={EYE_RIGHT + 1.2} cy={cy + 0.9} rx="2.1" ry="2.7" fill="#1c2030" />
    </g>
  );
}

interface BotAvatarProps {
  readonly role: string;
  readonly name?: string;
  readonly size?: "sm" | "md" | "lg";
  /** A breathing halo for the bot that is currently working. */
  readonly active?: boolean;
  /**
   * Shape and colour only, no eyes and no halo. Below ~20px eyes turn to mush; in a face pile the
   * silhouette is what says "several different bots are in this room".
   */
  readonly plain?: boolean;
}

export function BotAvatar({
  role,
  name,
  size = "md",
  active = false,
  plain = false,
}: BotAvatarProps): ReactElement {
  const resolved = roleClass(role);
  const seed = name === undefined || name === "" ? resolved : name;
  const classes = [
    "avatar",
    `avatar-${size}`,
    `avatar-role-${resolved}`,
    active && !plain ? "is-active" : "",
    plain ? "is-plain" : "",
  ]
    .filter((token) => token !== "")
    .join(" ");

  return (
    <span className={classes} title={seed} aria-hidden="true">
      <svg className="avatar-art" viewBox="0 0 48 48" focusable="false" aria-hidden="true">
        <path d={SHAPES[resolved]} fill="currentColor" />
        {plain ? null : eyes(resolved, blinkTiming(seed))}
      </svg>
    </span>
  );
}

/** The user is not a bot, but it still needs a face in the stream. */
export function UserAvatar(): ReactElement {
  return (
    <span className="avatar avatar-md avatar-user" title="我" aria-hidden="true">
      <svg className="avatar-art" viewBox="0 0 48 48" focusable="false" aria-hidden="true">
        <path d={SHAPES.user} fill="currentColor" />
        {eyes("user", blinkTiming("user"))}
      </svg>
    </span>
  );
}
