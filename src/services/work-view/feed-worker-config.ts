/** The signed-in host owns a replica. Receiving committed records is a separate
 * opt-in available to a cloud-connected origin as well as that replica. */
export function feedWorkerConfig(env: NodeJS.ProcessEnv) {
  const owner = env.VIEWER_OWNER_USER_ID?.trim();
  return { owner, canAuthor: !owner, feedPushEnabled: env.VIEWER_FEED_PUSH === 'true' };
}
