import test from "node:test";
import assert from "node:assert/strict";
import { isAccessTokenConfigured, isAuthorized } from "../src/security.js";

const token = "integration-test-token-with-at-least-32-characters";
const request = authorization => ({ headers: authorization ? { authorization } : {} });

test("requires a long random bearer token", () => {
  assert.equal(isAccessTokenConfigured(token), true);
  assert.equal(isAccessTokenConfigured("too-short"), false);
  assert.equal(isAccessTokenConfigured(""), false);
});

test("accepts only the exact bearer token", () => {
  assert.equal(isAuthorized(request(`Bearer ${token}`), token), true);
  assert.equal(isAuthorized(request("Bearer wrong-token"), token), false);
  assert.equal(isAuthorized(request(undefined), token), false);
  assert.equal(isAuthorized(request(`Basic ${token}`), token), false);
  assert.equal(isAuthorized(request(`Bearer ${token} extra`), token), false);
  assert.equal(isAuthorized(request(`Bearer ${token}`), "short"), false);
});
