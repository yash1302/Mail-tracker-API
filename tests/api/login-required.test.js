// No login, expired login and forged logins, on every protected route.
import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import jwt from "jsonwebtoken";
import { api, finish, FRONTEND_URL, JWT_SECRET } from "./helpers/harness.js";
import { assertStatus, newUser, signToken } from "./helpers/data.js";
import { allRoutes, protectedRoutes, publicNames } from "./helpers/routes.js";

after(finish);
const { user, token } = await newUser();
const claims = { id: String(user._id), type: "access" };

const bearer = (value) => ({ authorization: `Bearer ${value}` });
const badLogins = {
  "no login": {},
  "empty token": { authorization: "Bearer" },
  "garbage token": bearer("abc.def.ghi"),
  "expired token": bearer(signToken(user, { expiresIn: -10 })),
  "token signed with another secret": bearer(jwt.sign(claims, "other-secret")),
  "unsigned token": bearer(jwt.sign(claims, "", { algorithm: "none" })),
  "token without a user id": bearer(jwt.sign({ type: "access" }, JWT_SECRET)),
};

test("the route list is complete", () => {
  const names = allRoutes.map((r) => r.name);
  for (const name of publicNames) assert.ok(names.includes(name), name);
  assert.ok(protectedRoutes.length >= 24, `found ${protectedRoutes.length}`);
});

for (const { name, method, url } of protectedRoutes) {
  describe(name, () => {
    for (const [label, headers] of Object.entries(badLogins)) {
      test(`refuses: ${label}`, async () => {
        assertStatus(await api(method, url, { headers }), 401);
      });
    }
  });
}

test("a valid token is accepted", async () => {
  assertStatus(await api("GET", "/api/gmail/accounts", { token }), 200);
});

test("a refresh token does not work as a login token", async () => {
  const refresh = jwt.sign({ ...claims, type: "refresh" }, JWT_SECRET, {
    expiresIn: "7d",
  });
  assertStatus(await api("GET", "/api/contacts", { token: refresh }), 401);
});

test("Gmail connect refuses missing, garbage and expired tokens", async () => {
  const expired = signToken(user, { expiresIn: -10 });
  for (const query of ["", "?token=abc", `?token=${expired}`]) {
    const headers = { referer: `${FRONTEND_URL}/` };
    assertStatus(await api("GET", `/api/gmail/connect${query}`, { headers }), 401);
  }
});
