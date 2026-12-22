export interface LivingAvatarTickerClient {
  readonly element: Element;
  /** Advance physics by `dtSec` and paint SVG DOM; return `true` to request another frame. */
  readonly tick: (dtSec: number, nowSec: number) => boolean;
  readonly onReducedMotionChange?: (reduced: boolean) => void;
}

class LivingAvatarTicker {
  private readonly clients = new Set<LivingAvatarTickerClient>();
  private readonly activeClients = new Set<LivingAvatarTickerClient>();
  private readonly visibleClients = new WeakSet<LivingAvatarTickerClient>();
  private readonly elementToClient = new WeakMap<Element, LivingAvatarTickerClient>();
  private observer: IntersectionObserver | null = null;
  private reducedMotionQuery: MediaQueryList | null = null;
  private reducedMotion = false;
  private listenersAttached = false;
  private rafId: number | null = null;
  private lastTsMs = 0;

  private readonly handleVisibilityChange = () => {
    if (typeof document === "undefined") return;
    if (document.visibilityState === "hidden") {
      this.stopLoop();
      return;
    }
    this.lastTsMs = 0;
    for (const client of this.clients) {
      if (this.visibleClients.has(client)) {
        this.activeClients.add(client);
      }
    }
    this.ensureRunning();
  };

  private readonly handleReducedMotionChange = (event: MediaQueryListEvent) => {
    this.reducedMotion = event.matches;
    for (const client of this.clients) {
      client.onReducedMotionChange?.(this.reducedMotion);
      if (this.visibleClients.has(client)) {
        this.activeClients.add(client);
      }
    }
    this.ensureRunning();
  };

  private readonly step = (tsMs: number) => {
    this.rafId = null;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      this.lastTsMs = 0;
      return;
    }
    if (this.activeClients.size === 0) {
      this.lastTsMs = 0;
      return;
    }
    const dtSec =
      this.lastTsMs === 0 ? 1 / 60 : Math.min(0.05, Math.max(0.001, (tsMs - this.lastTsMs) / 1000));
    this.lastTsMs = tsMs;
    const nowSec = tsMs / 1000;

    for (const client of this.activeClients) {
      if (!this.clients.has(client) || !this.visibleClients.has(client)) {
        this.activeClients.delete(client);
        continue;
      }
      const keepRunning = client.tick(dtSec, nowSec);
      if (!keepRunning) {
        this.activeClients.delete(client);
      }
    }

    if (this.activeClients.size > 0) {
      this.rafId = window.requestAnimationFrame(this.step);
    } else {
      this.lastTsMs = 0;
    }
  };

  private ensureInitialized() {
    if (this.listenersAttached || typeof window === "undefined") return;
    this.listenersAttached = true;

    if (typeof window.matchMedia === "function") {
      this.reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
      this.reducedMotion = this.reducedMotionQuery.matches;
      this.reducedMotionQuery.addEventListener("change", this.handleReducedMotionChange);
    }

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.handleVisibilityChange);
    }

    if (typeof IntersectionObserver !== "undefined") {
      this.observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            const client = this.elementToClient.get(entry.target);
            if (!client) continue;
            if (entry.isIntersecting) {
              this.visibleClients.add(client);
              this.activeClients.add(client);
            } else {
              this.visibleClients.delete(client);
              this.activeClients.delete(client);
            }
          }
          if (this.activeClients.size > 0) {
            this.ensureRunning();
          } else {
            this.stopLoop();
          }
        },
        { rootMargin: "48px" },
      );
    }
  }

  private ensureRunning() {
    if (typeof window === "undefined" || this.rafId !== null || this.activeClients.size === 0) {
      return;
    }
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      return;
    }
    this.rafId = window.requestAnimationFrame(this.step);
  }

  private stopLoop() {
    if (this.rafId !== null && typeof window !== "undefined") {
      window.cancelAnimationFrame(this.rafId);
    }
    this.rafId = null;
    this.lastTsMs = 0;
  }

  isReducedMotion(): boolean {
    this.ensureInitialized();
    return this.reducedMotion;
  }

  register(client: LivingAvatarTickerClient): () => void {
    this.ensureInitialized();
    this.clients.add(client);
    this.elementToClient.set(client.element, client);
    this.visibleClients.add(client);
    this.activeClients.add(client);
    this.observer?.observe(client.element);
    this.ensureRunning();

    return () => {
      this.observer?.unobserve(client.element);
      this.clients.delete(client);
      this.activeClients.delete(client);
      this.visibleClients.delete(client);
      this.elementToClient.delete(client.element);
      if (this.activeClients.size === 0) {
        this.stopLoop();
      }
    };
  }

  wake(client: LivingAvatarTickerClient) {
    if (!this.clients.has(client) || !this.visibleClients.has(client)) return;
    this.activeClients.add(client);
    this.ensureRunning();
  }
}

export const livingAvatarTicker = new LivingAvatarTicker();
