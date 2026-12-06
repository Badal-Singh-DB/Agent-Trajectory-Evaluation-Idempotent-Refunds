import { Streamlit } from "streamlit-component-lib";

let ready;
let pending;
let queue = Promise.resolve();

function connect() {
  return new Promise((resolve) => {
    Streamlit.events.addEventListener(Streamlit.RENDER_EVENT, ({ detail }) => {
      resolve();
      const reply = detail.args.reply;
      if (!pending || reply?.id !== pending.id) return;
      const { resolve: complete } = pending;
      pending = null;
      complete(reply);
    });
    Streamlit.setComponentReady();
  });
}

export function requestFromStreamlit(path, options) {
  ready ??= connect();
  const request = queue.then(async () => {
    await ready;
    const id = crypto.randomUUID();
    const { status, payload } = await new Promise((resolve) => {
      pending = { id, resolve };
      Streamlit.setComponentValue({
        id, path, method: options?.method ?? "GET", body: options?.body ?? null,
      });
    });
    if (status >= 400) {
      throw new Error(typeof payload.detail === "string" ? payload.detail : "Request failed (" + status + ").");
    }
    return payload;
  });
  queue = request.catch(() => {});
  return request;
}
