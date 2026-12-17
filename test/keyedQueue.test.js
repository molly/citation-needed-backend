const { createKeyedQueue } = require("../keyedQueue");

const deferred = () => {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
};

describe("keyed queue", () => {
  test("runs tasks for the same key one at a time, in order", async () => {
    const queue = createKeyedQueue();
    const events = [];
    const first = deferred();
    queue.run("a", async () => {
      events.push("a1 start");
      await first.promise;
      events.push("a1 end");
    });
    queue.run("a", async () => events.push("a2"));
    queue.run("b", async () => events.push("b1"));
    await new Promise((r) => setImmediate(r));
    expect(events).toEqual(["a1 start", "b1"]);
    first.resolve();
    await queue.onIdle();
    expect(events).toEqual(["a1 start", "b1", "a1 end", "a2"]);
  });

  test("a failed task doesn't block later ones, and its error reaches its caller", async () => {
    const queue = createKeyedQueue();
    const failed = queue.run("a", async () => {
      throw new Error("nope");
    });
    const next = queue.run("a", async () => "ok");
    await expect(failed).rejects.toThrow("nope");
    await expect(next).resolves.toBe("ok");
    await queue.onIdle();
  });
});
