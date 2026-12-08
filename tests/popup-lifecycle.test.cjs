const assert = require("node:assert/strict");
const test = require("node:test");

class FakePopup {
  constructor() {
    this.closed = false;
    this.messages = [];
  }

  close() {
    this.closed = true;
  }

  focus() {}

  postMessage(message, origin) {
    this.messages.push({ message, origin });
  }
}

class FakeWindow {
  constructor(popups) {
    this.innerWidth = 1280;
    this.innerHeight = 720;
    this.screenX = 0;
    this.screenY = 0;
    this.popups = popups;
    this.listeners = new Set();
    this.intervals = new Map();
    this.nextInterval = 1;
  }

  open() {
    return this.popups.shift() ?? null;
  }

  addEventListener(type, listener) {
    if (type === "message") {
      this.listeners.add(listener);
    }
  }

  removeEventListener(type, listener) {
    if (type === "message") {
      this.listeners.delete(listener);
    }
  }

  setInterval(callback) {
    const id = this.nextInterval++;
    this.intervals.set(id, callback);
    return id;
  }

  clearInterval(id) {
    this.intervals.delete(id);
  }

  dispatchMessage(source, event) {
    for (const listener of [...this.listeners]) {
      listener({
        data: { event },
        origin: "https://wallet.example",
        source,
      });
    }
  }
}

test("a closed popup cannot cancel a replacement handshake", async () => {
  const popupA = new FakePopup();
  const popupB = new FakePopup();
  const fakeWindow = new FakeWindow([popupA, popupB]);
  global.window = fakeWindow;

  const { PopupCommunicator } = require("../dist/communication/popup");
  const communicator = new PopupCommunicator("https://wallet.example/wallet");

  const first = communicator.waitForPopupLoaded();
  const staleRetry = [...fakeWindow.intervals.values()][0];
  popupA.closed = true;

  // Retry before A's 100 ms close poll. Starting B must reject and clean up A.
  const second = communicator.waitForPopupLoaded();
  await assert.rejects(first, /Popup closed/);

  // A callback that was already queued, plus a delayed unload, must not touch B.
  staleRetry();
  fakeWindow.dispatchMessage(popupA, "PopupUnload");
  assert.equal(popupB.closed, false);

  fakeWindow.dispatchMessage(popupB, "PopupLoaded");
  assert.equal(await second, popupB);
  assert.equal(popupB.closed, false);
  assert.equal(fakeWindow.intervals.size, 0);

  // The lifecycle listener stays active after readiness and still handles B.
  fakeWindow.dispatchMessage(popupB, "PopupUnload");
  assert.equal(popupB.closed, true);
});
