import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";

export async function credential(
  directory: string,
  name: "review" | "authority" | "tls-cert" | "tls-key" | "boat-key",
) {
  const file = await open(
    join(directory, name),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const st = await file.stat();
    // systemd grants the service UID read access via ACL on a root-owned
    // credential. Never accept group-readable files from a custom directory.
    const systemd =
      /^\/run\/credentials\/[^/]+\.service$/.test(directory) &&
      directory === process.env.CREDENTIALS_DIRECTORY &&
      st.uid === 0 &&
      st.gid === 0 &&
      (st.mode & 0o7777) === 0o440 &&
      process.getgroups?.().includes(0) === false;
    const privateFile = st.uid === process.geteuid?.() && (st.mode & 0o7777) === 0o400;
    if (!st.isFile() || (!privateFile && !systemd) || st.size < 1 || st.size > 32768)
      throw Error("PRE credential unavailable");
    return await file.readFile("utf8");
  } finally {
    await file.close();
  }
}
