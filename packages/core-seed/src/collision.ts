import { CoreError, type KvStore } from "@forge-core/core-common";

/** Finds and pins a collision-safe site key, checking candidates against live state. */
export async function collisionSafeKey(
  kv: KvStore,
  key: string,
  base: string,
  isAvailable: (candidate: string) => Promise<boolean>,
  maxLen = 10
): Promise<string> {
  const pinKey = `seed:collision:${key}`;
  const pinned = await kv.get<string>(pinKey);
  if (pinned !== undefined) return pinned;

  for (let suffix = 1; suffix < 10000; suffix++) {
    const candidate = suffix === 1 ? base : `${base}${suffix}`;
    if (candidate.length > maxLen) continue;
    if (await isAvailable(candidate)) {
      await kv.set(pinKey, candidate);
      return candidate;
    }
  }
  throw new CoreError({
    code: "COLLISION_EXHAUSTED",
    message: `No available collision-safe value for ${key}`,
    retriable: false,
  });
}
