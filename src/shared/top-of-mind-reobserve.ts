// SPDX-License-Identifier: Apache-2.0
/**
 * The tool event top of mind's layer 3 hands to the memory observer when a
 * prompt asked for a job no how node covers (top-of-mind/layer3.ts). It goes
 * through the observer's own ingest and queue like any tool event, so the
 * observer re-observes the archived work and writes the observation.
 *
 * Its text is a page of the transcript archive, so it is never archived again
 * (it would be read back as past work) and its raw body is not copied into the
 * tool_uses backup (it would outlive the archive's own deletion).
 */
export const TOP_OF_MIND_REOBSERVE_TOOL = 'TopOfMindReobserve';

/** Tool use ids of re-observations: `top-of-mind-layer3:<job key>:<miss event id>`. One miss, one id. */
export const TOP_OF_MIND_REOBSERVE_ID_PREFIX = 'top-of-mind-layer3:';

/** What the tool_uses backup keeps in place of the archived page. */
export const TOP_OF_MIND_REOBSERVE_BACKUP = JSON.stringify({ layer3: 'archived events sent to the observer; not copied here' });

export function isTopOfMindReobservation(toolName: string | undefined | null): boolean {
  return toolName === TOP_OF_MIND_REOBSERVE_TOOL;
}
