// Runs async tasks one at a time per key (tasks for different keys run concurrently). Used so that
// several webhooks for the same post (e.g. published, then the edit caused by writing code injection)
// are processed in order and never race each other into creating duplicate records.
function createKeyedQueue() {
  const tails = new Map();

  function run(key, task) {
    const previous = tails.get(key) || Promise.resolve();
    const result = previous.then(task);
    const tail = result.catch(() => {});
    tails.set(key, tail);
    tail.then(() => {
      if (tails.get(key) === tail) {
        tails.delete(key);
      }
    });
    return result;
  }

  // Resolves once every queued task (including ones queued while waiting) has settled
  async function onIdle() {
    while (tails.size > 0) {
      await Promise.all(tails.values());
    }
  }

  return { run, onIdle };
}

module.exports = { createKeyedQueue };
