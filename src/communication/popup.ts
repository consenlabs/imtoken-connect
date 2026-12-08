import type { Message, ConfigMessage } from "../types";
import { BaseCommunicator } from "./base";

const POPUP_WIDTH = 420;
const POPUP_HEIGHT = 540;
const POPUP_READY_RETRY_MS = 100;
const POPUP_READY_TIMEOUT_MS = 30_000;
const POPUP_CLOSED_ERROR = "Request rejected: Popup closed";
const POPUP_READY_TIMEOUT_ERROR = "Request rejected: Popup handshake timed out";

interface PopupHandshake {
  popup: Window;
  promise: Promise<Window>;
  resolve: (popup: Window) => void;
  reject: (error: Error) => void;
  listener: (event: MessageEvent<ConfigMessage>) => void;
  retry: number | null;
  timeout: number | null;
  promiseSettled: boolean;
  disposed: boolean;
}

export function openPopup(url: URL): Window {
  const left = (window.innerWidth - POPUP_WIDTH) / 2 + window.screenX;
  const top = (window.innerHeight - POPUP_HEIGHT) / 2 + window.screenY;

  const popup = window.open(
    url.toString(),
    "WebApp",
    `width=${POPUP_WIDTH}, height=${POPUP_HEIGHT}, left=${left}, top=${top}`
  );
  popup?.focus();

  if (!popup) {
    const userLang = navigator.language;
    const message = userLang.startsWith("zh")
      ? "请前往浏览器设置，将「阻止弹出式弹窗」关闭以继续使用"
      : "Please go to the browsers setting page to allow pop-ups to continue";
    alert(message);
    throw new Error("WebApp window failed to open");
  }

  return popup;
}


export function closePopup(popup: Window | null): void {
  if (popup && !popup.closed) {
    popup.close();
  }
}

export class PopupCommunicator extends BaseCommunicator {
  private readonly url: URL;
  private popup: Window | null = null;
  private popupHandshake: PopupHandshake | null = null;

  constructor(url: string) {
    super();
    this.url = new URL(url);
  }

  /**
   * 发送消息给弹窗
   */
  public async postMessage(message: Message): Promise<void> {
    const popup = await this.waitForPopupLoaded();
    popup.postMessage(message, this.url.origin);
  }

  /**
   * 验证消息来源 origin 是否来自弹窗
   */
  protected isValidOrigin(origin: string): boolean {
    return origin === this.url.origin;
  }

  /**
   * 验证消息来源窗口是否是 popup 窗口
   * 防止同源攻击
   */
  protected isValidSource(source: MessageEventSource | null): boolean {
    // 只接受来自我们打开的 popup 窗口的消息
    // 防止同源的其他窗口发送伪造消息
    return source === this.popup;
  }

