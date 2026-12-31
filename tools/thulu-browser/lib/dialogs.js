
const logs = new WeakMap();
const plans = new WeakMap();
const listeners = new WeakMap();

export function answerDialogs(page) {
  if (logs.has(page)) return;
  logs.set(page, []);
  const listener = async (dialog) => {
    const plan = plans.get(page);
    const type = dialog.type();
    const accept = type === "alert" || type === "beforeunload" || (plan?.accept ?? true);
    const text = type === "prompt" && accept ? (plan?.text ?? dialog.defaultValue()) : undefined;
    const log = logs.get(page);
    log.push({ t: Date.now(), type, message: dialog.message().slice(0, 200), accept, ...(text !== undefined ? { text } : {}) });
    if (log.length > 50) log.splice(0, 25);
    await (accept ? dialog.accept(text) : dialog.dismiss()).catch(() => {});
  };
  listeners.set(page, listener);
  page.on("dialog", listener);
}

export function stopDialogs(page) {
  const listener = listeners.get(page);
  if (listener) page.off("dialog", listener);
  listeners.delete(page);
  logs.delete(page);
  plans.delete(page);
}

export function planDialogs(page, plan) {
  if (plan) plans.set(page, plan);
  else plans.delete(page);
}

export function dialogsSince(page, since) {
  return (logs.get(page) ?? []).filter((d) => d.t >= since).map(({ t: _t, ...d }) => d);
}
