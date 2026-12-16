const MAX_SUBSTEP_DT = 1 / 60;

export class SecondOrderSpring {
  x: number;
  v: number;
  target: number;
  readonly k: number;
  readonly c: number;

  constructor(initialValue = 0, stiffness = 220, damping = 18) {
    this.x = initialValue;
    this.v = 0;
    this.target = initialValue;
    this.k = stiffness;
    this.c = damping;
  }

  step(dt: number): void {
    const clamped = Math.min(0.05, Math.max(0, dt));
    if (clamped === 0) return;

    // Substep large frame deltas so stiff springs stay unconditionally stable.
    const steps = clamped > MAX_SUBSTEP_DT ? Math.ceil(clamped / MAX_SUBSTEP_DT) : 1;
    const stepDt = clamped / steps;
    for (let i = 0; i < steps; i += 1) {
      const force = -this.k * (this.x - this.target) - this.c * this.v;
      this.v += force * stepDt;
      this.x += this.v * stepDt;
    }
  }

  impulse(dv: number): void {
    this.v += dv;
  }

  snap(value: number): void {
    this.x = value;
    this.target = value;
    this.v = 0;
  }

  isSettled(posEps = 0.002, velEps = 0.01): boolean {
    return Math.abs(this.x - this.target) <= posEps && Math.abs(this.v) <= velEps;
  }
}
