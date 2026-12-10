import type { DocTag, Team } from "../types.js";

/** Single source of truth: which document tags each team may read. */
const READABLE_TAGS: Readonly<Record<Team, readonly DocTag[]>> = {
  hr: ["hr", "all"],
  finance: ["finance", "all"],
  engineering: ["engineering", "all"],
  general: ["all"],
};

export function readableTags(team: Team): readonly DocTag[] {
  return READABLE_TAGS[team];
}

export function canRead(team: Team, tag: DocTag): boolean {
  return READABLE_TAGS[team].includes(tag);
}
