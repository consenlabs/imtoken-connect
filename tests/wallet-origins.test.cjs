const assert = require("node:assert/strict");
const test = require("node:test");
const { ImTokenWebProvider } = require("../dist");
const { IframeCommunicator } = require("../dist/communication");

const retiredUrls = [
  "https://home-of-token-web.vercel.app/",
  "https://home-of-token-web-test.vercel.app/",
];

function stubGlobal(t, name, value) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, value });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, name, previous);
    else delete globalThis[name];
  });
}

test.beforeEach((t) => stubGlobal(t, "localStorage", undefined));

test("retired wallet referrers cannot initialize an iframe provider", (t) => {
  stubGlobal(t, "window", Object.assign(new EventTarget(), { self: {}, top: {} }));
  stubGlobal(t, "document", {});
  for (const referrer of retiredUrls) {
    document.referrer = referrer;
    assert.throws(() => new ImTokenWebProvider(), /Untrusted parent origin/);
  }
});

test("without a referrer only a trusted parent completes the handshake", async (t) => {
  const replies = [];
  const parent = {
    postMessage: (message, origin) => replies.push({ message, origin }),
  };
  stubGlobal(t, "window", Object.assign(new EventTarget(), { parent }));
  stubGlobal(t, "document", { referrer: "" });

  const connected = new IframeCommunicator().connect();
  for (const url of [...retiredUrls, "https://web.token.im/"]) {
    const event = Object.assign(new Event("message"), {
      source: parent,
      origin: new URL(url).origin,
      data: {},
    });
    window.dispatchEvent(event);
  }
  await connected;
  assert.deepEqual(replies, [
    { message: { event: "IframeLoaded" }, origin: "https://web.token.im" },
  ]);
});

function setupPopup(t) {
  const storage = new Map();
  stubGlobal(t, "sessionStorage", {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: (key) => storage.delete(key),
  });
  const browser = {};
  stubGlobal(t, "window", { self: browser, top: browser });

  return async (options) => {
    let origin;
    window.open = (url) => {
      origin = new URL(url).origin;
      throw new Error("Stopped at window.open");
    };
    const provider = new ImTokenWebProvider(options);
    await assert.rejects(
      provider.request({ method: "eth_requestAccounts" }),
      /Stopped at window\.open/
    );
    return origin;
  };
}

test("retired popup options fall back to the default wallet", async (t) => {
  const popupOrigin = setupPopup(t);
  for (const url of retiredUrls) {
    assert.equal(await popupOrigin({ url }), "https://web.token.im");
  }
});

test("a session saved by an older SDK cannot reopen a retired wallet", async (t) => {
  const popupOrigin = setupPopup(t);
  for (const url of retiredUrls) {
    sessionStorage.setItem("imTokenWeb:url", url);
    assert.equal(await popupOrigin(), "https://web.token.im");
  }
});

test("a supported popup selection is remembered in the same session", async (t) => {
  const popupOrigin = setupPopup(t);
  assert.equal(
    await popupOrigin({ url: "https://web.qianbao.io/" }),
    "https://web.qianbao.io"
  );
  assert.equal(await popupOrigin(), "https://web.qianbao.io");
});
