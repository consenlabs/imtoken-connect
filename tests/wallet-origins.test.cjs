const assert = require("node:assert/strict");
const test = require("node:test");
const { ImTokenWebProvider } = require("../dist");
const { IframeCommunicator } = require("../dist/communication");

const untrustedUrls = [
  "https://home-of-token-web.vercel.app/",
  "https://home-of-token-web-test.vercel.app/",
  "http://localhost:3000/",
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

test("untrusted wallet referrers cannot initialize an iframe provider", (t) => {
  stubGlobal(t, "window", Object.assign(new EventTarget(), { self: {}, top: {} }));
  stubGlobal(t, "document", {});
  for (const referrer of untrustedUrls) {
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
  for (const url of [...untrustedUrls, "https://web.token.im/"]) {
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

test("an older session cannot reopen a wallet removed from the allowlist", async (t) => {
  const storage = new Map();
  stubGlobal(t, "sessionStorage", {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: (key) => storage.delete(key),
  });
  const browser = {};
  stubGlobal(t, "window", { self: browser, top: browser });

  for (const url of untrustedUrls) {
    sessionStorage.setItem("imTokenWeb:url", url);
    let origin;
    window.open = (popupUrl) => {
      origin = new URL(popupUrl).origin;
      throw new Error("Stopped at window.open");
    };
    const provider = new ImTokenWebProvider();
    await assert.rejects(
      provider.request({ method: "eth_requestAccounts" }),
      /Stopped at window\.open/
    );
    assert.equal(origin, "https://web.token.im");
  }
});
