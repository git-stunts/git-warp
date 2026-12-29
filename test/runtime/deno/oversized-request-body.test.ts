import { assertEquals } from "./assertions.ts";
import { denoRuntimeTest } from "./helpers.ts";
import DenoHttpAdapter from "../../../src/infrastructure/adapters/DenoHttpAdapter.ts";
import { postChunkedBody, postDeclaredBody, withRefusingServer } from "../../helpers/OversizedHttpBody.ts";

// Oracle: issue #1562. A client that sends 1.5 times the body limit reads the 413, not a reset.
denoRuntimeTest("http adapter: answers 413 to an oversized body with a declared Content-Length", async () => {
  await withRefusingServer(new DenoHttpAdapter(), async (port) => {
    assertEquals(await postDeclaredBody(port), { status: 413, body: "Payload Too Large" });
  });
});

denoRuntimeTest("http adapter: answers 413 to an oversized chunked body", async () => {
  await withRefusingServer(new DenoHttpAdapter(), async (port) => {
    assertEquals(await postChunkedBody(port), 413);
  });
});
