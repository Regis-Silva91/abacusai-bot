import { timingSafeEqual } from "node:crypto";

export function isAccessTokenConfigured(token) {
  return typeof token === "string" && Buffer.byteLength(token, "utf8") >= 32;
}

export function isAuthorized(req, accessToken) {
  if (!isAccessTokenConfigured(accessToken)) return false;
  const header = req?.headers?.authorization;
  if (typeof header !== "string") return false;
  const match = /^Bearer ([^\s]+)$/.exec(header);
  if (!match) return false;
  const supplied = Buffer.from(match[1], "utf8");
  const expected = Buffer.from(accessToken, "utf8");
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}
