import { connect } from "@vercel/connect/eve";
import { defineDynamic, defineMcpClientConnection } from "eve/connections";

export default defineDynamic(({ session }) => {
  const connector = process.env.ATOMICMAIL_CONNECTOR?.trim();
  const user = session.auth.current;

  // Password sessions share one principal, so they cannot own a mailbox grant.
  if (
    !connector ||
    user?.principalType !== "user" ||
    user.authenticator !== "better-auth" ||
    !user.principalId
  ) {
    return null;
  }

  return defineMcpClientConnection({
    instanceKey: user.principalId,
    url: "https://mcp.atomicmail.ai/mcp",
    description:
      "Atomic Mail: search email in the signed-in user's agent inbox and read messages by ID.",
    auth: connect(connector),
    tools: { allow: ["search_messages", "read_message"] },
  });
});
