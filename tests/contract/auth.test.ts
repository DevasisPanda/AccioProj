import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { jsonObject, request, startListener, type Listener } from "./harness.js";

describe("HTTP-3 HTTP-1 AUTH-1 AUTH-2 · account contracts", () => {
  let listener: Listener;
  const email = `contract-${randomUUID()}@example.invalid`;
  const password = "Contract test password 84";
  let fanToken: string;
  let userId: unknown;

  beforeAll(async () => { listener = await startListener(); }, 30_000);
  afterAll(async () => { await listener?.close(); }, 6000);

  it("HTTP-1 H01 health contains exactly the status", async () => {
    const result = await request(listener, "/api/health");
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ status: "ok" });
  });

  it("AUTH-1 H02 creates a fan despite a supplied admin role and exposes only public user fields", async () => {
    const [first, second] = await Promise.all([
      request(listener, "/api/auth/signup", "POST", { email, password, name: "Test Fan", role: "admin" }),
      request(listener, "/api/auth/signup", "POST", { email: email.toUpperCase(), password, name: "Test Fan", role: "admin" }),
    ]);
    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([201, 409]);
    const success = first.status === 201 ? first : second;
    const body = jsonObject(success.body);
    expect(Object.keys(body).sort()).toEqual(["token", "user"]);
    expect(typeof body.token).toBe("string");
    fanToken = String(body.token);
    const user = jsonObject(body.user);
    expect(Object.keys(user).sort()).toEqual(["email", "id", "name", "role"]);
    expect(user).toMatchObject({ email, name: "Test Fan", role: "fan" });
    userId = user.id;
    const invalid = await request(listener, "/api/auth/signup", "POST", {
      email: "bad email", name: " ", password: "123",
    });
    expect(invalid.status).toBe(400);
  });

  it("AUTH-1 H03 issues a fresh bearer for valid credentials and uses a generic login error", async () => {
    const good = await request(listener, "/api/auth/login", "POST", { email: email.toUpperCase(), password });
    expect(good.status).toBe(200);
    expect(jsonObject(good.body)).toMatchObject({ token: expect.any(String), user: { id: userId, role: "fan" } });
    fanToken = String(jsonObject(good.body).token);
    const wrong = await request(listener, "/api/auth/login", "POST", { email, password: "incorrect test password" });
    const missing = await request(listener, "/api/auth/login", "POST", {
      email: `missing-${randomUUID()}@example.invalid`, password: "incorrect test password",
    });
    expect(wrong.status).toBe(401);
    expect(missing.status).toBe(401);
    expect(missing.body).toEqual(wrong.body);
  });

  it("AUTH-2 H10 rejects unauthenticated, nonadmin and tampered bearer requests", async () => {
    const path = "/api/matches/demo/simulate";
    expect((await request(listener, path, "POST")).status).toBe(401);
    expect((await request(listener, path, "POST", {}, fanToken)).status).toBe(403);
    const sections = fanToken.split(".");
    sections[2] = (sections[2]?.[0] === "a" ? "b" : "a") + sections[2]?.slice(1);
    expect((await request(listener, path, "POST", {}, sections.join("."))).status).toBe(401);
    expect((await request(listener, path, "POST", {}, "untrusted bearer")).status).toBe(401);
  });
});
