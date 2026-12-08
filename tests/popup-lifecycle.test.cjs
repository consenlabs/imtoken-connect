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
    this.timeouts = new Map();
    this.nextTimeout = 1;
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

  setTimeout(callback, delay) {
    const id = this.nextTimeout++;
    this.timeouts.set(id, { callback, delay });
    return id;
  }

  clearTimeout(id) {
    this.timeouts.delete(id);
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

test("a handshake timeout cleans up and allows a fresh retry", async () => {
  const popupA = new FakePopup();
  const popupB = new FakePopup();
  const fakeWindow = new FakeWindow([popupA, popupB]);
  global.window = fakeWindow;

  const { PopupCommunicator } = require("../dist/communication/popup");
  const communicator = new PopupCommunicator("https://wallet.example/wallet");

  const first = communicator.waitForPopupLoaded();
  const concurrent = communicator.waitForPopupLoaded();
  assert.equal(fakeWindow.popups.length, 1);
  const staleRetry = [...fakeWindow.intervals.values()][0];
  const firstTimeout = [...fakeWindow.timeouts.values()][0];
  assert.equal(firstTimeout.delay, 30_000);

  firstTimeout.callback();
  const timedOut = await Promise.allSettled([first, concurrent]);
  assert.deepEqual(
    timedOut.map(({ status, reason }) => [status, reason?.message]),
    [
      ["rejected", "Request rejected: Popup handshake timed out"],
      ["rejected", "Request rejected: Popup handshake timed out"],
    ]
  );
  assert.equal(popupA.closed, true);
  assert.equal(fakeWindow.intervals.size, 0);
  assert.equal(fakeWindow.timeouts.size, 0);
  assert.equal(fakeWindow.listeners.size, 0);

  const readyMessageCount = popupA.messages.length;
  staleRetry();
  assert.equal(popupA.messages.length, readyMessageCount);

  const second = communicator.waitForPopupLoaded();
  const staleSecondTimeout = [...fakeWindow.timeouts.values()][0].callback;
  fakeWindow.dispatchMessage(popupB, "PopupLoaded");
  assert.equal(await second, popupB);
  assert.equal(fakeWindow.intervals.size, 0);
  assert.equal(fakeWindow.timeouts.size, 0);

  // A timeout callback already queued before clearTimeout must be harmless.
  staleSecondTimeout();
  assert.equal(popupB.closed, false);
});
