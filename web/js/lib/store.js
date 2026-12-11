// Minimal observable store. Views subscribe to the keys they draw from and redraw on change.

export function createStore(initial) {
  let state = { ...initial };
  const subs = new Set();
  return {
    get: () => state,
    set(patch) {
      const next = typeof patch === "function" ? patch(state) : patch;
      const changed = Object.keys(next).filter((k) => state[k] !== next[k]);
      if (!changed.length) return;
      state = { ...state, ...next };
      for (const s of subs) if (!s.keys || s.keys.some((k) => changed.includes(k))) s.fn(state, changed);
    },
    subscribe(keys, fn) {
      const sub = { keys, fn };
      subs.add(sub);
      return () => subs.delete(sub);
    },
  };
}
