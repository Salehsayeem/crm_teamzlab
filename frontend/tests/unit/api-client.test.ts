import { describe, expect, it } from "vitest";

import { createApiClient, setAuthTokenGetter } from "@/lib/api/client";

const seen: Request[] = [];
// openapi-fetch always hands its fetch a Request; accept the declared
// RequestInfo|URL signature and narrow for header/url assertions.
const captureFetch = async (input: RequestInfo | URL): Promise<Response> => {
  seen.push(new Request(input));
  return new Response("{}", { headers: { "content-type": "application/json" } });
};

describe("api client auth wiring (bearer injection, no auth UI until P3.5)", () => {
  it("injects the token from the injectable getter as Bearer header", async () => {
    setAuthTokenGetter(() => "tok-123");
    const client = createApiClient(captureFetch);
    await client.GET("/api/v1/contacts");
    expect(seen[0].headers.get("Authorization")).toBe("Bearer tok-123");
  });

  it("stays anonymous when the getter returns null (default)", async () => {
    setAuthTokenGetter(() => null);
    const client = createApiClient(captureFetch);
    await client.GET("/api/v1/contacts");
    expect(seen[1].headers.get("Authorization")).toBeNull();
  });

  it("reads the base URL from NEXT_PUBLIC_API_URL with the local-api default", async () => {
    const client = createApiClient(captureFetch);
    await client.GET("/api/v1/contacts");
    const url = seen[2].url;
    expect(url.startsWith("http://localhost:8000/api/v1/contacts")).toBe(true);
  });
});
