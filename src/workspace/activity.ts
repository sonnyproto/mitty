// Mutable counters never force a render on every edit or save.
export function createActivity() {
  let pending = 0;
  function begin() {
    pending++;
    return () => { pending--; };
  }
  async function saving<T>(work: Promise<T>) {
    const finish = begin();
    try { return await work; } finally { finish(); }
  }
  return { begin, saving, editing: () => pending > 0 };
}