  /**
   * 等待弹窗加载完成
   */
  public async waitForPopupLoaded(): Promise<Window> {
    if (this.popup && !this.popup.closed) {
      // 如果弹窗已存在但未聚焦，重新聚焦
      this.popup.focus();
      return this.popupHandshake?.promise ?? this.popup;
    }

    // A user can close a popup and retry before the close-poll interval runs.
    // Settle that popup's handshake before replacing the shared popup field.
    if (this.popupHandshake) {
      this.failHandshake(this.popupHandshake);
    }

    const popup = openPopup(this.url);
    this.popup = popup;

    let resolveHandshake!: (popup: Window) => void;
    let rejectHandshake!: (error: Error) => void;
    const promise = new Promise<Window>((resolve, reject) => {
      resolveHandshake = resolve;
      rejectHandshake = reject;
    });

    const handshake: PopupHandshake = {
      popup,
      promise,
      resolve: resolveHandshake,
      reject: rejectHandshake,
      listener: () => {},
      retry: null,
      timeout: null,
      promiseSettled: false,
      disposed: false,
    };

    handshake.listener = (event: MessageEvent<ConfigMessage>): void => {
      if (
        handshake.disposed ||
        event.origin !== this.url.origin ||
        event.source !== handshake.popup
      ) {
        return;
      }

      if (event.data?.event === "PopupLoaded") {
        this.resolveHandshake(handshake);
      } else if (event.data?.event === "PopupUnload") {
        this.failHandshake(handshake);
      }
    };

    this.popupHandshake = handshake;
    window.addEventListener("message", handshake.listener);

    // Register both listeners before telling the popup it is ready. The popup
    // can respond immediately when it already has a referrer, while a popup
    // opened with Referrer-Policy: no-referrer needs this explicit handshake.
    // The wallet listener may not be registered when the popup is first
    // opened. Retry only until it confirms readiness or the popup closes.
    handshake.retry = window.setInterval(
      () => this.sendPopupReady(handshake),
      POPUP_READY_RETRY_MS
    );
    handshake.timeout = window.setTimeout(() => {
      // A timeout callback may already be queued when PopupLoaded clears it.
      // Do not let that stale callback close a successfully loaded popup.
      if (!handshake.promiseSettled) {
        this.failHandshake(handshake, POPUP_READY_TIMEOUT_ERROR);
      }
    }, POPUP_READY_TIMEOUT_MS);
    this.sendPopupReady(handshake);

    const loadedPopup = await handshake.promise;
    if (!this.popup || this.popup !== loadedPopup || loadedPopup.closed) {
      throw new Error("Internal error: Popup is null");
    }

    return loadedPopup;
  }

  private sendPopupReady(handshake: PopupHandshake): void {
    if (handshake.disposed || handshake.promiseSettled) {
      return;
    }

    if (handshake.popup.closed) {
      this.failHandshake(handshake);
      return;
    }

    handshake.popup.postMessage({ event: "PopupReady" }, this.url.origin);
  }

  private resolveHandshake(handshake: PopupHandshake): void {
    if (handshake.disposed || handshake.promiseSettled) {
      return;
    }

    handshake.promiseSettled = true;
    this.stopHandshakeRetry(handshake);
    this.stopHandshakeTimeout(handshake);
    handshake.resolve(handshake.popup);
  }

  private failHandshake(
    handshake: PopupHandshake,
    errorMessage = POPUP_CLOSED_ERROR
  ): void {
    if (handshake.disposed) {
      return;
    }

    const isCurrentPopup = this.popup === handshake.popup;
    const shouldReject = !handshake.promiseSettled;
    this.cleanupHandshake(handshake);
    closePopup(handshake.popup);

    if (isCurrentPopup) {
      this.popup = null;
      this.clearAllListeners(errorMessage);
    }

    if (shouldReject) {
      handshake.reject(new Error(errorMessage));
    }
  }

  private cleanupHandshake(handshake: PopupHandshake): void {
    handshake.disposed = true;
    window.removeEventListener("message", handshake.listener);
    this.stopHandshakeRetry(handshake);
    this.stopHandshakeTimeout(handshake);
    if (this.popupHandshake === handshake) {
      this.popupHandshake = null;
    }
  }

  private stopHandshakeRetry(handshake: PopupHandshake): void {
    if (handshake.retry !== null) {
      window.clearInterval(handshake.retry);
      handshake.retry = null;
    }
  }

  private stopHandshakeTimeout(handshake: PopupHandshake): void {
    if (handshake.timeout !== null) {
      window.clearTimeout(handshake.timeout);
      handshake.timeout = null;
    }
  }

  /**
   * 断开连接并关闭弹窗
   */
  public disconnect = (): void => {
    const handshake = this.popupHandshake;
    if (handshake && !handshake.disposed) {
      const shouldReject = !handshake.promiseSettled;
      this.cleanupHandshake(handshake);
      if (shouldReject) {
        handshake.reject(new Error(POPUP_CLOSED_ERROR));
      }
    }

    closePopup(this.popup);
    this.popup = null;
    this.clearAllListeners(POPUP_CLOSED_ERROR);
  };
}
