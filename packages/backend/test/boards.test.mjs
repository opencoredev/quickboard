import { expect, test } from "bun:test";
import { convexTest } from "convex-test";
import { api } from "../convex/_generated/api.js";
import http from "../convex/http.ts";
import schema from "../convex/schema.ts";

async function board(elements) {
  const t = convexTest(schema, {
    "../convex/_generated/api.js": () => import("../convex/_generated/api.js"),
    "../convex/boards.ts": () => import("../convex/boards.ts"),
    "../convex/rateLimit.ts": () => import("../convex/rateLimit.ts"),
  });
  const { boardId, secret } = await t.mutation(api.boards.create, { elements });
  const [post] = http.lookup("/mcp", "POST");
  async function call(name, args, afterRead) {
    const request = new Request("https://example.test/mcp", {
      method: "POST",
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: { board_id: boardId, secret, ...args } },
      }),
    });
    // Pause only the first read. Both edits still go through MCP and Convex.
    const response = await post._handler(
      {
        runMutation: t.mutation,
        async runQuery(ref, input) {
          const result = await t.query(ref, input);
          const next = afterRead;
          afterRead = undefined;
          await next?.();
          return result;
        },
      },
      request,
    );
    expect(response.status).toBe(200);
    return (await response.json()).result;
  }
  return {
    read: async () => (await t.query(api.boards.get, { id: boardId })).elements,
    add: (afterRead) =>
      call("add_elements", { elements: [{ type: "ellipse", x: 20, y: 30 }] }, afterRead),
    remove: () => call("delete_elements", { element_ids: ["old"] }),
  };
}

test("a stale MCP append retries without resurrecting a deleted shape", async () => {
  const b = await board(JSON.stringify([{ id: "old", type: "rectangle" }]));
  let deletion;
  const result = await b.add(async () => {
    deletion = await b.remove();
  });
  expect(deletion.content[0].text).toBe("Deleted 1 elements.");
  expect(JSON.parse(result.content[0].text)).toMatchObject({ added: 1, total: 1 });
  expect(JSON.parse(await b.read())).toMatchObject([{ type: "ellipse" }]);
});

test("a rejected append preserves the exact canvas snapshot", async () => {
  const snapshot = JSON.stringify({ document: { store: { "shape:1": { x: 42 } } } }, null, 2);
  const b = await board(snapshot);
  const result = await b.add();
  expect(result.isError).toBe(true);
  expect(result.content[0].text).toContain("canvas snapshot");
  expect(await b.read()).toBe(snapshot);
});
